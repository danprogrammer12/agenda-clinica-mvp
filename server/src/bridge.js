// Puente con SaludSystem12 SOLO (sin enviar comunicaciones). Corre en un equipo de la clínica con acceso al SQL Server.
// Uso: npm run bridge            (queda en ejecución)
//      npm run bridge -- --solo-lectura  (copia los turnos ocupados al calendario; nunca envía citas)
//      npm run bridge -- --check (comprueba la conexión de lectura y los datos que faltan; no escribe nada)
import './config.js';
import { pool, query } from './db/pool.js';
import { log } from './lib/logger.js';
import { saludSystemClient, saludSystemConfigured } from './modules/saludsystem/client.js';
import { getSyncSettings, startSaludSystemSync } from './modules/saludsystem/sync.service.js';
import { bridgeChecks } from './modules/saludsystem/checks.js';

async function close(code) {
  await saludSystemClient.close();
  await pool.end();
  process.exit(code);
}

if (process.argv.includes('--check')) {
  const checks = await bridgeChecks({ query, client: saludSystemClient, configured: saludSystemConfigured(), settings: await getSyncSettings() });
  for (const c of checks) console.log(`${c.ok ? '✔' : '✖'} ${c.texto}`);
  await close(checks.every((c) => c.ok) ? 0 : 1);
} else if (!saludSystemConfigured()) {
  console.error('Faltan las variables SALUDSYSTEM_SQL_SERVER, SALUDSYSTEM_SQL_USER y SALUDSYSTEM_SQL_PASSWORD.');
  await close(1);
} else {
  const readOnly = process.argv.includes('--solo-lectura');
  const stop = startSaludSystemSync({ client: saludSystemClient, readOnly });
  log.info('puente_iniciado', { soloLectura: readOnly });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { await stop(); await close(0); });
}
