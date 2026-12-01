import bcrypt from 'bcryptjs';
import { query, withTransaction } from '../../db/pool.js';
import { badRequest, conflict, HttpError, notFound } from '../../lib/errors.js';
import { audit } from '../audit/audit.service.js';
import { lockedUntilSql, unlockAccount } from '../auth/login-guard.js';

/**
 * Administración de usuarios, perfiles, permisos y asignaciones (RBAC).
 *
 * Reglas (todas se comprueban AQUÍ, en el servidor; la interfaz solo oculta opciones):
 *  - La institución sale siempre de la sesión del administrador, nunca del cuerpo de la petición.
 *  - Nadie modifica sus propios perfiles, alcance ni estado (no hay autoelevación).
 *  - Los perfiles del sistema no se editan. Los personalizados solo reciben permisos del catálogo que no sean protegidos ni
 *    heredados (nunca se inventan permisos). Un perfil con usuarios asignados no se elimina ni se desactiva.
 *  - Un perfil protegido (Administrador institucional) solo lo asigna o modifica quien ya lo tiene.
 *  - No se desactiva ni se le quita el perfil a la última cuenta administradora activa (además lo defiende un trigger).
 *  - Todo cambio queda en la auditoría de seguridad con el antes y el después.
 */

const forbidden = (msg) => new HttpError(403, msg);
const instOf = (req) => req.user.institution_id;
const holdsProtected = (user) => user.profiles?.some((p) => p.isProtected);
const SECURITY = 'security';

// ------------------------------------------------------------------ permisos (catálogo, solo lectura)

export async function listPermissions() {
  const { rows } = await query(
    `SELECT p.code, p.description, p.module, p.privileged, p.legacy,
            COALESCE((SELECT array_agg(i.implied_code ORDER BY i.implied_code) FROM permission_implications i WHERE i.permission_code = p.code), '{}') AS implies
       FROM permissions p ORDER BY p.sort_order, p.code`,
  );
  return rows.map((r) => ({ ...r, delegable: !r.privileged && !r.legacy }));
}

// ------------------------------------------------------------------ perfiles

const PROFILE_SELECT = `
  SELECT r.id, r.code, r.name, r.description, r.is_system AS "isSystem", r.is_protected AS "isProtected", r.active,
         COALESCE((SELECT array_agg(p.code ORDER BY p.sort_order, p.code) FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id), '{}') AS permissions,
         (SELECT count(*)::int FROM users u WHERE u.institution_id = $1 AND (u.role_id = r.id OR EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_id = r.id))) AS "userCount"
    FROM roles r`;

export async function listProfiles(req) {
  const { rows } = await query(`${PROFILE_SELECT} WHERE r.is_system OR r.institution_id = $1 ORDER BY r.is_system DESC, r.is_protected DESC, r.id`, [instOf(req)]);
  return rows.filter((r) => r.code !== 'AGENTE');
}

async function getProfile(db, req, id) {
  const { rows } = await db.query(`${PROFILE_SELECT} WHERE r.id = $2 AND (r.is_system OR r.institution_id = $1)`, [instOf(req), id]);
  if (!rows[0]) throw notFound('Perfil no encontrado');
  return rows[0];
}

/** Valida que los permisos existan en el catálogo y se puedan delegar a un perfil personalizado. */
async function validatePermissions(db, codes) {
  const wanted = [...new Set(codes)];
  const { rows } = await db.query('SELECT id, code, privileged, legacy FROM permissions WHERE code = ANY($1::text[])', [wanted]);
  if (rows.length !== wanted.length) {
    const known = new Set(rows.map((r) => r.code));
    throw badRequest(`Permiso inexistente: ${wanted.filter((c) => !known.has(c)).join(', ')}. Los permisos solo se eligen del catálogo.`);
  }
  const blocked = rows.filter((r) => r.privileged || r.legacy).map((r) => r.code);
  if (blocked.length) throw forbidden(`Estos permisos no se pueden delegar en un perfil personalizado: ${blocked.join(', ')}`);
  return rows;
}

