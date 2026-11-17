import { config } from './config.js';
import { createApp } from './app.js';
import { pool } from './db/pool.js';
import { log } from './lib/logger.js';
import { readinessWarnings } from './readiness.js';
import { startWorker } from './modules/communications/worker.js';

const app = createApp();
const server = app.listen(config.port, () => {
  log.info('api_iniciada', { port: config.port, env: config.env, demo: config.demoMode });
  for (const warning of readinessWarnings()) log.warn('configuracion', { aviso: warning });
});

// Procesador de comunicaciones dentro de la API (opcional; en producción se recomienda un proceso aparte: npm run worker).
const stopWorker = config.comms.workerInProcess ? startWorker() : null;

// Cierre ordenado: deja de aceptar conexiones, termina las que están en curso y cierra la base de datos.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    log.info('api_deteniendo', { signal });
    server.close(async () => {
      await stopWorker?.();
      pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
process.on('unhandledRejection', (err) => log.error('promesa_rechazada', { error: err }));
