// Ejecuta en orden los archivos de migrations/ que aún no se han aplicado.
// Uso: npm run db:migrate            (aplica pendientes)
//      npm run db:migrate -- --reset (BORRA todas las tablas y vuelve a crearlas; nunca en producción)
//
// Cada migración aplicada queda con su suma SHA-256. Si un archivo ya aplicado se modifica, el
// proceso se detiene: una migración publicada no se edita, se corrige con una migración nueva.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import './use-admin.js';
import { pool } from './pool.js';
import { applyAppRoleGrants } from './app-role.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Suma del contenido con saltos de línea normalizados (git en Windows convierte LF ↔ CRLF). */
export const checksum = (sql) => crypto.createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');

export function migrationFiles() {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .map((name) => ({ name, sql: fs.readFileSync(path.join(dir, name), 'utf8') }));
}

async function dropEverything(log) {
  log('Eliminando tablas...');
  const { rows: tables } = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  if (tables.length) await pool.query(`DROP TABLE IF EXISTS ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
  const { rows: seqs } = await pool.query("SELECT sequencename FROM pg_sequences WHERE schemaname = 'public'");
  if (seqs.length) await pool.query(`DROP SEQUENCE IF EXISTS ${seqs.map((s) => `"${s.sequencename}"`).join(', ')} CASCADE`);
  await pool.query('DROP FUNCTION IF EXISTS salutis_registro_historico() CASCADE');
}

export async function runMigrations({ reset = false, log = console.log } = {}) {
  if (reset) {
    if (process.env.NODE_ENV === 'production') throw new Error('--reset no está permitido en producción');
    await dropEverything(log);
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query('ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum CHAR(64)');
  await pool.query('ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY');

  const applied = new Map((await pool.query('SELECT name, checksum FROM schema_migrations')).rows.map((r) => [r.name, r.checksum]));

  for (const { name, sql } of migrationFiles()) {
    const sum = checksum(sql);
    if (applied.has(name)) {
      const recorded = applied.get(name);
      if (!recorded) {
        // Aplicada antes de que existieran las sumas: se registra la actual.
        await pool.query('UPDATE schema_migrations SET checksum = $2 WHERE name = $1', [name, sum]);
      } else if (recorded !== sum) {
        throw new Error(`La migración ${name} ya aplicada fue modificada (suma distinta). No edite migraciones aplicadas: cree una nueva.`);
      }
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations(name, checksum) VALUES ($1, $2)', [name, sum]);
      await client.query('COMMIT');
      log(`✔ ${name}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Falló la migración ${name}: ${err.message}`, { cause: err });
    } finally {
      client.release();
    }
  }
  // Tablas nuevas: el rol de la aplicación (si existe) recibe sus permisos y políticas RLS.
  if (await applyAppRoleGrants(pool)) log('✔ Permisos y políticas del rol salutis_app actualizados.');
  log('Migraciones al día.');
}

// Solo cuando se ejecuta como script (no al importarlo desde las pruebas).
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  runMigrations({ reset: process.argv.includes('--reset') })
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