const slug = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);

export async function createProfile(req, { name, description, permissions }) {
  return withTransaction(async (db) => {
    const perms = await validatePermissions(db, permissions);
    const base = `P${instOf(req)}_${slug(name) || 'PERFIL'}`;
    let code = base;
    for (let i = 2; (await db.query('SELECT 1 FROM roles WHERE code = $1', [code])).rows[0]; i++) code = `${base}_${i}`;
    const { rows: [r] } = await db.query(
      `INSERT INTO roles (code, name, description, institution_id, is_system, is_protected, created_by)
       VALUES ($1,$2,$3,$4,FALSE,FALSE,$5) RETURNING id`,
      [code, name, description ?? null, instOf(req), req.user.id],
    );
    for (const p of perms) await db.query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1,$2)', [r.id, p.id]);
    await audit(req, { action: 'CREAR_PERFIL', module: SECURITY, entity: 'role', entityId: code, detail: { nombre: name, permisos: perms.map((p) => p.code).sort() } }, db);
    return { id: r.id, code };
  });
}

export async function updateProfile(req, id, { name, description, permissions, active }) {
  return withTransaction(async (db) => {
    const before = await getProfile(db, req, id);
    if (before.isSystem) throw forbidden('Los perfiles iniciales del sistema no se modifican');
    if (active === false && before.userCount > 0) throw conflict('El perfil tiene usuarios asignados: reasígnelos antes de desactivarlo');
    const sets = [];
    const params = [id];
    const set = (col, v) => { params.push(v); sets.push(`${col} = $${params.length}`); };
    if (name !== undefined) set('name', name);
    if (description !== undefined) set('description', description);
    if (active !== undefined) set('active', active);
    if (sets.length) await db.query(`UPDATE roles SET ${sets.join(', ')} WHERE id = $1`, params);
    let after = before.permissions;
    if (permissions) {
      const perms = await validatePermissions(db, permissions);
      await db.query('DELETE FROM role_permissions WHERE role_id = $1', [id]);
      for (const p of perms) await db.query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1,$2)', [id, p.id]);
      after = perms.map((p) => p.code).sort();
    }
    await audit(req, {
      action: 'ACTUALIZAR_PERFIL', module: SECURITY, entity: 'role', entityId: before.code,
      detail: {
        antes: { nombre: before.name, activo: before.active, permisos: before.permissions },
        despues: { nombre: name ?? before.name, activo: active ?? before.active, permisos: after },
      },
    }, db);
    return { ok: true };
  });
}

export async function deleteProfile(req, id) {
  return withTransaction(async (db) => {
    const before = await getProfile(db, req, id);
    if (before.isSystem || before.isProtected) throw forbidden('Los perfiles iniciales del sistema no se eliminan');
    if (before.userCount > 0) throw conflict('El perfil tiene usuarios asignados: reasígnelos antes de eliminarlo');
    await db.query('DELETE FROM role_permissions WHERE role_id = $1', [id]);
    await db.query('DELETE FROM roles WHERE id = $1', [id]);
    await audit(req, { action: 'ELIMINAR_PERFIL', module: SECURITY, entity: 'role', entityId: before.code, detail: { nombre: before.name, permisos: before.permissions } }, db);
    return { ok: true };
  });
}

// ------------------------------------------------------------------ usuarios

