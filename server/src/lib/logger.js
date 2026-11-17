import crypto from 'node:crypto';

/**
 * Registros estructurados (una línea JSON por evento) para la plataforma de hosting o un colector.
 *
 * Reglas:
 * - Nunca se registran datos personales de pacientes, contraseñas, códigos, tokens ni cuerpos de peticiones.
 * - Las rutas se registran sin parámetros de consulta.
 * - Cada petición lleva un identificador (`requestId`) que también se devuelve al cliente en la cabecera
 *   `X-Request-Id` y en los errores 500, para cruzar un reporte con el registro.
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const threshold = LEVELS[process.env.LOG_LEVEL] ?? (process.env.NODE_ENV === 'test' ? LEVELS.warn : LEVELS.info);

// Claves que jamás deben aparecer en un registro aunque alguien las pase por error.
const SENSITIVE = /pass|token|secret|code|otp|authorization|cookie|document|phone|email|nombre|name/i;

function clean(value, depth = 0) {
  if (value == null || depth > 3) return value;
  if (value instanceof Error) return { message: value.message, code: value.code, stack: value.stack?.split('\n').slice(0, 6).join('\n') };
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => clean(v, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SENSITIVE.test(k) && k !== 'requestId' ? '[omitido]' : clean(v, depth + 1)]));
  }
  return value;
}

function write(level, msg, fields) {
  if (LEVELS[level] < threshold) return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...clean(fields ?? {}) });
  (LEVELS[level] >= LEVELS.warn ? process.stderr : process.stdout).write(`${line}\n`);
}

export const log = {
  debug: (msg, fields) => write('debug', msg, fields),
  info: (msg, fields) => write('info', msg, fields),
  warn: (msg, fields) => write('warn', msg, fields),
  error: (msg, fields) => write('error', msg, fields),
};

/** Asigna un identificador a cada petición y registra su resultado y duración. */
export function requestLogger(req, res, next) {
  const incoming = req.get('x-request-id');
  req.id = incoming && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.set('X-Request-Id', req.id);
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    if (!req.originalUrl.startsWith('/api')) return; // los archivos estáticos no se registran
    write(res.statusCode >= 500 ? 'error' : 'info', 'http', {
      requestId: req.id,
      method: req.method,
      path: req.originalUrl.split('?')[0].replace(/\/cita\/[^/]+/, '/cita/:token'),
      status: res.statusCode,
      ms: Number((process.hrtime.bigint() - start) / 1_000_000n),
      user: req.user?.id ?? null,
    });
  });
  next();
}
