// Fase 1: la API corre con un rol de mínimo privilegio; RLS protege aunque se filtren permisos a los roles
// públicos de Supabase; diagnóstico de TRUST_PROXY; la configuración de producción se valida.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, expect, login, ownerPool, pool, start, stop } from './helpers.js';

const usingAppRole = process.env.TEST_OWNER_DATABASE_URL && process.env.TEST_OWNER_DATABASE_URL !== process.env.DATABASE_URL;
let admin;

before(async () => {
  await start();
  admin = await login('admin');
});
after(stop);

const denied = (promise) => assert.rejects(promise, (err) => ['42501', '42P01'].includes(err.code));

test('el rol de la API no puede cambiar el esquema, la matriz de permisos ni borrar pacientes', { skip: !usingAppRole && 'sin rol de aplicación' }, async () => {
  const { rows: [who] } = await pool.query('SELECT current_user AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS su');
  assert.deepEqual(who, { u: 'salutis_app', su: false });
  await denied(pool.query('CREATE TABLE intruso (id int)'));
  await denied(pool.query('ALTER TABLE patients ADD COLUMN x int'));
  await denied(pool.query('DROP TABLE rate_limits'));
  await denied(pool.query("INSERT INTO permissions (code, description) VALUES ('todo:poder', 'x')"));
  // Los perfiles del sistema los defiende además un trigger de la base: ni el rol de la API puede alterar su matriz.
  await assert.rejects(pool.query('UPDATE role_permissions SET role_id = role_id'), /no se modifican desde la API/);
  await denied(pool.query('DELETE FROM patients WHERE id = -1'));
  await denied(pool.query('TRUNCATE audit_logs'));
  await denied(pool.query("ALTER ROLE salutis_app BYPASSRLS"));
  // Lo que sí necesita: leer y escribir datos de operación.
  await pool.query('SELECT count(*) FROM appointments');
  const { rows: [t] } = await pool.query('SHOW statement_timeout');
  assert.equal(t.statement_timeout, '15s', 'tiempo máximo por consulta');
});

test('RLS: aunque un rol público de Supabase recibiera permisos por error, no ve ninguna fila', async () => {
  const owner = ownerPool();
  await owner.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF; END $$`);
  const c = await owner.connect();
  try {
    await c.query('GRANT USAGE ON SCHEMA public TO anon');
    await c.query('GRANT SELECT ON patients, appointments, users TO anon'); // simulación de un permiso filtrado
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE anon');
    for (const table of ['patients', 'appointments', 'users']) {
      const { rows: [r] } = await c.query(`SELECT count(*)::int AS n FROM ${table}`);
      assert.equal(r.n, 0, `${table}: RLS no deja ver filas a anon`);
    }
    await c.query('ROLLBACK');
  } finally {
    await c.query('REVOKE ALL ON patients, appointments, users FROM anon').catch(() => {});
    c.release();
  }
  const { rows } = await owner.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity ORDER BY tablename`,
  );
  assert.deepEqual(rows, [], 'todas las tablas tienen RLS activo');
});

test('diagnóstico de TRUST_PROXY: sin configurarlo, X-Forwarded-For no puede falsificar la IP', async () => {
  const diag = expect(await api('/admin/diagnostics/request', { cookie: admin, headers: { 'X-Forwarded-For': '203.0.113.9' } }), 200);
  assert.equal(diag.forwardedForHops, 1);
  assert.notEqual(diag.ip, '203.0.113.9', 'la IP enviada por el cliente no se acepta sin un proxy de confianza');
  assert.equal((await api('/admin/diagnostics/request', { cookie: await login('recepcion') })).status, 403);
});

test('check:prod falla con la configuración de pruebas y enumera los requisitos', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const r = spawnSync(process.execPath, ['src/readiness.js'], { cwd: root, env: { ...process.env }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /✖ NODE_ENV=production/);
  assert.match(r.stdout, /✖ TRUST_PROXY/);
  assert.match(r.stdout, /requisito\(s\) bloqueante\(s\) pendiente\(s\)/);
});
