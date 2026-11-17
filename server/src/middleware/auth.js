import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { HttpError } from '../lib/errors.js';
import { audit } from '../modules/audit/audit.service.js';

export const SESSION_COOKIE = 'agenda_session';

const JWT_ALGORITHM = 'HS256';

/**
 * La sesión lleva la versión de sesión del usuario (`sv`). Al cerrar sesión o cambiar la contraseña
 * la versión aumenta y todas las sesiones emitidas antes dejan de ser válidas.
 */
export function issueSession(res, user) {
  const token = jwt.sign({ sub: user.id, sv: user.session_version }, config.jwtSecret, {
    algorithm: JWT_ALGORITHM, expiresIn: `${config.sessionHours}h`,
  });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.env === 'production',
    maxAge: config.sessionHours * 3600 * 1000,
    path: '/api',
  });
}

export function clearSession(res) {
  res.clearCookie(SESSION_COOKIE, { path: '/api' });
}

/**
 * Carga el usuario y sus permisos desde la BD en cada petición: si un administrador desactiva
 * a un usuario o cambia su rol, el efecto es inmediato.
 */
export async function loadUser(userId) {
  const { rows } = await query(
    `SELECT u.id, u.username, u.full_name, u.active, u.professional_id, u.session_version, r.code AS role, r.name AS role_name,
            COALESCE(array_agg(p.code) FILTER (WHERE p.code IS NOT NULL), '{}') AS permissions
       FROM users u
       JOIN roles r ON r.id = u.role_id
       LEFT JOIN role_permissions rp ON rp.role_id = r.id
       LEFT JOIN permissions p ON p.id = rp.permission_id
      WHERE u.id = $1
      GROUP BY u.id, r.code, r.name`,
    [userId],
  );
  return rows[0];
}

export async function requireAuth(req, _res, next) {
  try {
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) throw new HttpError(401, 'Sesión requerida');
    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret, { algorithms: [JWT_ALGORITHM] });
    } catch {
      throw new HttpError(401, 'Sesión inválida o expirada');
    }
    const user = await loadUser(payload.sub);
    if (!user || !user.active) throw new HttpError(401, 'Usuario inactivo o inexistente');
    if (payload.sv !== user.session_version) throw new HttpError(401, 'La sesión fue cerrada. Ingrese de nuevo.');
    req.user = user;
    req.accessContext = accessContext(user);
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Alcance de datos del usuario. El rol PROFESIONAL solo ve su propia agenda: si su usuario no está
 * vinculado a un profesional, no ve ninguna (id -1 no existe).
 */
export function accessContext(user) {
  return {
    permissions: user.permissions,
    professionalId: user.role === 'PROFESIONAL' ? (user.professional_id ?? -1) : null,
  };
}

/** RBAC: exige que el usuario autenticado tenga el permiso indicado (o alguno, si se pasan varios). */
export function requirePermission(...permissions) {
  const permission = permissions.join(' | ');
  return async (req, _res, next) => {
    if (permissions.some((p) => req.user?.permissions.includes(p))) return next();
    await audit(req, {
      action: 'ACCESO_DENEGADO', module: 'auth', result: 'DENEGADO',
      detail: { permission, method: req.method, path: req.originalUrl },
    });
    next(new HttpError(403, 'No tiene permisos para esta acción'));
  };
}
