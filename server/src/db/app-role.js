// Rol de base de datos de la aplicación (mínimo privilegio).
//
// La API NO debe conectarse como dueño de las tablas: el dueño puede cambiar el esquema, saltarse RLS y
// borrar el historial. En producción hay dos credenciales:
//   - Dueño (DATABASE_ADMIN_URL): solo para migraciones y para este script.
//   - salutis_app (DATABASE_URL): la API. Lee y escribe datos, sin DDL; no puede editar ni borrar la
//     auditoría, el historial ni las autorizaciones; RLS activo con políticas que solo lo admiten a él.
//
// Uso (con la URL del dueño):  APP_DB_PASSWORD=... npm run db:app-role
// Es idempotente. Las migraciones vuelven a aplicar los permisos y políticas si el rol ya existe.
import { pathToFileURL } from 'node:url';

export const APP_ROLE = 'salutis_app';

// Registros históricos: solo inserción (además de los triggers de la migración 004).
const APPEND_ONLY = ['audit_logs', 'appointment_status_history', 'consent_records'];
// Nunca se borran desde la API (la depuración será un procedimiento aprobado y auditado).
const NO_DELETE = ['appointments', 'patients', 'users', 'phone_verifications', 'communications', 'communication_events', 'conversations', 'conversation_messages'];
// Catálogo de seguridad y control de migraciones: la API solo los lee. Los perfiles personalizados (roles, role_permissions,
// user_roles, user_scopes) sí se escriben desde la API, defendidos por triggers de la base (migración 016): no se tocan los perfiles
// del sistema ni se conceden permisos protegidos. El catálogo de permisos y sus implicaciones solo lo cambia una migración.
const READ_ONLY = ['schema_migrations', 'permissions', 'permission_implications', 'institutions', 'role_permissions_pre016'];
// Los perfiles del sistema y los permisos no se borran con DELETE masivo desde la API (la baja de un perfil personalizado es lógica).


export async function roleExists(db) {
  const { rows } = await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
  return rows.length > 0;
}

/** Permisos y políticas RLS del rol de la aplicación sobre todas las tablas actuales. */
export async function applyAppRoleGrants(db) {
  if (!(await roleExists(db))) return false;
  const { rows: tables } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
  const names = tables.map((t) => t.tablename);
  const list = (arr) => arr.filter((t) => names.includes(t)).map((t) => `"${t}"`).join(', ');

  await db.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
  await db.query(`REVOKE CREATE ON SCHEMA public FROM ${APP_ROLE}`);
  await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`);
  await db.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}`);
  if (list(APPEND_ONLY)) await db.query(`REVOKE UPDATE, DELETE, TRUNCATE ON ${list(APPEND_ONLY)} FROM ${APP_ROLE}`);
  if (list(NO_DELETE)) await db.query(`REVOKE DELETE, TRUNCATE ON ${list(NO_DELETE)} FROM ${APP_ROLE}`);
  if (list(READ_ONLY)) await db.query(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ${list(READ_ONLY)} FROM ${APP_ROLE}`);

  // RLS: cada tabla tiene RLS activo; esta política es la única puerta y solo admite al rol de la aplicación.
  // (anon y authenticated de Supabase no tienen permisos ni políticas: la Data API no expone nada.)
  for (const t of names) {
    await db.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY`);
    await db.query(`DROP POLICY IF EXISTS salutis_app_acceso ON "${t}"`);
    await db.query(`CREATE POLICY salutis_app_acceso ON "${t}" FOR ALL TO ${APP_ROLE} USING (true) WITH CHECK (true)`);
  }
  return true;
}

/** Crea el rol (si no existe) con la contraseña indicada y aplica permisos y políticas. */
export async function ensureAppRole(db, password) {
  if (!password || password.length < 24) throw new Error('APP_DB_PASSWORD debe tener al menos 24 caracteres aleatorios.');
  if (/['\\]/.test(password)) throw new Error('APP_DB_PASSWORD no debe contener comillas ni barras invertidas.');
  if (await roleExists(db)) {
    await db.query(`ALTER ROLE ${APP_ROLE} WITH LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
  } else {
    await db.query(`CREATE ROLE ${APP_ROLE} WITH LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`);
  }
  // Tiempo máximo por consulta: protege la base de una consulta descontrolada.
  await db.query(`ALTER ROLE ${APP_ROLE} SET statement_timeout = '15s'`);
  await applyAppRoleGrants(db);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await import('./use-admin.js');
  const { pool } = await import('./pool.js');
  try {
    await ensureAppRole(pool, process.env.APP_DB_PASSWORD);
    console.log(`✔ Rol ${APP_ROLE} listo. Use su cadena de conexión como DATABASE_URL de la API (no la del dueño).`);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
