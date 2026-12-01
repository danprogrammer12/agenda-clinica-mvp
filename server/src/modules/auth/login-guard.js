import { ipKeyGenerator } from 'express-rate-limit';
import { config } from '../../config.js';
import { query } from '../../db/pool.js';
import { windowCounter } from '../../lib/rate-limit.js';

/**
 * Defensa contra la adivinación de contraseñas, en dos niveles (misma ventana de LOGIN_LOCK_MINUTES):
 *  - usuario + IP: tras LOGIN_MAX_FAILURES fallos, esa IP deja de poder probar con ese usuario;
 *  - cuenta: tras LOGIN_ACCOUNT_MAX_FAILURES fallos desde cualquier IP, se bloquea la cuenta (users.locked_until).
 * Los contadores viven en rate_limits, compartidos entre instancias.
 */
const PAIR_PREFIX = 'auth-usuario-ip';
const windowMs = config.loginLockMinutes * 60 * 1000;
const pair = windowCounter(PAIR_PREFIX, windowMs);
const account = windowCounter('auth-cuenta', windowMs);

// El nombre escrito se codifica: así no puede imitar el separador y aparecer como el bloqueo de otra cuenta.
const pairKey = (req, username) => `${encodeURIComponent(username)}|${ipKeyGenerator(req.ip ?? '')}`;

/** Cuenta el intento ANTES de comprobar la clave (así varias peticiones simultáneas no se cuelan). true = esta IP está bloqueada. */
export const startAttempt = async (req, username) => (await pair.hit(pairKey(req, username))) > config.loginMaxFailures;

/** El intento resultó correcto pero aún falta el segundo factor: no cuenta como fallo ni borra los anteriores. */
export const forgiveAttempt = (req, username) => pair.undo(pairKey(req, username));

/** Ingreso completo: se olvidan los fallos de este usuario desde esta IP. */
export const clearAttempts = (req, username) => pair.reset(pairKey(req, username));

/** Fallo de una cuenta existente: suma al total de la cuenta y la bloquea al llegar al tope. */
export async function registerFailure(userId) {
  if ((await account.hit(userId)) < config.loginAccountMaxFailures) return;
  await query('UPDATE users SET locked_until = now() + make_interval(mins => $2) WHERE id = $1', [userId, config.loginLockMinutes]);
  await account.reset(userId);
}

/** Desbloqueo por un administrador: borra los contadores del usuario desde todas las IP. */
export async function unlockAccount(userId, username, db) {
  await db.query('DELETE FROM rate_limits WHERE starts_with(key, $1) OR key = $2', [`${PAIR_PREFIX}:${encodeURIComponent(username)}|`, `auth-cuenta:${userId}`]);
}

/** SQL: hasta cuándo está bloqueado un usuario (la cuenta o desde alguna IP). El máximo es un entero de la configuración. */
export const lockedUntilSql = (alias) => `GREATEST(
  CASE WHEN ${alias}.locked_until > now() THEN ${alias}.locked_until END,
  (SELECT max(rl.reset_at) FROM rate_limits rl
    WHERE starts_with(rl.key, '${PAIR_PREFIX}:' || ${alias}.username || '|') AND rl.hits >= ${Number(config.loginMaxFailures)} AND rl.reset_at > now()))`;
