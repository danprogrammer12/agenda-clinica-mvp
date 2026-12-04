// Procesador de comunicaciones como proceso aparte. Uso: npm run worker
// Comparte configuración y base de datos con la API; puede haber varios sin duplicar envíos.
import './config.js';
import { pool } from './db/pool.js';
import { log } from './lib/logger.js';
import { startWorker } from './modules/communications/worker.js';
import { saludSystemClient, saludSystemConfigured } from './modules/saludsystem/client.js';
import { startSaludSystemSync } from './modules/saludsystem/sync.service.js';

const stopComms = startWorker();
// Puente con SaludSystem12: solo si hay conexión configurada (SALUDSYSTEM_SQL_*) y el ajuste saludsystem_sync.enabled está activo.
const stopBridge = saludSystemConfigured() ? startSaludSystemSync({ client: saludSystemClient }) : null;
log.info('worker_iniciado', { saludsystem: Boolean(stopBridge) });
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    log.info('worker_deteniendo', { signal });
    await stopComms();
    await stopBridge?.();
    await saludSystemClient.close();
    await pool.end();
    process.exit(0);
  });
}
