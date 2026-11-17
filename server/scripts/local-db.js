// PostgreSQL local para desarrollo, sin instalar nada en el equipo ni depender de una base remota.
// Requiere el paquete opcional `embedded-postgres`:  npm install --save-dev embedded-postgres
// Uso:  npm run db:local        (deja la base corriendo en esta terminal; Ctrl+C la detiene)
// Los datos quedan en server/.local-pg (carpeta ignorada por git). Solo para datos ficticios.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), '.local-pg');
const port = Number(process.env.LOCAL_DB_PORT || 54329);

let EmbeddedPostgres;
try {
  ({ default: EmbeddedPostgres } = await import('embedded-postgres'));
} catch {
  console.error('Falta el paquete opcional. Ejecute en server/:  npm install --save-dev embedded-postgres');
  process.exit(1);
}

const isNew = !fs.existsSync(path.join(dir, 'PG_VERSION'));
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
if (isNew) await pg.initialise();
await pg.start();
if (isNew) await pg.createDatabase('salutis');

console.log(`PostgreSQL local escuchando en 127.0.0.1:${port}. En server/.env use:\n`);
console.log(`  DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:${port}/salutis`);
console.log('  DB_SSL=disable\n');
console.log(isNew ? 'Base nueva: en otra terminal ejecute  npm run db:reset' : 'Base existente lista.');
console.log('Ctrl+C para detener.');

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30); // mantener el proceso vivo
