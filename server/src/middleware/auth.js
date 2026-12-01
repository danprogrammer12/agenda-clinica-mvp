import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { HttpError } from '../lib/errors.js';
import { audit } from '../modules/audit/audit.service.js';
import { loadAuthorization } from '../modules/security/authz.js';

export const SESSION_COOKIE = 'agenda_session';

const JWT_ALGORITHM = 'HS256';

/**
 * La sesión lleva la versión de sesión del usuario (`sv`). Al cerrar sesión o cambiar la contraseña
 * la versión aumenta y todas las sesiones emitidas antes dejan de ser válidas.
 */
export function issueSession(res, user, amr = ['pwd']) {
  // amr: factores comprobados en este inicio de sesión (pwd = contraseña, otp = aplicación, recovery = código de recuperación).
  const token = jwt.sign({ sub: user.id, sv: user.session_version, amr }, config.jwtSecret, {
    algorithm: JWT_ALGORITHM, expiresIn: `${config.sessionHours}h`,
  });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.secureCookies,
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
    `SELECT u.id, u.username, u.full_name, u.active, u.professional_id, u.session_version, u.role_id, u.institution_id,
            r.code AS role, r.name AS role_name, (u.mfa_enabled_at IS NOT NULL) AS "mfaEnabled"
       FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1`,
    [userId],
  );
  const user = rows[0];
  if (user) {
    // Perfiles (principal + adicionales), permisos efectivos (con implicaciones) y alcance: siempre desde la base.
    const authz = await loadAuthorization(user);
    user.profiles = authz.profiles;
    user.permissions = authz.permissions;
    user.scope = authz.scope;
    // Perfil heredado PROFESIONAL: su alcance es siempre su propia agenda (sin vínculo no ve ninguna: el id -1 no existe).
    if (user.role === 'PROFESIONAL') {
      user.scope = { institutionId: user.institution_id, full: false, siteIds: [], professionalIds: [user.professional_id ?? -1] };
    }
    user.mfaRequired = mfaRequiredFor(user.profiles.map((p) => p.code));
    user.mfaSetupRequired = user.mfaRequired && !user.mfaEnabled;
  }
  return user;
}

/** Política de doble factor (MFA_ENFORCE): off · admins (Administrador y Coordinador) · all. */
export function mfaRequiredFor(roles) {
  const codes = Array.isArray(roles) ? roles : [roles];
  if (config.mfaEnforce === 'all') return true;
  if (config.mfaEnforce === 'admins') return codes.some((c) => ['ADMINISTRADOR', 'COORDINADOR'].includes(c));
  return false;
}

export const requireAuth = authenticate({ allowMfaSetup: false });
/** Para las rutas de la propia cuenta: permite entrar a activar el doble factor cuando es obligatorio. */
export const requireAuthAllowingSetup = authenticate({ allowMfaSetup: true });

function authenticate({ allowMfaSetup }) {
  return async (req, _res, next) => {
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
    // Con doble factor activo, la sesión debe haberse abierto con el segundo factor.
    if (user.mfaEnabled && !payload.amr?.some((f) => f === 'otp' || f === 'recovery')) {
      throw new HttpError(401, 'Ingrese de nuevo para confirmar la verificación en dos pasos.');
    }
    if (user.mfaSetupRequired && !allowMfaSetup) {
      const err = new HttpError(403, 'Debe activar la verificación en dos pasos para continuar.');
      err.code = 'MFA_SETUP_REQUIRED';
      throw err;
    }
    req.user = user;
    req.sessionFactors = payload.amr;
    req.accessContext = accessContext(user);
    next();
  } catch (err) {
    next(err);
  }
  };
}

/**
 * Contexto de acceso del usuario, derivado SOLO de la sesión autenticada: permisos efectivos y alcance (institución, sedes, agendas).
 * `professionalId` se conserva como compatibilidad para el perfil heredado PROFESIONAL (agenda propia; sin vínculo no ve ninguna).
 */
export function accessContext(user) {
  return {
    userId: user.id,
    permissions: user.permissions,
    scope: user.scope,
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
