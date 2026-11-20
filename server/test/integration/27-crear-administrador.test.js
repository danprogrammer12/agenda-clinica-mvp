// Creación del primer administrador institucional (src/db/admin-creation.js, usado por `npm run db:create-admin`).
// Se ejecuta SOLO contra la base temporal de pruebas, con la conexión del dueño. Nunca contra Supabase.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { api, expect, ownerPool, start, stop } from './helpers.js';
import { AUDIT_ACTION, AdminCreationError, createInstitutionAdmin } from '../../src/db/admin-creation.js';

const tag = Date.now().toString(36);
const CLAVE = 'Zq7#vLm2$Rt9wXe'; // contraseña ficticia exclusiva de estas pruebas
let owner;
let otherInstitution;

const names = (n) => ({ username: `adm.${n}.${tag}`, fullName: 'Administradora Institucional Prueba', institutionKey: 'principal', password: CLAVE });
const fails = (code) => (err) => { assert.ok(err instanceof AdminCreationError, `se esperaba AdminCreationError, llegó ${err?.message}`); assert.equal(err.code, code, err.message); return true; };
const userRow = async (username) => (await owner.query('SELECT * FROM users WHERE username = $1', [username])).rows[0];

before(async () => {
  await start();
  owner = ownerPool();
  otherInstitution = `otra-${tag}`;
  await owner.query("INSERT INTO institutions (key, name) VALUES ($1, 'Otra institución de prueba')", [otherInstitution]);
});
after(async () => {
  await owner.query('DROP TRIGGER IF EXISTS zz_fallar_auditoria ON audit_logs');
  await owner.query('DROP FUNCTION IF EXISTS zz_fallar_auditoria()');
  await stop();
});

test('1. Creación correcta: usuario en la institución indicada, perfil ADMINISTRADOR, alcance de la institución, auditoría y clave con bcrypt', async () => {
  const data = names('ok');
  const out = await createInstitutionAdmin(owner, { ...data, institutionKey: otherInstitution });
  assert.equal(out.institution, otherInstitution);

  const u = await userRow(data.username);
  assert.equal(u.id, out.id);
  assert.equal(u.active, true);
  assert.equal(u.session_version, 0, 'usuario nuevo: sin sesiones previas');
  assert.ok(u.password_hash.startsWith('$2'), 'hash bcrypt');
  assert.notEqual(u.password_hash, CLAVE);
  assert.ok(await bcrypt.compare(CLAVE, u.password_hash));
  const inst = (await owner.query('SELECT id FROM institutions WHERE key = $1', [otherInstitution])).rows[0];
  assert.equal(u.institution_id, inst.id, 'asociado a la institución indicada, no a la principal');
  const role = (await owner.query('SELECT code, is_system, institution_id FROM roles WHERE id = $1', [u.role_id])).rows[0];
  assert.deepEqual({ ...role }, { code: 'ADMINISTRADOR', is_system: true, institution_id: null });

  const scopes = (await owner.query('SELECT scope_type, site_id, professional_id FROM user_scopes WHERE user_id = $1', [u.id])).rows;
  assert.deepEqual(scopes, [{ scope_type: 'INSTITUCION', site_id: null, professional_id: null }]);
  assert.equal((await owner.query('SELECT 1 FROM user_roles WHERE user_id = $1', [u.id])).rowCount, 0, 'sin perfiles adicionales (no es coordinador)');

  const log = (await owner.query('SELECT * FROM audit_logs WHERE action = $1 AND entity_id = $2', [AUDIT_ACTION, data.username])).rows;
  assert.equal(log.length, 1);
  assert.equal(log[0].result, 'EXITO');
  assert.equal(log[0].detail.institucion, otherInstitution);
  assert.ok(!JSON.stringify(log[0]).includes(CLAVE), 'la contraseña no aparece en la auditoría');
});

test('2. Usuario ya existente: se rechaza y NO se modifica nada (clave, perfil, institución, estado, sesiones)', async () => {
  const data = names('dup');
  await createInstitutionAdmin(owner, data);
  const before = await userRow(data.username);
  const auditBefore = (await owner.query('SELECT count(*)::int AS n FROM audit_logs WHERE action = $1', [AUDIT_ACTION])).rows[0].n;

  await assert.rejects(createInstitutionAdmin(owner, { ...data, password: 'Otra#Clave8xYzKw', fullName: 'Otro Nombre Distinto' }), fails('USUARIO_EXISTENTE'));
  assert.deepEqual(await userRow(data.username), before, 'la fila quedó idéntica');
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM audit_logs WHERE action = $1', [AUDIT_ACTION])).rows[0].n, auditBefore, 'no hay auditoría de éxito');
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM user_scopes WHERE user_id = $1', [before.id])).rows[0].n, 1, 'sin alcances duplicados');
});

