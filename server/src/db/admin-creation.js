// Creación del PRIMER administrador de una institución. Lógica pura (sin lectura de contraseñas ni de la consola)
// para que el script (`create-admin.js`) y las pruebas usen exactamente el mismo código.
//
// Garantías:
//  - Solo CREA: nunca modifica, reactiva ni asciende a un usuario existente (no hay ON CONFLICT DO UPDATE).
//  - La institución debe indicarse y existir; el usuario nace en ella.
//  - Recibe únicamente el perfil del sistema ADMINISTRADOR (sin perfiles adicionales, sin permisos sueltos) y el alcance
//    de su institución: la misma forma en que el panel crea administradores (rbac.service.createUser).
//  - Todo ocurre en una transacción: usuario, alcance y auditoría quedan juntos o no queda nada.
//  - La contraseña nunca se escribe en la auditoría, en mensajes de error ni en la salida.
//  - session_version: el usuario nace en 0 y no existía ninguna sesión suya; como nunca se toca a un usuario existente,
//    no hay sesiones anteriores que invalidar.
import bcrypt from 'bcryptjs';

export class AdminCreationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AdminCreationError';
    this.code = code;
  }
}

export const AUDIT_ACTION = 'CREAR_ADMINISTRADOR_INSTITUCIONAL';
const BCRYPT_ROUNDS = 12;

const COMMON = ['contraseña', 'password', 'admin', 'salutis', 'saluddivina', 'qwerty', '123456', 'abcdef'];

/** Devuelve la lista de problemas de la contraseña (vacía si es válida). Nunca incluye la contraseña en los textos. */
export function passwordProblems(password, { username = '', fullName = '' } = {}) {
  const problems = [];
  const p = typeof password === 'string' ? password : '';
  if (p.length < 12) problems.push('debe tener al menos 12 caracteres');
  if (Buffer.byteLength(p, 'utf8') > 72) problems.push('no puede superar 72 bytes (límite de bcrypt)');
  if (!/[a-z]/.test(p)) problems.push('debe incluir una minúscula');
  if (!/[A-Z]/.test(p)) problems.push('debe incluir una mayúscula');
  if (!/\d/.test(p)) problems.push('debe incluir un número');
  if (!/[^A-Za-z0-9]/.test(p)) problems.push('debe incluir un símbolo');
  if (/(.)\1{3,}/.test(p)) problems.push('no puede repetir el mismo carácter 4 veces seguidas');
  const lower = p.toLowerCase();
  if (username.length >= 3 && lower.includes(username.toLowerCase())) problems.push('no puede contener el nombre de usuario');
  if (COMMON.some((w) => lower.includes(w))) problems.push('contiene una palabra o secuencia demasiado común');
  for (const part of fullName.toLowerCase().split(/\s+/).filter((w) => w.length >= 5)) {
    if (lower.includes(part)) { problems.push('no puede contener su nombre'); break; }
  }
  return problems;
}

/**
 * Crea el administrador institucional. `db` es un pool de pg con permisos de dueño (DATABASE_ADMIN_URL).
 * Devuelve { id, username, institution } o lanza AdminCreationError.
 */
export async function createInstitutionAdmin(db, { username, fullName, institutionKey, password }) {
  const user = String(username ?? '').trim().toLowerCase();
  const name = String(fullName ?? '').trim().replace(/\s+/g, ' ');
  const instKey = String(institutionKey ?? '').trim();

  if (!/^[a-z0-9._-]{3,40}$/.test(user)) throw new AdminCreationError('USUARIO_INVALIDO', 'Usuario: 3 a 40 caracteres entre a-z, 0-9, punto, guion y guion bajo');
  if (name.length < 3 || name.length > 120) throw new AdminCreationError('NOMBRE_INVALIDO', 'Nombre completo: entre 3 y 120 caracteres');
  if (!instKey) throw new AdminCreationError('INSTITUCION_REQUERIDA', 'Debe indicar la institución (su clave, p. ej. --institution=principal)');
  const problems = passwordProblems(password, { username: user, fullName: name });
  if (problems.length) throw new AdminCreationError('CLAVE_INVALIDA', `Contraseña no válida: ${problems.join('; ')}`);

  // El hash se calcula antes de abrir la transacción (es lento y no debe retener bloqueos).
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const { rows: [inst] } = await client.query('SELECT id, key, name FROM institutions WHERE key = $1 AND active FOR SHARE', [instKey]);
    if (!inst) throw new AdminCreationError('INSTITUCION_INEXISTENTE', `La institución "${instKey}" no existe o está inactiva`);

    // Solo el perfil del SISTEMA (global): un perfil personalizado homónimo de otra institución no sirve.
    const { rows: [role] } = await client.query(
      "SELECT id FROM roles WHERE code = 'ADMINISTRADOR' AND is_system AND institution_id IS NULL AND active",
    );
    if (!role) throw new AdminCreationError('PERFIL_INEXISTENTE', 'No existe el perfil ADMINISTRADOR: ejecute primero npm run db:migrate');

    // Sin ON CONFLICT: si el usuario existe (aunque lo cree otro proceso a la vez), el INSERT falla y no se toca nada.
    let created;
    try {
      ({ rows: [created] } = await client.query(
        `INSERT INTO users (username, full_name, password_hash, role_id, institution_id)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [user, name, hash, role.id, inst.id],
      ));
    } catch (err) {
      if (err.code === '23505') throw new AdminCreationError('USUARIO_EXISTENTE', `El usuario "${user}" ya existe: este proceso no modifica usuarios existentes`);
      throw err;
    }

    // Alcance: toda su institución (igual que cualquier usuario creado desde el panel). Sin perfiles adicionales.
    await client.query("INSERT INTO user_scopes (user_id, scope_type) VALUES ($1, 'INSTITUCION')", [created.id]);

    await client.query(
      `INSERT INTO audit_logs (user_id, username, action, module, entity, entity_id, result, detail)
       VALUES (NULL, NULL, $1, 'sistema', 'user', $2, 'EXITO', $3)`,
      [AUDIT_ACTION, user, JSON.stringify({ institucion: inst.key, perfil: 'ADMINISTRADOR', origen: 'script db:create-admin' })],
    );

    await client.query('COMMIT');
    return { id: created.id, username: user, institution: inst.key };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* la conexión ya estaba rota: no hay nada que deshacer */ }
    throw err;
  } finally {
    client.release();
  }
}
