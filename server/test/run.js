// Ejecutor de pruebas. Uso: npm test
//
//  1. Pruebas unitarias: siempre (no necesitan base de datos).
//  2. Pruebas de integración: necesitan un PostgreSQL DESECHABLE. Se usa, en este orden:
//       a) TEST_DATABASE_URL          → una base de datos exclusiva para pruebas (se le aplican las migraciones).
//       b) paquete `embedded-postgres` → si está instalado, se levanta un PostgreSQL temporal y se borra al terminar.
//     Si no hay ninguna de las dos, las de integración se OMITEN y el ejecutor lo informa con claridad
//     (y termina con error si se pide REQUIRE_INTEGRATION=true, como debe hacerse en integración continua).
//
// Nunca se usa DATABASE_URL: las pruebas no deben escribir en la base de datos de trabajo.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const node = process.execPath;

function run(args, env = {}) {
  return spawnSync(node, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } }).status ?? 1;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function embeddedDatabase() {
  let EmbeddedPostgres;
  try {
    ({ default: EmbeddedPostgres } = await import('embedded-postgres'));
  } catch {
    return null;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'salutis-pg-'));
  const port = await freePort();
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('salutis_test');
  return {
    url: `postgresql://postgres:postgres@127.0.0.1:${port}/salutis_test`,
    ssl: 'disable',
    stop: async () => {
      await pg.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

console.log('\n── Pruebas unitarias ─────────────────────────────────────────');
let failed = run(['--test', 'test/unit/*.test.js']) !== 0;

console.log('\n── Pruebas de integración ────────────────────────────────────');
let database = null;
if (process.env.TEST_DATABASE_URL) {
  database = { url: process.env.TEST_DATABASE_URL, ssl: process.env.TEST_DB_SSL || 'require', stop: async () => {} };
  console.log('Base de datos: TEST_DATABASE_URL');
} else {
  database = await embeddedDatabase();
  if (database) console.log('Base de datos: PostgreSQL temporal (embedded-postgres)');
}

if (!database) {
  console.log([
    '⚠ OMITIDAS: no hay una base de datos de pruebas disponible.',
    '  Opciones:  npm install --save-dev embedded-postgres   (PostgreSQL temporal, recomendado)',
    '             TEST_DATABASE_URL=postgresql://...          (base de datos exclusiva para pruebas)',
  ].join('\n'));
  if (process.env.REQUIRE_INTEGRATION === 'true') failed = true;
} else {
  const env = {
    DATABASE_URL: database.url,
    DB_SSL: database.ssl,
    NODE_ENV: 'test',
    JWT_SECRET: 'secreto-exclusivo-de-pruebas-0123456789abcdef',
    NOTIFICATION_PROVIDER: 'none',
    // Canal OTP en memoria (solo NODE_ENV=test): el código nunca sale del proceso de pruebas.
    OTP_TEST_PROVIDER: 'true',
    PORTAL_VERIFICATION: 'optional',
  };
  try {
    if (run(['src/db/migrate.js'], env) !== 0) {
      failed = true;
    } else if (run(['--test', '--test-concurrency=1', 'test/integration/*.test.js'], env) !== 0) {
      failed = true;
    }
  } finally {
    await database.stop();
  }
}

process.exit(failed ? 1 : 0);