test('3. Intento de modificar o ascender a un usuario existente de otro perfil: rechazado, sigue igual (incluso en mayúsculas)', async () => {
  const username = `recep.${tag}`;
  const role = (await owner.query("SELECT id FROM roles WHERE code = 'ADMISIONISTA'")).rows[0];
  const hash = await bcrypt.hash('Recepcion#Clave77', 4);
  await owner.query('INSERT INTO users (username, full_name, password_hash, role_id) VALUES ($1,$2,$3,$4)', [username, 'Recepcionista Existente', hash, role.id]);
  await owner.query('UPDATE users SET active = FALSE WHERE username = $1', [username]);
  const before = await userRow(username);

  for (const variant of [username, username.toUpperCase(), `  ${username}  `]) {
    await assert.rejects(
      createInstitutionAdmin(owner, { username: variant, fullName: 'Quien Intenta Ascender', institutionKey: 'principal', password: CLAVE }),
      fails('USUARIO_EXISTENTE'),
    );
  }
  assert.deepEqual(await userRow(username), before, 'ni ascendido a ADMINISTRADOR, ni reactivado, ni con otra clave');
  assert.equal(before.role_id, role.id);
});

test('4. Institución inexistente, inactiva o no indicada: se rechaza y no se crea nada', async () => {
  const data = names('inst');
  await assert.rejects(createInstitutionAdmin(owner, { ...data, institutionKey: 'no-existe' }), fails('INSTITUCION_INEXISTENTE'));
  await assert.rejects(createInstitutionAdmin(owner, { ...data, institutionKey: '' }), fails('INSTITUCION_REQUERIDA'));
  await assert.rejects(createInstitutionAdmin(owner, { ...data, institutionKey: undefined }), fails('INSTITUCION_REQUERIDA'));
  const inactive = `inactiva-${tag}`;
  await owner.query("INSERT INTO institutions (key, name, active) VALUES ($1, 'Inactiva', FALSE)", [inactive]);
  await assert.rejects(createInstitutionAdmin(owner, { ...data, institutionKey: inactive }), fails('INSTITUCION_INEXISTENTE'));
  assert.equal(await userRow(data.username), undefined, 'no se creó el usuario');
});

test('5. Contraseña inválida: cada regla se rechaza, sin eco de la contraseña y sin crear nada', async () => {
  const data = names('clave');
  const weak = ['Corta#1a', 'sinmayusculas#2024x', 'SINMINUSCULAS#2024X', 'SinNumeros#Abcdefgh', 'SinSimbolo2024Abcd', 'Xaaaa#Bbbb1234', `${data.username}#A1b2c3`, 'Contraseña#Segura9', `${'Ab1#'.repeat(19)}`];
  for (const password of weak) {
    await assert.rejects(
      createInstitutionAdmin(owner, { ...data, password }),
      (err) => { fails('CLAVE_INVALIDA')(err); assert.ok(!err.message.includes(password), 'el mensaje no repite la contraseña'); return true; },
      `debía rechazar: ${password.length} caracteres`,
    );
  }
  await assert.rejects(createInstitutionAdmin(owner, { ...data, password: undefined }), fails('CLAVE_INVALIDA'));
  await assert.rejects(createInstitutionAdmin(owner, { ...data, password: 12345678901234 }), fails('CLAVE_INVALIDA'));
  assert.equal(await userRow(data.username), undefined);
});

test('6. Datos inválidos (usuario y nombre): se rechazan antes de tocar la base', async () => {
  await assert.rejects(createInstitutionAdmin(owner, { ...names('x'), username: 'a b' }), fails('USUARIO_INVALIDO'));
  await assert.rejects(createInstitutionAdmin(owner, { ...names('x'), username: 'ab' }), fails('USUARIO_INVALIDO'));
  await assert.rejects(createInstitutionAdmin(owner, { ...names('x'), fullName: 'x' }), fails('NOMBRE_INVALIDO'));
});

