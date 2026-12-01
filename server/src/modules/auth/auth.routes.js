import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../../config.js';
import { query } from '../../db/pool.js';
import { asyncHandler, badRequest, HttpError, parse } from '../../lib/errors.js';
import { limiter } from '../../lib/rate-limit.js';
import { open, seal } from '../../lib/secret-box.js';
import { generateSecret, otpauthUri, verifyCode } from '../../lib/totp.js';
import { clearSession, issueSession, loadUser, requireAuthAllowingSetup } from '../../middleware/auth.js';
import { audit } from '../audit/audit.service.js';
import { password as passwordRules } from '../security/password.js';
import { clearAttempts, forgiveAttempt, registerFailure, startAttempt } from './login-guard.js';

const router = Router();

// Solo cuentan los intentos fallidos: el personal de una sede sale por la misma IP pública
// y los ingresos correctos al inicio de turno no deben bloquear a sus compañeros.
const loginLimiter = limiter('auth-login', {
  limit: 10, skipSuccessfulRequests: true,
  message: 'Demasiados intentos de inicio de sesión. Intente de nuevo en unos minutos.',
});

const loginSchema = z.object({
  username: z.string().trim().toLowerCase().min(3).max(40),
  password: z.string().min(1).max(200),
});

// Hash ficticio para igualar el tiempo de respuesta cuando el usuario no existe.
const DUMMY_HASH = bcrypt.hashSync('usuario-inexistente', 12);
const BAD_LOGIN = 'Usuario o contraseña incorrectos. Tras varios intentos fallidos la cuenta se bloquea temporalmente.';

// Paso intermedio entre la contraseña y el segundo factor: ficha firmada de 5 minutos en una cookie
// httpOnly limitada a /api/auth (el JavaScript de la página no la ve y no sirve como sesión).
const MFA_COOKIE = 'agenda_mfa';
const MFA_TTL_S = 300;

async function completeLogin(req, res, userId, amr) {
  await query('UPDATE users SET last_login_at = now(), failed_logins = 0, locked_until = NULL WHERE id = $1', [userId]);
  const user = await loadUser(userId);
  req.user = user;
  await clearAttempts(req, user.username);
  issueSession(res, user, amr);
  res.clearCookie(MFA_COOKIE, { path: '/api/auth' });
  await audit(req, { action: 'LOGIN', module: 'auth', entity: 'user', entityId: user.id, detail: { factores: amr } });
  return user;
}

router.post('/login', loginLimiter, asyncHandler(async (req, res) => {
  const { username, password } = parse(loginSchema, req.body);
  const { rows } = await query(
    'SELECT id, password_hash, active, mfa_enabled_at, locked_until > now() AS locked FROM users WHERE username = $1',
    [username],
  );
  const record = rows[0];
  const blocked = (await startAttempt(req, username)) || Boolean(record?.locked);
  const ok = await bcrypt.compare(password, record?.password_hash ?? DUMMY_HASH);

  if (!record || !ok || !record.active || blocked) {
    if (record && !ok && !blocked) await registerFailure(record.id);
    const motivo = !record ? 'usuario inexistente' : blocked ? 'cuenta bloqueada' : !record.active ? 'usuario inactivo' : 'contraseña incorrecta';
    await audit(req, { action: 'LOGIN', module: 'auth', entity: 'user', entityId: record?.id ?? null, result: 'FALLO', detail: { username, motivo } });
    throw new HttpError(401, BAD_LOGIN);
  }

  if (record.mfa_enabled_at) {
    await forgiveAttempt(req, username);
    const challenge = jwt.sign({ sub: record.id, typ: 'mfa' }, config.jwtSecret, { algorithm: 'HS256', expiresIn: MFA_TTL_S });
    res.cookie(MFA_COOKIE, challenge, {
      httpOnly: true, sameSite: 'strict', secure: config.secureCookies, maxAge: MFA_TTL_S * 1000, path: '/api/auth',
    });
    return res.json({ mfaRequired: true });
  }
  const user = await completeLogin(req, res, record.id, ['pwd']);
  res.json({ user });
}));

