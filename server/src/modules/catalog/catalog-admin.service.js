import { query, withTransaction } from '../../db/pool.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { timeToMinutes } from '../../lib/time.js';
import { audit } from '../audit/audit.service.js';
import { overlapsAny } from './slots.js';
import { FINAL_SQL } from '../appointments/status.js';

// Administración del catálogo (servicios, sedes, profesionales) y de las reglas de disponibilidad.
// Ningún dato institucional está escrito en el código: todo se registra desde el panel.

const hhmm = (col, alias) => `to_char(${col}, 'HH24:MI') AS "${alias}"`;

/** Código interno legible a partir del nombre: "Sede Norte" → "SEDE-NORTE". */
function slug(name) {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
}

async function uniqueCode(db, table, name) {
  const base = slug(name) || 'ITEM';
  for (let i = 0; i < 50; i++) {
    const code = i === 0 ? base : `${base}-${i + 1}`;
    const { rows } = await db.query(`SELECT 1 FROM ${table} WHERE code = $1`, [code]);
    if (!rows.length) return code;
  }
  throw conflict('No se pudo generar un código único: cambie el nombre');
}

// ---- Alcance: todo lo del catálogo pertenece a una institución, y un usuario de alcance limitado solo toca sus sedes/agendas.
// Lo que queda fuera responde 404 (igual que inexistente). Los identificadores del cliente nunca definen la institución.

const instOf = (req) => req.user.institution_id;
const fullScope = (req) => req.accessContext?.scope?.full === true;

async function assertSite(db, req, siteId, msg = 'Sede no encontrada') {
  const { rows } = await db.query('SELECT 1 FROM sites WHERE id = $1 AND institution_id = $2', [siteId, instOf(req)]);
  if (!rows[0] || (!fullScope(req) && !req.accessContext.scope.siteIds.includes(Number(siteId)))) throw notFound(msg);
}

async function assertProfessional(db, req, professionalId, msg = 'Profesional no encontrado') {
  const { rows } = await db.query(
    `SELECT p.id, EXISTS (SELECT 1 FROM professional_sites ps WHERE ps.professional_id = p.id AND ps.site_id = ANY($3::int[])) AS "inSite"
       FROM professionals p WHERE p.id = $1 AND p.institution_id = $2`,
    [professionalId, instOf(req), req.accessContext?.scope?.siteIds ?? []],
  );
  const scope = req.accessContext.scope;
  if (!rows[0] || (!scope.full && !rows[0].inSite && !scope.professionalIds.includes(Number(professionalId)))) throw notFound(msg);
}

function setClause(fields, startAt = 2) {
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
  return {
    sql: entries.map(([col], i) => `${col} = $${i + startAt}`).join(', '),
    values: entries.map(([, v]) => v),
    empty: entries.length === 0,
  };
}

// ---------------------------------------------------------------- servicios

export async function listServices(req) {
  const { rows } = await query(
    `SELECT sp.id, sp.code, sp.name, sp.description, sp.slot_minutes AS "slotMinutes",
            sp.interval_minutes AS "intervalMinutes", sp.requires_reason AS "requiresReason", sp.active,
            sp.saludsystem_cups_first AS "cupsFirst", sp.saludsystem_cups_control AS "cupsControl",
            (SELECT count(*)::int FROM professional_services ps
               JOIN professionals p ON p.id = ps.professional_id AND p.active
              WHERE ps.specialty_id = sp.id) AS "professionalCount"
       FROM specialties sp WHERE sp.institution_id = $1 ORDER BY sp.active DESC, sp.name`,
    [instOf(req)],
  );
  return rows;
}