test('7. Fallo durante la transacción (la auditoría falla): no queda usuario, ni alcance, ni auditoría, y la conexión se libera', async () => {
  const data = names('fallo');
  await owner.query(`CREATE OR REPLACE FUNCTION zz_fallar_auditoria() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.action = '${AUDIT_ACTION}' THEN RAISE EXCEPTION 'fallo simulado de auditoría'; END IF; RETURN NEW; END $$`);
  await owner.query('CREATE TRIGGER zz_fallar_auditoria BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION zz_fallar_auditoria()');
  try {
    await assert.rejects(createInstitutionAdmin(owner, data), (err) => { assert.ok(!(err instanceof AdminCreationError)); assert.match(err.message, /fallo simulado/); return true; });
  } finally {
    await owner.query('DROP TRIGGER zz_fallar_auditoria ON audit_logs');
  }
  assert.equal(await userRow(data.username), undefined, 'se deshizo el INSERT del usuario');
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM user_scopes WHERE user_id NOT IN (SELECT id FROM users)')).rows[0].n, 0);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM audit_logs WHERE action = $1 AND entity_id = $2', [AUDIT_ACTION, data.username])).rows[0].n, 0);
  // Sin el fallo, el mismo intento funciona: nada quedó a medias ni se bloqueó el nombre.
  const ok = await createInstitutionAdmin(owner, data);
  assert.ok(ok.id);
});

test('8. Carrera: dos creaciones simultáneas del mismo usuario → una sola gana y la otra recibe USUARIO_EXISTENTE', async () => {
  const data = names('carrera');
  const results = await Promise.allSettled([createInstitutionAdmin(owner, data), createInstitutionAdmin(owner, data), createInstitutionAdmin(owner, data)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  for (const r of results.filter((x) => x.status === 'rejected')) fails('USUARIO_EXISTENTE')(r.reason);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM users WHERE username = $1', [data.username])).rows[0].n, 1);
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM audit_logs WHERE action = $1 AND entity_id = $2', [AUDIT_ACTION, data.username])).rows[0].n, 1, 'una sola auditoría');
});

test('9. Permisos: recibe exactamente los del Administrador institucional; ni pacientes/solicitudes ni acceso global (admin:*) ni los de otro perfil', async () => {
  const data = names('permisos');
  const { id } = await createInstitutionAdmin(owner, data);
  const effective = (await owner.query(
    `SELECT DISTINCT p.code FROM users u
       JOIN role_permissions rp ON rp.role_id IN (SELECT u.role_id UNION SELECT role_id FROM user_roles WHERE user_id = u.id)
       JOIN permissions p ON p.id = rp.permission_id
      WHERE u.id = $1 ORDER BY p.code`, [id])).rows.map((r) => r.code);
  const adminProfile = (await owner.query("SELECT p.code FROM permissions p JOIN role_permissions rp ON rp.permission_id = p.id JOIN roles r ON r.id = rp.role_id WHERE r.code = 'ADMINISTRADOR' ORDER BY p.code")).rows.map((r) => r.code);
  assert.deepEqual(effective, adminProfile, 'solo la matriz del perfil ADMINISTRADOR');
  assert.ok(effective.includes('users:manage') && effective.includes('roles:manage'));
  for (const forbidden of ['patients:read', 'appointments:read', 'conversations:read', 'communications:send', 'appointments:manage']) {
    assert.ok(!effective.includes(forbidden), `no debe tener ${forbidden}`);
  }
  assert.ok(!effective.some((c) => c.startsWith('admin:') || c === '*'), 'sin comodines ni admin:*');
  assert.equal((await owner.query('SELECT count(*)::int AS n FROM permissions WHERE code LIKE $1', ['admin:%'])).rows[0].n, 0, 'ese permiso ni existe en el catálogo');
});

test('10. De punta a punta: inicia sesión, administra usuarios de SU institución, no ve pacientes y no ve usuarios de otra institución', async () => {
  const data = names('e2e');
  await createInstitutionAdmin(owner, { ...data, institutionKey: otherInstitution });
  const res = await api('/auth/login', { method: 'POST', body: { username: data.username, password: CLAVE } });
  expect(res, 200);
  const cookie = res.headers.get('set-cookie').split(';')[0];

  const users = expect(await api('/admin/users', { cookie }), 200);
  const list = (Array.isArray(users) ? users : users.users ?? users.items ?? []).map((u) => u.username);
  assert.ok(list.includes(data.username), 've su propio usuario');
  assert.ok(!list.some((u) => u.startsWith('qa_')), 'no ve los usuarios de la institución principal');
  for (const path of ['/staff/appointments', '/staff/dashboard', '/staff/conversations']) {
    assert.equal((await api(path, { cookie })).status, 403, path);
  }
});

test('11. La clave no queda en ninguna tabla ni en la salida de errores', async () => {
  const data = names('limpio');
  await createInstitutionAdmin(owner, data);
  const leak = await owner.query("SELECT 1 FROM audit_logs WHERE detail::text LIKE $1 OR username LIKE $1 OR entity_id LIKE $1", [`%${CLAVE}%`]);
  assert.equal(leak.rowCount, 0);
  await assert.rejects(createInstitutionAdmin(owner, data), (err) => { assert.ok(!String(err.stack).includes(CLAVE)); return true; });
});