// Segundo paso: código de la aplicación autenticadora o un código de recuperación.
router.post('/mfa/verify', loginLimiter, asyncHandler(async (req, res) => {
  const body = parse(z.object({
    code: z.string().trim().regex(/^\d{6}$/).optional(),
    recoveryCode: z.string().trim().toLowerCase().regex(/^[a-z0-9]{4}-[a-z0-9]{4}$/).optional(),
  }).refine((b) => b.code || b.recoveryCode, 'Escriba el código'), req.body);

  let userId;
  try {
    const payload = jwt.verify(req.cookies?.[MFA_COOKIE] ?? '', config.jwtSecret, { algorithms: ['HS256'] });
    if (payload.typ !== 'mfa') throw new Error('tipo');
    userId = payload.sub;
  } catch {
    throw new HttpError(401, 'El inicio de sesión venció. Escriba de nuevo su usuario y contraseña.');
  }
  const { rows: [u] } = await query(
    `SELECT id, username, active, mfa_secret_enc, mfa_last_step, mfa_recovery_hashes, locked_until > now() AS locked
       FROM users WHERE id = $1`,
    [userId],
  );
  if (!u || !u.active || !u.mfa_secret_enc || u.locked || (await startAttempt(req, u.username))) throw new HttpError(401, BAD_LOGIN);

  let amr = null;
  if (body.code) {
    const step = verifyCode(open(u.mfa_secret_enc), body.code, { lastStep: u.mfa_last_step == null ? null : Number(u.mfa_last_step) });
    if (step != null) {
      await query('UPDATE users SET mfa_last_step = $2 WHERE id = $1', [u.id, step]);
      amr = ['pwd', 'otp'];
    }
  } else {
    for (const [i, hash] of u.mfa_recovery_hashes.entries()) {
      if (await bcrypt.compare(body.recoveryCode, hash)) {
        const rest = u.mfa_recovery_hashes.filter((_, j) => j !== i); // cada código de recuperación sirve una vez
        await query('UPDATE users SET mfa_recovery_hashes = $2 WHERE id = $1', [u.id, rest]);
        amr = ['pwd', 'recovery'];
        break;
      }
    }
  }
  if (!amr) {
    await registerFailure(u.id);
    await audit(req, { action: 'LOGIN_MFA', module: 'auth', entity: 'user', entityId: u.id, result: 'FALLO', detail: { motivo: 'código incorrecto' } });
    throw new HttpError(401, 'Código incorrecto o ya utilizado.');
  }
  const user = await completeLogin(req, res, u.id, amr);
  res.json({ user });
}));

router.post('/logout', requireAuthAllowingSetup, asyncHandler(async (req, res) => {
  // Invalida en el servidor todas las sesiones abiertas del usuario (no solo borra la cookie de este navegador).
  await query('UPDATE users SET session_version = session_version + 1 WHERE id = $1', [req.user.id]);
  await audit(req, { action: 'LOGOUT', module: 'auth', entity: 'user', entityId: req.user.id });
  clearSession(res);
  res.status(204).end();
}));

router.get('/me', requireAuthAllowingSetup, (req, res) => res.json({ user: req.user }));

const passwordLimiter = limiter('auth-clave', {
  limit: 5, skipSuccessfulRequests: true, message: 'Demasiados intentos. Intente de nuevo en unos minutos.',
});

/** Cambio de la propia contraseña: exige la actual y cierra las demás sesiones. */
router.post('/password', passwordLimiter, requireAuthAllowingSetup, asyncHandler(async (req, res) => {
  const body = parse(z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordRules }), req.body);
  const { rows: [u] } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!(await bcrypt.compare(body.currentPassword, u.password_hash))) {
    await audit(req, { action: 'CAMBIAR_CLAVE', module: 'auth', entity: 'user', entityId: req.user.id, result: 'FALLO' });
    throw badRequest('La contraseña actual no es correcta.');
  }
  if (body.newPassword === body.currentPassword) throw badRequest('La contraseña nueva debe ser distinta de la actual.');
  await query('UPDATE users SET password_hash = $2, session_version = session_version + 1 WHERE id = $1',
    [req.user.id, await bcrypt.hash(body.newPassword, 12)]);
  await audit(req, { action: 'CAMBIAR_CLAVE', module: 'auth', entity: 'user', entityId: req.user.id });
  // Esta sesión se renueva con los mismos factores; las demás quedan invalidadas.
  issueSession(res, await loadUser(req.user.id), req.sessionFactors);
  res.status(204).end();
}));

