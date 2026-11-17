import { config } from './config.js';
import { createApp } from './app.js';
import { pool } from './db/pool.js';
import { log } from './lib/logger.js';
import { readinessWarnings } from './readiness.js';

const app = createApp();
const server = app.listen(config.port, () => {
  log.info('api_iniciada', { port: config.port, env: config.env, demo: config.demoMode });
  for (const warning of readinessWarnings()) log.warn('configuracion', { aviso: warning });
});

// Cierre ordenado: deja de aceptar conexiones, termina las que están en curso y cierra la base de datos.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    log.info('api_deteniendo', { signal });
    server.close(() => pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
process.on('unhandledRejection', (err) => log.error('promesa_rechazada', { error: err }));