export async function createService(req, body) {
  return withTransaction(async (db) => {
    const code = await uniqueCode(db, 'specialties', body.name);
    const { rows } = await db.query(
      `INSERT INTO specialties (code, name, description, slot_minutes, interval_minutes, requires_reason, active, institution_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [code, body.name, body.description ?? null, body.slotMinutes, body.intervalMinutes ?? null,
        body.requiresReason ?? false, body.active ?? true, instOf(req)],
    );
    await audit(req, { action: 'CREAR_SERVICIO', module: 'catalog', entity: 'service', entityId: rows[0].id, detail: { nombre: body.name } }, db);
    return { id: rows[0].id };
  });
}

export async function updateService(req, id, body) {
  const set = setClause({
    name: body.name, description: body.description, slot_minutes: body.slotMinutes,
    interval_minutes: body.intervalMinutes, requires_reason: body.requiresReason, active: body.active,
  });
  if (set.empty) throw badRequest('Nada que actualizar');
  const { rows } = await query(
    `UPDATE specialties SET ${set.sql}, updated_at = now() WHERE id = $1 AND institution_id = $${set.values.length + 2} RETURNING id`,
    [id, ...set.values, instOf(req)],
  );
  if (!rows[0]) throw notFound('Servicio no encontrado');
  await audit(req, { action: 'ACTUALIZAR_SERVICIO', module: 'catalog', entity: 'service', entityId: id, detail: body });
  return { ok: true };
}

// ---------------------------------------------------------------- sedes

export async function listSites(req) {
  const scope = req.accessContext.scope;
  const { rows } = await query(
    `SELECT si.id, si.code, si.name, si.address, si.city, si.phone, si.email, si.active,
            COALESCE((SELECT json_agg(json_build_object('id', h.id, 'weekday', h.weekday,
                                                        'open', to_char(h.open_time, 'HH24:MI'),
                                                        'close', to_char(h.close_time, 'HH24:MI'))
                               ORDER BY h.weekday, h.open_time)
                        FROM site_hours h WHERE h.site_id = si.id), '[]') AS hours,
            (SELECT count(*)::int FROM professional_sites pt
               JOIN professionals p ON p.id = pt.professional_id AND p.active
              WHERE pt.site_id = si.id) AS "professionalCount"
       FROM sites si WHERE si.institution_id = $1 AND ($2::boolean OR si.id = ANY($3::int[])) ORDER BY si.active DESC, si.name`,
    [instOf(req), scope.full, scope.siteIds],
  );
  return rows;
}

export async function createSite(req, body) {
  return withTransaction(async (db) => {
    const code = await uniqueCode(db, 'sites', body.name);
    const { rows } = await db.query(
      `INSERT INTO sites (code, name, address, city, phone, email, active, institution_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [code, body.name, body.address ?? null, body.city ?? null, body.phone ?? null, body.email ?? null, body.active ?? true, instOf(req)],
    );
    await audit(req, { action: 'CREAR_SEDE', module: 'catalog', entity: 'site', entityId: rows[0].id, detail: { nombre: body.name } }, db);
    return { id: rows[0].id };
  });
}

export async function updateSite(req, id, body) {
  const set = setClause({
    name: body.name, address: body.address, city: body.city, phone: body.phone, email: body.email, active: body.active,
  });
  if (set.empty) throw badRequest('Nada que actualizar');
  await assertSite({ query }, req, id);
  const { rows } = await query(`UPDATE sites SET ${set.sql}, updated_at = now() WHERE id = $1 RETURNING id`, [id, ...set.values]);
  if (!rows[0]) throw notFound('Sede no encontrada');
  await audit(req, { action: 'ACTUALIZAR_SEDE', module: 'catalog', entity: 'site', entityId: id, detail: body });
  return { ok: true };
}

/** Reemplaza el horario de atención completo de la sede. */
export async function setSiteHours(req, id, hours) {
  const byDay = new Map();
  for (const h of hours) {
    const block = { startMin: timeToMinutes(h.open), endMin: timeToMinutes(h.close) };
    if (block.endMin <= block.startMin) throw badRequest('La hora de cierre debe ser posterior a la de apertura');
    const day = byDay.get(h.weekday) ?? [];
    if (overlapsAny(block.startMin, block.endMin, day)) throw conflict('Los horarios de un mismo día no pueden solaparse');
    byDay.set(h.weekday, [...day, block]);
  }
  const schedulesOutside = await withTransaction(async (db) => {
    await assertSite(db, req, id);
    const { rows } = await db.query('SELECT id FROM sites WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw notFound('Sede no encontrada');
    await db.query('DELETE FROM site_hours WHERE site_id = $1', [id]);
    for (const h of hours) {
      await db.query('INSERT INTO site_hours (site_id, weekday, open_time, close_time) VALUES ($1,$2,$3,$4)', [id, h.weekday, h.open, h.close]);
    }
    // Los horarios de profesionales no se borran ni se cambian: se informa cuántos quedan (total o parcialmente) por fuera.
    const { rows: [outside] } = await db.query(
      `SELECT count(*)::int AS n FROM schedules s
        WHERE s.site_id = $1 AND EXISTS (SELECT 1 FROM site_hours h WHERE h.site_id = $1)
          AND NOT EXISTS (SELECT 1 FROM site_hours h WHERE h.site_id = $1 AND h.weekday = s.weekday
                             AND h.open_time <= s.start_time AND h.close_time >= s.end_time)`,
      [id],
    );
    await audit(req, { action: 'CONFIGURAR_HORARIO_SEDE', module: 'availability', entity: 'site', entityId: id, detail: { bloques: hours.length, horariosPorFuera: outside.n } }, db);
    return outside.n;
  });
  return { ok: true, schedulesOutside };
}

// ---------------------------------------------------------------- profesionales

export async function listProfessionals(req) {
  const scope = req.accessContext.scope;
  const { rows } = await query(
    `SELECT p.id, p.full_name AS "fullName", p.active,
            COALESCE((SELECT array_agg(ps.specialty_id ORDER BY ps.specialty_id)
                        FROM professional_services ps WHERE ps.professional_id = p.id), '{}') AS "serviceIds",
            COALESCE((SELECT array_agg(pt.site_id ORDER BY pt.site_id)
                        FROM professional_sites pt WHERE pt.professional_id = p.id), '{}') AS "siteIds",
            COALESCE((SELECT json_agg(json_build_object('id', s.id, 'weekday', s.weekday, 'siteId', s.site_id,
                                                        'start', to_char(s.start_time, 'HH24:MI'),
                                                        'end', to_char(s.end_time, 'HH24:MI'))
                               ORDER BY s.weekday, s.start_time)
                        FROM schedules s WHERE s.professional_id = p.id), '[]') AS schedules
       FROM professionals p
      WHERE p.institution_id = $1
        AND ($2::boolean OR p.id = ANY($4::int[])
             OR EXISTS (SELECT 1 FROM professional_sites x WHERE x.professional_id = p.id AND x.site_id = ANY($3::int[])))
      ORDER BY p.active DESC, p.full_name`,
    [instOf(req), scope.full, scope.siteIds, scope.professionalIds],
  );
  return rows;
}

async function replaceAssociations(db, req, professionalId, { serviceIds, siteIds: requested }) {
  // Servicios y sedes que envía el cliente: deben ser de la institución del usuario (y, las sedes, de su alcance).
  for (const sid of new Set(serviceIds ?? [])) {
    const { rows } = await db.query('SELECT 1 FROM specialties WHERE id = $1 AND institution_id = $2', [sid, instOf(req)]);
    if (!rows[0]) throw badRequest('El servicio o la sede indicados no existen');
  }
  // Quien gestiona solo parte de las sedes no agrega ni quita las demás: las ajenas se conservan como estaban.
  let siteIds = requested;
  let foreign = [];
  if (requested && !fullScope(req)) {
    const { rows } = await db.query(
      'SELECT site_id FROM professional_sites WHERE professional_id = $1 AND NOT (site_id = ANY($2::int[]))',
      [professionalId, req.accessContext.scope.siteIds],
    );
    foreign = rows.map((r) => r.site_id);
    siteIds = [...new Set([...requested, ...foreign])];
  }
  for (const sid of new Set(siteIds ?? [])) {
    if (foreign.includes(sid)) continue;
    try { await assertSite(db, req, sid); } catch { throw badRequest('El servicio o la sede indicados no existen'); }
  }
  if (serviceIds) {
    await db.query('DELETE FROM professional_services WHERE professional_id = $1', [professionalId]);
    for (const sid of new Set(serviceIds)) {
      await db.query('INSERT INTO professional_services (professional_id, specialty_id) VALUES ($1,$2)', [professionalId, sid]);
    }
  }
  if (siteIds) {
    const { rows: inUse } = await db.query(
      'SELECT DISTINCT site_id FROM schedules WHERE professional_id = $1 AND NOT (site_id = ANY($2::int[]))',
      [professionalId, siteIds],
    );
    if (inUse.length) throw conflict('No se puede quitar una sede en la que el profesional tiene horarios: elimine primero esos horarios');
    await db.query('DELETE FROM professional_sites WHERE professional_id = $1', [professionalId]);
    for (const sid of new Set(siteIds)) {
      await db.query('INSERT INTO professional_sites (professional_id, site_id) VALUES ($1,$2)', [professionalId, sid]);
    }
  }
}

/** Una clave foránea inválida (servicio o sede inexistente) se responde como error de datos. */
const fkAsBadRequest = (err) => (err.code === '23503' ? badRequest('El servicio o la sede indicados no existen') : err);

export async function createProfessional(req, body) {
  try {
    return await withTransaction(async (db) => {
      const { rows } = await db.query(
        'INSERT INTO professionals (full_name, active, institution_id) VALUES ($1,$2,$3) RETURNING id', [body.fullName, body.active ?? true, instOf(req)],
      );
      await replaceAssociations(db, req, rows[0].id, { serviceIds: body.serviceIds ?? [], siteIds: body.siteIds ?? [] });
      await audit(req, { action: 'CREAR_PROFESIONAL', module: 'catalog', entity: 'professional', entityId: rows[0].id, detail: { nombre: body.fullName } }, db);
      return { id: rows[0].id };
    });
  } catch (err) {
    throw fkAsBadRequest(err);
  }
}

export async function updateProfessional(req, id, body) {
  try {
    await withTransaction(async (db) => {
      await assertProfessional(db, req, id);
      const { rows } = await db.query('SELECT id FROM professionals WHERE id = $1 FOR UPDATE', [id]);
      if (!rows[0]) throw notFound('Profesional no encontrado');
      const set = setClause({ full_name: body.fullName, active: body.active });
      if (!set.empty) {
        await db.query(`UPDATE professionals SET ${set.sql}, updated_at = now() WHERE id = $1`, [id, ...set.values]);
      }
      await replaceAssociations(db, req, id, body);
      await audit(req, { action: 'ACTUALIZAR_PROFESIONAL', module: 'catalog', entity: 'professional', entityId: id, detail: body }, db);
    });
    return { ok: true };
  } catch (err) {
    throw fkAsBadRequest(err);
  }
}

// ---------------------------------------------------------------- horarios semanales

/**
 * Agrega un bloque de atención semanal. Reglas:
 *  - El profesional debe estar asociado a la sede.
 *  - No puede solaparse con otro bloque del mismo profesional ese día, en ninguna sede
 *    (una persona no puede atender en dos lugares a la vez).
 *  - Si la sede tiene horario de atención configurado, el bloque debe quedar dentro de él.
 */
export async function addSchedule(req, professionalId, { siteId, weekday, start, end }) {
  const startMin = timeToMinutes(start);
  const endMin = timeToMinutes(end);
  if (endMin <= startMin) throw badRequest('La hora final debe ser posterior a la inicial');

  return withTransaction(async (db) => {
    await assertProfessional(db, req, professionalId);
    await assertSite(db, req, siteId, 'La sede indicada no existe');
    const { rows: prof } = await db.query('SELECT id FROM professionals WHERE id = $1 FOR UPDATE', [professionalId]);
    if (!prof[0]) throw notFound('Profesional no encontrado');
    const { rows: link } = await db.query(
      'SELECT 1 FROM professional_sites WHERE professional_id = $1 AND site_id = $2', [professionalId, siteId],
    );
    if (!link[0]) throw badRequest('El profesional no está asociado a esa sede');

    const { rows: existing } = await db.query(
      `SELECT ${hhmm('start_time', 'start')}, ${hhmm('end_time', 'end')} FROM schedules WHERE professional_id = $1 AND weekday = $2`,
      [professionalId, weekday],
    );
    const blocks = existing.map((b) => ({ startMin: timeToMinutes(b.start), endMin: timeToMinutes(b.end) }));
    if (overlapsAny(startMin, endMin, blocks)) throw conflict('El horario se cruza con otro bloque del mismo profesional ese día');

    const { rows: siteHours } = await db.query(
      `SELECT weekday, ${hhmm('open_time', 'open')}, ${hhmm('close_time', 'close')} FROM site_hours WHERE site_id = $1`, [siteId],
    );
    if (siteHours.length) {
      const inside = siteHours.some((h) => h.weekday === weekday
        && timeToMinutes(h.open) <= startMin && endMin <= timeToMinutes(h.close));
      if (!inside) throw conflict('El horario queda por fuera del horario de atención de la sede');
    }

    const { rows } = await db.query(
      'INSERT INTO schedules (professional_id, site_id, weekday, start_time, end_time) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [professionalId, siteId, weekday, start, end],
    );
    await audit(req, {
      action: 'CREAR_HORARIO', module: 'availability', entity: 'schedule', entityId: rows[0].id,
      detail: { professionalId, siteId, weekday, start, end },
    }, db);
    return { id: rows[0].id };
  });
}

export async function removeSchedule(req, id) {
  const { rows: owner } = await query('SELECT professional_id, site_id FROM schedules WHERE id = $1', [id]);
  if (!owner[0]) throw notFound('Horario no encontrado');
  await assertProfessional({ query }, req, owner[0].professional_id, 'Horario no encontrado');
  await assertSite({ query }, req, owner[0].site_id, 'Horario no encontrado');
  const { rows } = await query(
    `DELETE FROM schedules WHERE id = $1
     RETURNING professional_id AS "professionalId", site_id AS "siteId", weekday, ${hhmm('start_time', 'start')}, ${hhmm('end_time', 'end')}`,
    [id],
  );
  if (!rows[0]) throw notFound('Horario no encontrado');
  await audit(req, { action: 'ELIMINAR_HORARIO', module: 'availability', entity: 'schedule', entityId: id, detail: rows[0] });
  return { ok: true };
}

// ---------------------------------------------------------------- bloqueos, festivos, ausencias, aperturas

export async function listExceptions(req, { from, to }) {
  const scope = req.accessContext.scope;
  const { rows } = await query(
    `SELECT e.id, e.kind, e.site_id AS "siteId", si.name AS "siteName",
            e.professional_id AS "professionalId", p.full_name AS "professionalName",
            e.start_at AS "startAt", e.end_at AS "endAt", e.reason, u.username AS "createdBy", e.created_at AS "createdAt",
            (SELECT count(*)::int FROM appointments a
              WHERE e.kind <> 'APERTURA_EXTRA' AND a.status NOT IN ${FINAL_SQL}
                AND a.start_at < e.end_at AND a.end_at > e.start_at
                AND (e.site_id IS NULL OR a.site_id = e.site_id)
                AND (e.professional_id IS NULL OR a.professional_id = e.professional_id)) AS "affectedAppointments"
       FROM agenda_exceptions e
       LEFT JOIN sites si ON si.id = e.site_id
       LEFT JOIN professionals p ON p.id = e.professional_id
       LEFT JOIN users u ON u.id = e.created_by
      WHERE e.end_at > $1 AND e.start_at < $2
        -- Cierres generales (sin sede ni profesional) se muestran a todos; los demás, solo los de la institución del usuario.
        AND ((e.site_id IS NULL AND e.professional_id IS NULL)
             OR (($3::boolean OR e.site_id = ANY($4::int[]) OR e.professional_id = ANY($5::int[]))
                 AND (e.site_id IS NULL OR si.institution_id = $6)
                 AND (e.professional_id IS NULL OR p.institution_id = $6)))
      ORDER BY e.start_at, e.id`,
    [from, to, scope.full, scope.siteIds, scope.professionalIds, instOf(req)],
  );
  return rows;
}

/**
 * Crea un cierre (festivo, día no laborable, bloqueo, ausencia) o una apertura extraordinaria.
 * Un cierre NO cancela citas existentes: devuelve cuántas quedan afectadas para que el personal
 * las reprograme o cancele (el sistema no toma esa decisión por su cuenta).
 */
export async function createException(req, body) {
  if (body.endAt <= body.startAt) throw badRequest('La fecha final debe ser posterior a la inicial');
  if (body.kind === 'APERTURA_EXTRA' && (!body.siteId || !body.professionalId)) {
    throw badRequest('Una apertura extraordinaria requiere profesional y sede');
  }
  if (body.kind === 'AUSENCIA' && !body.professionalId) throw badRequest('Una ausencia requiere indicar el profesional');

  try {
    return await withTransaction(async (db) => {
      // Sede y profesional vienen del cliente: deben ser de la institución y del alcance del usuario. Un cierre general
      // (sin sede ni profesional) solo lo crea quien tiene alcance completo.
      if (body.siteId) await assertSite(db, req, body.siteId, 'La sede indicada no existe');
      if (body.professionalId) await assertProfessional(db, req, body.professionalId, 'El profesional indicado no existe');
      if (!body.siteId && !body.professionalId && !fullScope(req)) throw notFound('No tiene alcance para registrar cierres generales');
      if (body.kind === 'APERTURA_EXTRA') {
        await db.query('SELECT id FROM professionals WHERE id = $1 FOR UPDATE', [body.professionalId]);
        const { rows: link } = await db.query(
          'SELECT 1 FROM professional_sites WHERE professional_id = $1 AND site_id = $2', [body.professionalId, body.siteId],
        );
        if (!link[0]) throw badRequest('El profesional no está asociado a esa sede');
        const { rows: clash } = await db.query(
          `SELECT 1 FROM agenda_exceptions
            WHERE kind = 'APERTURA_EXTRA' AND professional_id = $1 AND start_at < $3 AND end_at > $2 LIMIT 1`,
          [body.professionalId, body.startAt, body.endAt],
        );
        if (clash.length) throw conflict('Ya existe una apertura extraordinaria de ese profesional en ese horario');
      }
      const { rows } = await db.query(
        `INSERT INTO agenda_exceptions (kind, site_id, professional_id, start_at, end_at, reason, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [body.kind, body.siteId ?? null, body.professionalId ?? null, body.startAt, body.endAt, body.reason ?? null, req.user.id],
      );
      const { rows: affected } = await db.query(
        `SELECT count(*)::int AS n FROM appointments a
          WHERE $1 <> 'APERTURA_EXTRA' AND a.status NOT IN ${FINAL_SQL}
            AND a.start_at < $3 AND a.end_at > $2
            AND ($4::int IS NULL OR a.site_id = $4) AND ($5::int IS NULL OR a.professional_id = $5)`,
        [body.kind, body.startAt, body.endAt, body.siteId ?? null, body.professionalId ?? null],
      );
      await audit(req, {
        action: 'CREAR_EXCEPCION_AGENDA', module: 'availability', entity: 'agenda_exception', entityId: rows[0].id,
        detail: { ...body, citasAfectadas: affected[0].n },
      }, db);
      return { id: rows[0].id, affectedAppointments: affected[0].n };
    });
  } catch (err) {
    throw fkAsBadRequest(err);
  }
}

/**
 * Registro en lote de festivos o días no laborables (días completos). Las fechas las aporta la Clínica: el sistema no
 * precarga ni calcula ningún calendario. Todo o nada; las que ya estaban registradas con el mismo tipo y sede se omiten.
 */
export async function createHolidays(req, { kind, siteId = null, days }) {
  try {
    return await withTransaction(async (db) => {
      if (siteId) await assertSite(db, req, siteId, 'La sede indicada no existe');
      else if (!fullScope(req)) throw notFound('No tiene alcance para registrar cierres generales');
      // Dos registros en lote simultáneos no deben duplicar fechas.
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['agenda_exceptions:lote']);

      let created = 0;
      let skipped = 0;
      const affected = new Set();
      for (const { date, startAt, endAt, reason } of days) {
        const { rows: same } = await db.query(
          `SELECT 1 FROM agenda_exceptions
            WHERE kind = $1 AND site_id IS NOT DISTINCT FROM $2 AND professional_id IS NULL AND start_at <= $3 AND end_at >= $4 LIMIT 1`,
          [kind, siteId, startAt, endAt],
        );
        if (same.length) { skipped += 1; continue; }
        const { rows } = await db.query(
          `INSERT INTO agenda_exceptions (kind, site_id, start_at, end_at, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [kind, siteId, startAt, endAt, reason ?? null, req.user.id],
        );
        created += 1;
        const { rows: hit } = await db.query(
          `SELECT id FROM appointments WHERE status NOT IN ${FINAL_SQL} AND start_at < $2 AND end_at > $1 AND ($3::int IS NULL OR site_id = $3)`,
          [startAt, endAt, siteId],
        );
        for (const a of hit) affected.add(a.id);
        await audit(req, {
          action: 'CREAR_EXCEPCION_AGENDA', module: 'availability', entity: 'agenda_exception', entityId: rows[0].id,
          detail: { kind, siteId, date, reason: reason ?? null, enLote: true, citasAfectadas: hit.length },
        }, db);
      }
      return { created, skipped, affectedAppointments: affected.size };
    });
  } catch (err) {
    throw fkAsBadRequest(err);
  }
}

export async function removeException(req, id) {
  const { rows: owner } = await query('SELECT site_id, professional_id FROM agenda_exceptions WHERE id = $1', [id]);
  if (!owner[0]) throw notFound('Registro no encontrado');
  if (owner[0].site_id) await assertSite({ query }, req, owner[0].site_id, 'Registro no encontrado');
  if (owner[0].professional_id) await assertProfessional({ query }, req, owner[0].professional_id, 'Registro no encontrado');
  if (!owner[0].site_id && !owner[0].professional_id && !fullScope(req)) throw notFound('Registro no encontrado');
  const { rows } = await query('DELETE FROM agenda_exceptions WHERE id = $1 RETURNING kind, start_at, end_at', [id]);
  if (!rows[0]) throw notFound('Registro no encontrado');
  await audit(req, { action: 'ELIMINAR_EXCEPCION_AGENDA', module: 'availability', entity: 'agenda_exception', entityId: id, detail: rows[0] });
  return { ok: true };
}