// ---------------------------------------------------------------- activación del doble factor

/** Paso 1: genera una clave nueva (pendiente hasta que se confirme con un código). */
router.post('/mfa/setup', requireAuthAllowingSetup, asyncHandler(async (req, res) => {
  if (req.user.mfaEnabled) throw badRequest('La verificación en dos pasos ya está activa. Desactívela primero para cambiar de dispositivo.');
  const secret = generateSecret();
  await query('UPDATE users SET mfa_pending_enc = $2 WHERE id = $1', [req.user.id, seal(secret)]);
  await audit(req, { action: 'MFA_PREPARAR', module: 'auth', entity: 'user', entityId: req.user.id });
  res.json({ secret, otpauthUri: otpauthUri({ secret, account: req.user.username }) });
}));

/** Paso 2: confirma con un código de la aplicación; entrega los códigos de recuperación una sola vez. */
router.post('/mfa/enable', requireAuthAllowingSetup, asyncHandler(async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim().regex(/^\d{6}$/, 'El código tiene 6 dígitos') }), req.body);
  const { rows: [u] } = await query('SELECT mfa_pending_enc, mfa_enabled_at FROM users WHERE id = $1', [req.user.id]);
  if (u.mfa_enabled_at) throw badRequest('La verificación en dos pasos ya está activa.');
  if (!u.mfa_pending_enc) throw badRequest('Primero genere la clave.');
  const secret = open(u.mfa_pending_enc);
  const step = verifyCode(secret, code);
  if (step == null) throw badRequest('Código incorrecto. Revise la hora del teléfono y escriba el código actual.');

  const recoveryCodes = Array.from({ length: 8 }, () => {
    const raw = crypto.randomBytes(6).toString('hex').slice(0, 8);
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
  const hashes = await Promise.all(recoveryCodes.map((c) => bcrypt.hash(c, 10)));
  await query(
    `UPDATE users SET mfa_secret_enc = mfa_pending_enc, mfa_pending_enc = NULL, mfa_enabled_at = now(),
            mfa_last_step = $2, mfa_recovery_hashes = $3, session_version = session_version + 1 WHERE id = $1`,
    [req.user.id, step, hashes],
  );
  await audit(req, { action: 'MFA_ACTIVAR', module: 'auth', entity: 'user', entityId: req.user.id });
  // Las demás sesiones se cerraron; esta se renueva ya con el segundo factor comprobado.
  const user = await loadUser(req.user.id);
  issueSession(res, user, ['pwd', 'otp']);
  res.json({ recoveryCodes, user });
}));

/** Desactivar: exige contraseña y código, y no se permite si la política lo hace obligatorio para el rol. */
router.post('/mfa/disable', requireAuthAllowingSetup, asyncHandler(async (req, res) => {
  const { password, code } = parse(z.object({ password: z.string().min(1).max(200), code: z.string().trim().regex(/^\d{6}$/) }), req.body);
  if (req.user.mfaRequired) throw badRequest('La verificación en dos pasos es obligatoria para su rol.');
  const { rows: [u] } = await query('SELECT password_hash, mfa_secret_enc FROM users WHERE id = $1', [req.user.id]);
  if (!u.mfa_secret_enc) throw badRequest('La verificación en dos pasos no está activa.');
  const ok = (await bcrypt.compare(password, u.password_hash)) && verifyCode(open(u.mfa_secret_enc), code) != null;
  if (!ok) {
    await audit(req, { action: 'MFA_DESACTIVAR', module: 'auth', entity: 'user', entityId: req.user.id, result: 'FALLO' });
    throw badRequest('Contraseña o código incorrectos.');
  }
  await query(
    `UPDATE users SET mfa_secret_enc = NULL, mfa_pending_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
            mfa_recovery_hashes = '{}', session_version = session_version + 1 WHERE id = $1`,
    [req.user.id],
  );
  await audit(req, { action: 'MFA_DESACTIVAR', module: 'auth', entity: 'user', entityId: req.user.id });
  clearSession(res);
  res.status(204).end();
}));

export default router;
