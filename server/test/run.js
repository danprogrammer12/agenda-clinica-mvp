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
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { embeddedDatabase } from './support/temp-db.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const node = process.execPath;

function run(args, env = {}) {
  return spawnSync(node, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } }).status ?? 1;
}


console.log('\n── Pruebas unitarias ─────────────────────────────────────────');
let failed = run(['--test', 'test/unit/*.test.js']) !== 0;

console.log('\n── Pruebas de integración ────────────────────────────────────');
let database;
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
    // CAPTCHA exigido como en producción, con un validador en memoria (fichas de un solo uso).
    CAPTCHA_MODE: 'required',
    CAPTCHA_TEST_PROVIDER: 'true',
  };
  // Como en producción, la API de las pruebas se conecta con el rol de mínimo privilegio (salutis_app) y no
  // como dueño. Con una TEST_DATABASE_URL externa solo se hace si TEST_APP_ROLE=true (crear roles exige permisos).
  const useAppRole = !process.env.TEST_DATABASE_URL || process.env.TEST_APP_ROLE === 'true';
  const appPassword = 'clave-de-pruebas-del-rol-app-0123456789';
  try {
    if (run(['src/db/migrate.js'], env) !== 0) {
      failed = true;
    } else if (run(['-e', "const pg=require('pg');const c=new pg.Client({connectionString:process.env.DATABASE_URL});c.connect().then(()=>c.query(\"DELETE FROM settings WHERE key='booking_window'\")).then(()=>c.end())"], env) !== 0) {
      failed = true; // las pruebas parten SIN fecha mínima (la migración 021 la siembra para producción)
    } else if (useAppRole && run(['src/db/app-role.js'], { ...env, APP_DB_PASSWORD: appPassword }) !== 0) {
      failed = true;
    } else {
      const appUrl = new URL(database.url);
      appUrl.username = 'salutis_app';
      appUrl.password = appPassword;
      const testEnv = useAppRole
        ? { ...env, DATABASE_URL: appUrl.toString(), TEST_OWNER_DATABASE_URL: database.url }
        : { ...env, TEST_OWNER_DATABASE_URL: database.url };
      console.log(useAppRole ? 'Conexión de la API: rol salutis_app (mínimo privilegio)' : 'Conexión de la API: la de TEST_DATABASE_URL');
      if (run(['--test', '--test-concurrency=1', process.env.INTEGRATION_GLOB || 'test/integration/*.test.js'], testEnv) !== 0) failed = true;
    }
  } finally {
    await database.stop();
  }
}

process.exit(failed ? 1 : 0);
