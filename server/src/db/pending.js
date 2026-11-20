// Migraciones pendientes de la base de datos configurada (DATABASE_ADMIN_URL), SOLO LECTURA.
// Uso: npm run db:pending            → texto
//      npm run db:pending -- --json  → JSON para la publicación (scripts/release.mjs)
// Marca como «no aditivas» las migraciones pendientes que borran o renombran algo: con ellas el código ANTERIOR (que sigue
// atendiendo a los usuarios mientras se verifica la versión nueva) podría fallar, así que exigen una decisión explícita.
import './use-admin.js';
import { pool } from './pool.js';
import { migrationFiles } from './migrate.js';

const BREAKING = [
  [/\bDROP\s+(TABLE|COLUMN|CONSTRAINT|TYPE|SCHEMA|TRIGGER)\b/i, 'DROP'],
  [/\bRENAME\b/i, 'RENAME'],
  [/\bTRUNCATE\b/i, 'TRUNCATE'],
  [/\bALTER\s+COLUMN\s+\S+\s+(SET\s+NOT\s+NULL|TYPE)\b/i, 'ALTER COLUMN (NOT NULL/TYPE)'],
];

async function main() {
  const json = process.argv.includes('--json');
  let applied = [];
  try {
    applied = (await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name);
  } catch { /* base sin migraciones: todas están pendientes */ }
  const pending = migrationFiles().filter((m) => !applied.includes(m.name)).map((m) => ({
    name: m.name,
    nonAdditive: BREAKING.filter(([re]) => re.test(m.sql.replace(/--.*$/gm, ''))).map(([, label]) => label),
  }));
  if (json) console.log(JSON.stringify({ applied: applied.length, pending }));
  else if (!pending.length) console.log(`Al día: ${applied.length} migraciones aplicadas.`);
  else for (const p of pending) console.log(`Pendiente: ${p.name}${p.nonAdditive.length ? `  ⚠ no aditiva (${p.nonAdditive.join(', ')})` : ''}`);
}

main()
  .catch((err) => { console.error(err.message); process.exitCode = 1; })
  .finally(() => pool.end());