const USER_SELECT = `
  SELECT u.id, u.username, u.full_name AS "fullName", u.active, r.code AS role, r.name AS "roleName", u.role_id AS "primaryRoleId",
         u.professional_id AS "professionalId", p.full_name AS "professionalName",
         u.last_login_at AS "lastLoginAt", u.created_at AS "createdAt", (u.mfa_enabled_at IS NOT NULL) AS "mfaEnabled",
         ${lockedUntilSql('u')} AS "lockedUntil",
         COALESCE((SELECT json_agg(json_build_object('id', x.id, 'code', x.code, 'name', x.name, 'primary', x.id = u.role_id) ORDER BY (x.id = u.role_id) DESC, x.id)
                     FROM roles x WHERE x.id = u.role_id OR x.id IN (SELECT role_id FROM user_roles WHERE user_id = u.id)), '[]') AS profiles,
         COALESCE((SELECT json_agg(json_build_object('type', s.scope_type, 'siteId', s.site_id, 'siteName', si.name, 'professionalId', s.professional_id, 'professionalName', pp.full_name)
                                   ORDER BY s.scope_type, s.id)
                     FROM user_scopes s LEFT JOIN sites si ON si.id = s.site_id LEFT JOIN professionals pp ON pp.id = s.professional_id WHERE s.user_id = u.id), '[]') AS scopes
    FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN professionals p ON p.id = u.professional_id`;

export async function listUsers(req) {
  const { rows } = await query(`${USER_SELECT} WHERE u.institution_id = $1 AND u.username <> 'agente_whatsapp' ORDER BY u.username`, [instOf(req)]);
  return rows;
}

async function getUser(db, req, id) {
  const { rows } = await db.query(`${USER_SELECT} WHERE u.id = $2 AND u.institution_id = $1`, [instOf(req), id]);
  if (!rows[0]) throw notFound('Usuario no encontrado');
  return rows[0];
}

/** Resuelve y valida los perfiles que se asignan: de la institución o del sistema, activos y asignables por quien actúa. */
async function resolveProfiles(db, req, codes) {
  const wanted = [...new Set(codes)];
  const { rows } = await db.query(
    `SELECT id, code, is_protected AS "isProtected", is_system AS "isSystem" FROM roles
      WHERE code = ANY($1::text[]) AND active AND code <> 'AGENTE' AND (is_system OR institution_id = $2)`,
    [wanted, instOf(req)],
  );
  if (rows.length !== wanted.length) throw badRequest('Alguno de los perfiles indicados no existe o está inactivo');
  if (rows.some((r) => r.isProtected) && !holdsProtected(req.user)) {
    throw forbidden('Solo un Administrador institucional puede asignar el perfil de Administrador institucional');
  }
  // Orden estable: el primero indicado es el perfil principal.
  return wanted.map((c) => rows.find((r) => r.code === c));
}

/** Valida el alcance: institución completa, sedes y agendas de la institución del administrador. */
async function resolveScopes(db, req, scopes) {
  const out = [];
  for (const s of scopes) {
    if (s.type === 'INSTITUCION') {
      out.push({ type: 'INSTITUCION', siteId: null, professionalId: null });
    } else if (s.type === 'SEDE') {
      const { rows } = await db.query('SELECT 1 FROM sites WHERE id = $1 AND institution_id = $2', [s.siteId, instOf(req)]);
      if (!rows[0]) throw badRequest('Una de las sedes indicadas no existe en su institución');
      out.push({ type: 'SEDE', siteId: s.siteId, professionalId: null });
    } else {
      const { rows } = await db.query('SELECT 1 FROM professionals WHERE id = $1 AND institution_id = $2', [s.professionalId, instOf(req)]);
      if (!rows[0]) throw badRequest('Una de las agendas indicadas no existe en su institución');
      out.push({ type: 'AGENDA', siteId: null, professionalId: s.professionalId });
    }
  }
  return out;
}

