import rateLimit from 'express-rate-limit';
import { query } from '../db/pool.js';
import { log } from './logger.js';

/**
 * Almacén de express-rate-limit en PostgreSQL: los contadores se comparten entre todas las instancias
 * de la API y sobreviven a un reinicio (antes vivían en la memoria de cada proceso).
 * Una fila por limitador + IP; la ventana se reinicia de forma atómica en el mismo UPDATE.
 */
class PgStore {
  constructor(prefix) {
    this.prefix = prefix;
    this.localKeys = false;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  async increment(key) {
    const { rows: [r] } = await query(
      `INSERT INTO rate_limits (key, hits, reset_at) VALUES ($1, 1, now() + make_interval(secs => $2))
       ON CONFLICT (key) DO UPDATE SET
         hits     = CASE WHEN rate_limits.reset_at <= now() THEN 1 ELSE rate_limits.hits + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= now() THEN now() + make_interval(secs => $2) ELSE rate_limits.reset_at END
       RETURNING hits, reset_at`,
      [`${this.prefix}:${key}`, this.windowMs / 1000],
    );
    // Limpieza ocasional de ventanas vencidas (no bloquea la respuesta).
    if (Math.random() < 0.01) query('DELETE FROM rate_limits WHERE reset_at < now()').catch(() => {});
    return { totalHits: r.hits, resetTime: new Date(r.reset_at) };
  }

  async decrement(key) {
    await query('UPDATE rate_limits SET hits = greatest(hits - 1, 0) WHERE key = $1', [`${this.prefix}:${key}`]);
  }

  async resetKey(key) {
    await query('DELETE FROM rate_limits WHERE key = $1', [`${this.prefix}:${key}`]);
  }
}

/**
 * Contador con ventana propia, para reglas que no son «por IP» (p. ej., intentos de ingreso por usuario).
 * `hit` suma uno y devuelve el total de la ventana; `undo` resta uno; `reset` borra la clave.
 */
export function windowCounter(prefix, windowMs) {
  const store = new PgStore(prefix);
  store.init({ windowMs });
  return {
    hit: async (key) => (await store.increment(key)).totalHits,
    undo: (key) => store.decrement(key),
    reset: (key) => store.resetKey(key),
  };
}

/**
 * Crea un limitador con nombre propio (el nombre separa sus contadores de los demás).
 * En NODE_ENV=test el tope es muy alto para que las pruebas no choquen con él; las pruebas
 * del propio limitador lo crean con `force: true`.
 */
export function limiter(name, { limit, windowMs = 15 * 60 * 1000, message, skipSuccessfulRequests = false, force = false }) {
  return rateLimit({
    windowMs,
    limit: process.env.NODE_ENV === 'test' && !force ? 100_000 : limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests,
    store: new PgStore(name),
    message: { error: message ?? 'Demasiadas solicitudes desde este equipo. Intente de nuevo en unos minutos.' },
    handler: (req, res, _next, options) => {
      log.warn('limite_excedido', { requestId: req.id, limiter: name, path: req.originalUrl.split('?')[0] });
      res.status(options.statusCode).json(options.message);
    },
  });
}
