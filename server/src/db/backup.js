// Respaldo lógico (un JSON por tabla) de la base de datos configurada (DATABASE_ADMIN_URL). Solo lectura.
// Uso: npm run db:backup                 → ../.respaldos/<fecha>/produccion-<hora>/   (carpeta ignorada por Git)
//      npm run db:backup -- <carpeta>
// No imprime datos, solo el recuento por tabla. Contiene datos personales y hashes de contraseña: no se sube ni se comparte.
import fs from 'node:fs';
import path from 'node:path';
import './use-admin.js';
import { pool } from './pool.js';

async function main() {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const outDir = process.argv[2] ?? path.join('..', '.respaldos', stamp.slice(0, 10), `produccion-${stamp.slice(11)}`);
  fs.mkdirSync(outDir, { recursive: true });
  const { rows: tables } = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
  const summary = [];
  for (const { tablename } of tables) {
    const { rows } = await pool.query(`SELECT * FROM "${tablename}"`);
    fs.writeFileSync(path.join(outDir, `${tablename}.json`), JSON.stringify(rows));
    summary.push(`${tablename}: ${rows.length}`);
  }
  fs.writeFileSync(path.join(outDir, '_resumen.txt'), `${summary.join('\n')}\n`);
  console.log(`Respaldo de ${tables.length} tablas en ${path.resolve(outDir)}`);
}

main()
  .catch((err) => { console.error('No se pudo respaldar:', err.message); process.exitCode = 1; })
  .finally(() => pool.end());
