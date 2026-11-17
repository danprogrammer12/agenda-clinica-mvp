// Diagnóstico de solo lectura: migraciones aplicadas y cantidad de registros por tabla.
// Uso: npm run db:status
import { pool } from './pool.js';

async function main() {
  const { rows: tables } = await pool.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  if (!tables.length) {
    console.log('La base de datos no tiene tablas. Ejecute: npm run db:migrate');
    return;
  }
  const names = tables.map((t) => t.table_name);
  if (names.includes('schema_migrations')) {
    const { rows } = await pool.query('SELECT name, applied_at FROM schema_migrations ORDER BY name');
    console.log('Migraciones aplicadas:');
    for (const r of rows) console.log(`  ${r.name}  (${new Date(r.applied_at).toISOString().slice(0, 10)})`);
  }
  console.log('Registros por tabla:');
  for (const name of names) {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM "${name}"`);
    console.log(`  ${name.padEnd(30)} ${rows[0].n}`);
  }
}

main()
  .catch((err) => {
    console.error('No se pudo consultar la base de datos:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