async function writeAssignments(db, req, userId, profiles, scopes) {
  if (profiles) {
    await db.query('UPDATE users SET role_id = $2 WHERE id = $1', [userId, profiles[0].id]);
    await db.query('DELETE FROM user_roles WHERE user_id = $1', [userId]);
    for (const p of profiles.slice(1)) {
      await db.query('INSERT INTO user_roles (user_id, role_id, assigned_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [userId, p.id, req.user.id]);
    }
  }
  if (scopes) {
    await db.query('DELETE FROM user_scopes WHERE user_id = $1', [userId]);
    for (const s of scopes) {
      await db.query('INSERT INTO user_scopes (user_id, scope_type, site_id, professional_id, created_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [userId, s.type, s.siteId, s.professionalId, req.user.id]);
    }
  }
}

/** Sin alcance explícito: el perfil heredado PROFESIONAL queda en su agenda; los demás, en toda la institución (como antes). */
const defaultScopes = (profiles, professionalId) => (profiles[0].code === 'PROFESIONAL'
  ? [{ type: 'AGENDA', professionalId, siteId: null }]
  : [{ type: 'INSTITUCION', siteId: null, professionalId: null }]);

export async function createUser(req, body) {
  const hash = await bcrypt.hash(body.password, 12);
  try {
    return await withTransaction(async (db) => {
      const profiles = await resolveProfiles(db, req, body.profiles);
      const isLegacyProfessional = profiles[0].code === 'PROFESIONAL';
      if (isLegacyProfessional && !body.professionalId) throw badRequest('Indique a qué profesional corresponde este usuario');
      if (isLegacyProfessional) {
        const { rows } = await db.query('SELECT 1 FROM professionals WHERE id = $1 AND institution_id = $2', [body.professionalId, instOf(req)]);
        if (!rows[0]) throw badRequest('El profesional indicado no existe');
      }
      const scopes = await resolveScopes(db, req, body.scopes ?? defaultScopes(profiles, body.professionalId));
      const { rows: [u] } = await db.query(
        `INSERT INTO users (username, full_name, password_hash, role_id, professional_id, institution_id)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [body.username, body.fullName, hash, profiles[0].id, isLegacyProfessional ? body.professionalId : null, instOf(req)],
      );
      await writeAssignments(db, req, u.id, profiles, scopes);
      await audit(req, {
        action: 'CREAR_USUARIO', module: 'admin', entity: 'user', entityId: body.username,
        detail: { role: profiles[0].code, perfiles: profiles.map((p) => p.code), alcance: scopes.map((s) => s.type + (s.siteId ?? s.professionalId ?? '')) },
      }, db);
      return { id: u.id };
    });
  } catch (err) {
    if (err.code === '23505') throw conflict('Ese nombre de usuario ya existe');
    throw err;
  }
}

export async function updateUser(req, id, body) {
  const touchesAccess = body.profiles !== undefined || body.scopes !== undefined || body.professionalId !== undefined;
  if (id === req.user.id && (touchesAccess || body.active === false)) {
    // Nadie se quita ni se cambia sus propios perfiles, alcance ni estado: evita la autoelevación y el autobloqueo.
    await audit(req, { action: 'AUTOMODIFICACION_DENEGADA', module: SECURITY, entity: 'user', entityId: req.user.username, result: 'DENEGADO', detail: { campos: Object.keys(body) } });
    throw forbidden('No puede modificar sus propios perfiles, alcance ni estado');
  }
  try {
    return await withTransaction(async (db) => {
      const before = await getUser(db, req, id);
      // Una cuenta con perfil protegido solo la modifica quien también lo tiene.
      const { rows: targetProt } = await db.query(
        `SELECT 1 FROM roles r WHERE r.is_protected AND (r.id = $2 OR r.id IN (SELECT role_id FROM user_roles WHERE user_id = $1))`, [id, before.primaryRoleId]);
      if (targetProt[0] && !holdsProtected(req.user)) throw forbidden('Solo un Administrador institucional puede modificar a otro Administrador institucional');

      const sets = [];
      const params = [id];
      const set = (sql, v) => { params.push(v); sets.push(sql.replace('?', `$${params.length}`)); };
      if (body.active !== undefined) set('active = ?', body.active);
      if (body.fullName !== undefined) set('full_name = ?', body.fullName);

      let profiles;
      if (body.profiles !== undefined) profiles = await resolveProfiles(db, req, body.profiles);
      const finalPrimary = profiles?.[0]?.code ?? before.role;
      let professionalId = before.professionalId;
      if (body.professionalId !== undefined) professionalId = body.professionalId;
      if (finalPrimary === 'PROFESIONAL') {
        if (!professionalId) throw badRequest('Indique a qué profesional corresponde este usuario');
        const { rows } = await db.query('SELECT 1 FROM professionals WHERE id = $1 AND institution_id = $2', [professionalId, instOf(req)]);
        if (!rows[0]) throw badRequest('El profesional indicado no existe');
      } else if (profiles || body.professionalId !== undefined) {
        professionalId = null;
      }
      if (professionalId !== before.professionalId) set('professional_id = ?', professionalId);

      if (body.password) { set('password_hash = ?', await bcrypt.hash(body.password, 12)); }
      if (body.resetMfa) sets.push('mfa_secret_enc = NULL', 'mfa_pending_enc = NULL', 'mfa_enabled_at = NULL', 'mfa_last_step = NULL', "mfa_recovery_hashes = '{}'");
      if (body.unlock) {
        sets.push('failed_logins = 0', 'locked_until = NULL');
        await unlockAccount(id, before.username, db);
      }
      if (body.password || body.resetMfa || body.active === false) sets.push('session_version = session_version + 1');

      let scopes;
      if (body.scopes !== undefined) scopes = await resolveScopes(db, req, body.scopes);
      else if (profiles) scopes = undefined;
      if (!sets.length && !profiles && !scopes) throw badRequest('Nada que actualizar');

      if (sets.length) await db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, params);
      await writeAssignments(db, req, id, profiles, scopes);
      const after = await getUser(db, req, id);
      await audit(req, {
        action: 'ACTUALIZAR_USUARIO', module: 'admin', entity: 'user', entityId: before.username,
        detail: {
          active: body.active, role: profiles ? profiles[0].code : undefined, professionalId: body.professionalId,
          passwordChanged: Boolean(body.password), mfaReiniciado: Boolean(body.resetMfa), desbloqueado: Boolean(body.unlock),
          ...(profiles || scopes ? {
            antes: { perfiles: before.profiles.map((p) => p.code), alcance: before.scopes.map((s) => `${s.type}${s.siteId ?? s.professionalId ?? ''}`) },
            despues: { perfiles: after.profiles.map((p) => p.code), alcance: after.scopes.map((s) => `${s.type}${s.siteId ?? s.professionalId ?? ''}`) },
          } : {}),
        },
      }, db);
      if (profiles || scopes) {
        await audit(req, { action: profiles ? 'ASIGNAR_PERFILES' : 'ASIGNAR_ALCANCE', module: SECURITY, entity: 'user', entityId: before.username,
          detail: { perfiles: after.profiles.map((p) => p.code), alcance: after.scopes.length } }, db);
      }
      return { ok: true };
    });
  } catch (err) {
    // El trigger de la base de datos defiende la última cuenta administradora aunque el código fallara.
    if (/Administrador institucional activa/.test(err.message ?? '')) throw conflict('No se puede dejar la institución sin una cuenta de Administrador institucional activa');
    if (err.code === '23503') throw badRequest('El profesional o la sede indicados no existen');
    throw err;
  }
}

/** Opciones para las asignaciones: sedes y agendas de la institución del administrador. */
export async function assignmentOptions(req) {
  const [sites, professionals] = await Promise.all([
    query('SELECT id, name, active FROM sites WHERE institution_id = $1 ORDER BY name', [instOf(req)]),
    query('SELECT id, full_name AS name, active FROM professionals WHERE institution_id = $1 ORDER BY full_name', [instOf(req)]),
  ]);
  const { rows: [inst] } = await query('SELECT id, key, name FROM institutions WHERE id = $1', [instOf(req)]);
  return { institution: inst, sites: sites.rows, professionals: professionals.rows };
}
