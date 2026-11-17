// Procesador de comunicaciones como proceso aparte. Uso: npm run worker
// Comparte configuración y base de datos con la API; puede haber varios sin duplicar envíos.
import './config.js';
import { pool } from './db/pool.js';
import { log } from './lib/logger.js';
import { startWorker } from './modules/communications/worker.js';

const stop = startWorker();
log.info('worker_iniciado', {});
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    log.info('worker_deteniendo', { signal });
    await stop();
    await pool.end();
    process.exit(0);
  });
}
