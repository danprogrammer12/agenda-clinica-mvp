// Versión del esquema que el CÓDIGO espera (la última migración incluida en esta imagen) frente a la que tiene la BASE DE DATOS.
// Sin efectos secundarios: lo importa la API (no puede importar migrate.js, que cambia la conexión a la del dueño).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Nombre de la última migración que trae el código (por ejemplo «016_rbac_perfiles_y_alcance.sql»). */
export function expectedSchemaVersion() {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().at(-1) ?? null;
}

/** Nombre de la última migración aplicada en la base de datos. */
export async function appliedSchemaVersion(pool) {
  const { rows } = await pool.query('SELECT max(name) AS v FROM schema_migrations');
  return rows[0]?.v ?? null;
}
