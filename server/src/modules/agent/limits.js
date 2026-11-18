import crypto from 'node:crypto';
import { config } from '../../config.js';
import { query } from '../../db/pool.js';

/**
 * Límites del agente.
 *  - Frecuencia por teléfono: contadores en la tabla `rate_limits` (la misma de la API, fase 0): se comparten entre instancias y
 *    sobreviven a un reinicio. Se consultan por una conexión aparte, fuera de cualquier transacción de la conversación.
 *  - Concurrencia hacia OpenAI: un semáforo por proceso con espera acotada; si la espera se agota, el mensaje sigue por la ruta de
 *    «asistente no disponible» (menú y asesor) en lugar de apilar llamadas lentas.
 */
/** El teléfono no se guarda en claro en `rate_limits`: la clave usa un resumen (minimización de datos). */
const who = (contact) => crypto.createHash('sha256').update(String(contact)).digest('hex').slice(0, 32);

async function hit(key, windowSeconds) {
  const { rows: [r] } = await query(
    `INSERT INTO rate_limits (key, hits, reset_at) VALUES ($1, 1, now() + make_interval(secs => $2))
     ON CONFLICT (key) DO UPDATE SET
       hits     = CASE WHEN rate_limits.reset_at <= now() THEN 1 ELSE rate_limits.hits + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at <= now() THEN now() + make_interval(secs => $2) ELSE rate_limits.reset_at END
     RETURNING hits`,
    [`agent:${key}`, windowSeconds],
  );
  return r.hits;
}

/**
 * ¿Este mensaje puede llegar al agente? Cuenta cada mensaje del teléfono (por minuto y por hora). `notify` es verdadero solo en el
 * primer mensaje que supera el límite de la ventana: se avisa una vez y después se calla (para no convertir el aviso en un canal de abuso).
 */
export async function messageAllowance(contact) {
  const { maxMessagesPerMinute: perMin, maxMessagesPerHour: perHour } = config.agent;
  const minute = await hit(`min:${who(contact)}`, 60);
  if (minute > perMin) return { allowed: false, notify: minute === perMin + 1 };
  const hour = await hit(`hour:${who(contact)}`, 3600);
  if (hour > perHour) return { allowed: false, notify: hour === perHour + 1 };
  return { allowed: true, notify: false };
}

let active = 0;
const waiting = [];

function acquire() {
  if (active < config.agent.maxConcurrency) { active++; return Promise.resolve(); }
  return new Promise((resolve, reject) => {
    const entry = { resolve };
    entry.timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(entry), 1);
      reject(new Error('el agente está saturado (espera agotada)'));
    }, config.agent.queueWaitMs);
    waiting.push(entry);
  });
}

function release() {
  const next = waiting.shift();
  if (next) { clearTimeout(next.timer); next.resolve(); } else active--;
}

/** Ejecuta `fn` con un cupo de concurrencia hacia el proveedor. */
export async function withModelSlot(fn) {
  await acquire();
  try { return await fn(); } finally { release(); }
}

/** Solo para pruebas. */
export const modelSlots = () => ({ active, waiting: waiting.length });
