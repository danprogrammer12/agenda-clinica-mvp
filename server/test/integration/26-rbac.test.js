// RBAC: perfiles, permisos, alcance (institución, sede, agenda), perfiles personalizados y protecciones de la cuenta.
// Cada área se prueba en sentido permitido Y denegado, siempre contra el servidor (nunca solo la interfaz).
// El usuario `qa_admin` del resto de pruebas tiene además el perfil Coordinador (como los administradores existentes tras la
// migración 016); aquí se usan administradores «puros» para demostrar que el Administrador solo no ve pacientes ni solicitudes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { api, appointmentId, day, expect, fixture, login, newPhone, ownerPool, PASSWORD, patient, pool, request, start, stop } from './helpers.js';

const tag = Date.now().toString(36);
let boss;            // qa_admin: administrador + coordinador (crea los usuarios de estas pruebas)
let A; let B;        // catálogos de dos sedes de la institución principal
let reqA; let reqB;  // solicitudes en la sede A y en la sede B
const c = {};        // cookies por usuario
const ids = {};      // ids de usuarios creados

async function makeUser(name, profiles, scopes, extra = {}) {
  const body = { username: `qa_${name}_${tag}`, fullName: `QA ${name}`, password: PASSWORD, profiles, ...(scopes ? { scopes } : {}), ...extra };
  const res = await api('/admin/users', { method: 'POST', cookie: boss, body });
  const { id } = expect(res, 201);
  ids[name] = id;
  c[name] = await login(body.username);
  return id;
}

before(async () => {
  await start();
  boss = await login('admin');
  A = await fixture(boss);
  B = await fixture(boss);
  reqA = { code: expect(await request(A, day(4), '08:00'), 201).code };
  reqB = { code: expect(await request(B, day(4), '08:00'), 201).code };
  reqA.id = await appointmentId(reqA.code);
  reqB.id = await appointmentId(reqB.code);

  await makeUser('adminpuro', ['ADMINISTRADOR']);
  await makeUser('coord', ['COORDINADOR']);
  await makeUser('recep', ['ADMISIONISTA']);
  await makeUser('audit', ['CONSULTA']);
  await makeUser('sedeA', ['ADMISIONISTA'], [{ type: 'SEDE', siteId: A.site.id }]);
  await makeUser('agendaB', ['ADMISIONISTA'], [{ type: 'AGENDA', professionalId: B.professional.id }]);
});
after(stop);

const get = (path, who) => api(path, { cookie: c[who] });
const send = (method, path, who, body) => api(path, { method, cookie: c[who], body });
const status = async (promise) => (await promise).status;

// ---------------------------------------------------------------- perfiles iniciales

test('1. Administrador institucional: administra seguridad, catálogo y configuración; NO ve pacientes ni solicitudes por ser administrador', async () => {
  // Permitido
  for (const path of ['/admin/users', '/admin/roles', '/admin/permissions', '/admin/assignments/options', '/admin/audit-logs', '/staff/catalog/sites', '/staff/catalog/services']) {
    assert.equal(await status(get(path, 'adminpuro')), 200, path);
  }
  expect(await send('POST', '/staff/catalog/services', 'adminpuro', { name: `Servicio admin ${tag}`, slotMinutes: 30 }), 201);
  assert.equal(await status(send('POST', '/staff/catalog/sites', 'adminpuro', { name: 'x' })), 400, 'tiene el permiso: llega a la validación');
  // Denegado: datos de pacientes, solicitudes, contacto, conversaciones y agendas
  for (const path of [
    '/staff/appointments', `/staff/appointments/${reqA.id}`, '/staff/dashboard', '/staff/calendar?from=2030-01-01&to=2030-01-02',
    '/staff/patients', '/staff/patients/lookup?documentType=CC&documentNumber=1', '/staff/communications', '/staff/conversations', '/staff/assistant/summary',
  ]) {
    assert.equal(await status(get(path, 'adminpuro')), 403, path);
  }
  assert.equal(await status(send('POST', `/staff/appointments/${reqA.id}/confirm`, 'adminpuro', {})), 403);
  assert.equal(await status(send('POST', '/staff/catalog/exceptions', 'adminpuro', {})), 403, 'las agendas son del Coordinador');
});

test('2. Coordinador: operación, agendas, catálogo y comunicaciones; no administra usuarios, perfiles ni seguridad', async () => {
  for (const path of ['/staff/appointments', '/staff/patients', '/staff/catalog/professionals', '/staff/communications', '/staff/conversations', '/staff/assistant/summary']) {
    assert.equal(await status(get(path, 'coord')), 200, path);
  }
  assert.equal(await status(send('POST', '/staff/catalog/exceptions', 'coord', {})), 400, 'agendas: llega a la validación');
  for (const [method, path, body] of [
    ['GET', '/admin/users'], ['POST', '/admin/users', {}], ['PATCH', `/admin/users/${ids.recep}`, { active: false }],
    ['GET', '/admin/roles'], ['POST', '/admin/roles', { name: 'Intruso', permissions: [] }], ['GET', '/admin/permissions'],
  ]) {
    assert.equal(await status(send(method, path, 'coord', body)), 403, `${method} ${path}`);
  }
  // La auditoría de seguridad (accesos, usuarios, perfiles) no la ve: solo la operativa.
  const logs = expect(await get('/admin/audit-logs', 'coord'), 200);
  assert.ok(logs.items.length > 0);
  assert.ok(logs.items.every((l) => !['auth', 'admin', 'security'].includes(l.module)), 'sin eventos de seguridad');
});

test('3. Admisiones / Recepción: gestiona solicitudes; no administra usuarios, perfiles, agendas ni configuración', async () => {
  assert.equal(await status(get('/staff/appointments', 'recep')), 200);
  assert.equal(await status(send('POST', `/staff/appointments/999999999/confirm`, 'recep', {})), 404, 'tiene el permiso (la solicitud no existe)');
  assert.equal(await status(send('POST', `/staff/appointments/999999999/cancel`, 'recep', { reason: 'Motivo de prueba' })), 404);
  assert.equal(await status(send('POST', '/staff/appointments', 'recep', {})), 400);
  for (const [method, path, body] of [
    ['GET', '/admin/users'], ['POST', '/admin/roles', { name: 'Intruso', permissions: [] }], ['POST', '/staff/catalog/exceptions', {}],
    ['PUT', `/staff/catalog/sites/${A.site.id}/hours`, { hours: [] }], ['PATCH', `/staff/catalog/services/${A.service.id}`, { name: 'Otro' }],
    ['PUT', '/staff/communications/settings', {}], ['PATCH', '/staff/communications/templates/1', {}],
  ]) {
    assert.equal(await status(send(method, path, 'recep', body)), 403, `${method} ${path}`);
  }
});

test('4. Auditor / Consulta: solo lee; no crea, modifica, cancela, reprograma, administra ni responde', async () => {
  for (const path of ['/staff/appointments', `/staff/appointments/${reqA.id}`, '/staff/calendar?from=2030-01-01&to=2030-01-02', '/staff/catalog/sites', '/admin/audit-logs']) {
    assert.equal(await status(get(path, 'audit')), 200, path);
  }
  const detail = expect(await get(`/staff/appointments/${reqA.id}`, 'audit'), 200);
  assert.deepEqual(detail.allowedActions, [], 'sin acciones disponibles');
  for (const [method, path, body] of [
    ['POST', '/staff/appointments', {}], ['POST', `/staff/appointments/${reqA.id}/confirm`, {}], ['POST', `/staff/appointments/${reqA.id}/take`, {}],
    ['POST', `/staff/appointments/${reqA.id}/cancel`, { reason: 'Motivo de prueba' }], ['POST', `/staff/appointments/${reqA.id}/reschedule`, {}],
    ['POST', `/staff/appointments/${reqA.id}/notes`, { note: 'Nota de prueba' }], ['POST', `/staff/appointments/${reqA.id}/attend`, {}], ['POST', `/staff/appointments/${reqA.id}/no-show`, {}],
    ['POST', `/staff/appointments/${reqA.id}/manual-notice`, {}], ['PATCH', '/staff/patients/1', { phone: '3001112233' }], ['GET', '/staff/patients'],
    ['POST', '/staff/conversations/1/reply', { text: 'x' }], ['POST', '/staff/catalog/services', {}], ['POST', '/admin/users', {}], ['POST', '/staff/communications', {}],
  ]) {
    assert.equal(await status(send(method, path, 'audit', body)), 403, `${method} ${path}`);
  }
});

// ---------------------------------------------------------------- perfiles personalizados

test('5. Perfil personalizado limitado: solo lo que el catálogo le concede; datos de contacto del paciente ocultos sin permiso específico', async () => {
  const created = expect(await api('/admin/roles', { method: 'POST', cookie: c.adminpuro, body: { name: `Solo lectura ${tag}`, description: 'Prueba', permissions: ['appointments:read'] } }), 201);
  assert.match(created.code, /^P\d+_SOLO_LECTURA_/);
  await makeUser('limitado', [created.code]);
  const list = expect(await get('/staff/appointments', 'limitado'), 200);
  assert.ok(list.items.length >= 2);
  const row = list.items.find((i) => i.code === reqA.code);
  assert.equal(row.patientRestricted, true, 'sin patients:read el paciente queda restringido');
  assert.equal(row.phone, null);
  assert.equal(row.email, null);
  assert.match(row.documentNumber, /^••••/);
  assert.deepEqual(expect(await get(`/staff/appointments/${reqA.id}`, 'limitado'), 200).allowedActions, []);
  for (const [method, path, body] of [
    ['POST', `/staff/appointments/${reqA.id}/cancel`, { reason: 'Motivo de prueba' }], ['GET', '/staff/patients', null], ['GET', '/admin/users', null],
    ['GET', '/staff/conversations', null], ['GET', '/staff/catalog/sites', null],
  ]) {
    assert.equal(await status(send(method, path, 'limitado', body ?? undefined)), 403, `${method} ${path}`);
  }
  // Los perfiles personalizados aparecen en la lista con su clave estable y sus usuarios.
  const profiles = expect(await get('/admin/roles', 'adminpuro'), 200);
  const mine = profiles.find((p) => p.code === created.code);
  assert.deepEqual(mine.permissions, ['appointments:read']);
  assert.equal(mine.userCount, 1);
  // Un perfil con usuarios asignados no se elimina ni se desactiva.
  assert.equal(await status(send('DELETE', `/admin/roles/${created.id}`, 'adminpuro')), 409);
  assert.equal(await status(send('PATCH', `/admin/roles/${created.id}`, 'adminpuro', { active: false })), 409);
  // Editar los permisos del perfil vale de inmediato para sus usuarios.
  expect(await send('PATCH', `/admin/roles/${created.id}`, 'adminpuro', { permissions: ['appointments:read', 'patients:read'] }), 200);
  assert.equal(await status(get('/staff/patients', 'limitado')), 200, 'efecto inmediato, misma sesión');
  expect(await send('PATCH', `/admin/roles/${created.id}`, 'adminpuro', { permissions: ['appointments:read'] }), 200);
  assert.equal(await status(get('/staff/patients', 'limitado')), 403, 'revocación inmediata');
});

test('6. Permisos protegidos y heredados no se delegan; los perfiles del sistema no se alteran; no se inventan permisos', async () => {
  const mk = (permissions, name = `Perfil ${tag}`) => send('POST', '/admin/roles', 'adminpuro', { name, permissions });
  for (const privileged of ['users:manage', 'users:read', 'roles:manage', 'settings:manage', 'audit:security_read']) {
    assert.equal(await status(mk([privileged])), 403, `protegido: ${privileged}`);
  }
  for (const legacy of ['appointments:manage', 'availability:manage', 'patients:manage']) assert.equal(await status(mk([legacy])), 403, `heredado: ${legacy}`);
  assert.equal(await status(mk(['inventado:todo'])), 400, 'permiso fuera del catálogo');
  // Perfiles del sistema: no se editan, no se eliminan, no se desactivan.
  const system = expect(await get('/admin/roles', 'adminpuro'), 200).filter((p) => p.isSystem);
  for (const p of system) {
    assert.equal(await status(send('PATCH', `/admin/roles/${p.id}`, 'adminpuro', { permissions: [] })), 403, `editar ${p.code}`);
    assert.equal(await status(send('DELETE', `/admin/roles/${p.id}`, 'adminpuro')), 403, `eliminar ${p.code}`);
  }
  // El catálogo de permisos es de solo lectura.
  assert.equal(await status(send('POST', '/admin/permissions', 'adminpuro', { code: 'x:y' })), 404);
  // Un perfil personalizado existente tampoco puede recibir un permiso protegido al editarlo.
  const p = expect(await mk(['appointments:read'], `Editable ${tag}`), 201);
  assert.equal(await status(send('PATCH', `/admin/roles/${p.id}`, 'adminpuro', { permissions: ['appointments:read', 'users:manage'] })), 403);
  // La defensa también está en la base: aunque el código fallara, el rol de la API no puede conceder permisos protegidos.
  await assert.rejects(pool.query(
    "INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE code = 'users:manage'", [p.id]), /no puede recibir permisos protegidos/);
  await assert.rejects(pool.query("UPDATE roles SET name = 'Hackeado' WHERE code = 'ADMINISTRADOR'"), /no se modifican desde la API/);
  await assert.rejects(pool.query("DELETE FROM roles WHERE code = 'COORDINADOR'"), /no se eliminan/);
  await assert.rejects(pool.query("INSERT INTO permissions (code, description) VALUES ('todo:poder', 'x')"), (e) => e.code === '42501');
  await assert.rejects(pool.query("INSERT INTO permission_implications (permission_code, implied_code) VALUES ('appointments:read', 'users:manage')"), (e) => e.code === '42501');
  // Un administrador de una institución no puede asignar el perfil protegido si no lo tiene (el coordinador no llega ni a usuarios).
  assert.equal(await status(send('POST', '/admin/roles', 'recep', { name: 'x', permissions: [] })), 403);
});

// ---------------------------------------------------------------- protecciones de la cuenta

test('7. Nadie se autoeleva: no modifica sus propios perfiles, alcance ni estado, y el intento queda auditado', async () => {
  const me = (await get('/auth/me', 'adminpuro')).body.user.id;
  for (const body of [{ profiles: ['ADMINISTRADOR', 'COORDINADOR'] }, { scopes: [{ type: 'INSTITUCION' }] }, { active: false }, { role: 'COORDINADOR' }]) {
    assert.equal(await status(send('PATCH', `/admin/users/${me}`, 'adminpuro', body)), 403, JSON.stringify(body));
  }
  const after = (await get('/auth/me', 'adminpuro')).body.user;
  assert.deepEqual(after.profiles.map((p) => p.code), ['ADMINISTRADOR'], 'sigue sin el perfil Coordinador');
  const { rows } = await pool.query("SELECT 1 FROM audit_logs WHERE action = 'AUTOMODIFICACION_DENEGADA' AND user_id = $1", [me]);
  assert.ok(rows.length >= 1);
  // Quien no tiene el permiso no edita a nadie (ni a sí mismo ni a otro).
  assert.equal(await status(send('PATCH', `/admin/users/${ids.recep}`, 'recep', { profiles: ['ADMINISTRADOR'] })), 403);
  assert.equal(await status(send('PATCH', `/admin/users/${ids.limitado}`, 'limitado', { profiles: ['COORDINADOR'] })), 403);
  // Un administrador sí puede asignar perfiles a otra persona, pero no puede entregar el perfil protegido sin tenerlo.
  assert.equal(await status(send('PATCH', `/admin/users/${ids.audit}`, 'adminpuro', { profiles: ['ADMINISTRADOR'] })), 200, 'quien lo tiene lo puede asignar');
  expect(await send('PATCH', `/admin/users/${ids.audit}`, 'adminpuro', { profiles: ['CONSULTA'] }), 200);
});

test('8. Un usuario desactivado no opera con su sesión; los cambios de perfil y de alcance valen en la siguiente petición', async () => {
  await makeUser('temporal', ['ADMISIONISTA']);
  assert.equal(await status(get('/staff/appointments', 'temporal')), 200);
  expect(await send('PATCH', `/admin/users/${ids.temporal}`, 'adminpuro', { active: false }), 200);
  assert.equal(await status(get('/staff/appointments', 'temporal')), 401, 'sesión abierta deja de servir');
  assert.equal((await api('/auth/login', { method: 'POST', body: { username: `qa_temporal_${tag}`, password: PASSWORD } })).status, 401);
  // Revocación inmediata de un perfil adicional: la misma sesión pierde el permiso al siguiente request.
  await makeUser('doble', ['CONSULTA', 'ADMISIONISTA']);
  assert.equal(await status(send('POST', '/staff/appointments/999999999/confirm', 'doble', {})), 404, 'perfil adicional con permiso');
  expect(await send('PATCH', `/admin/users/${ids.doble}`, 'adminpuro', { profiles: ['CONSULTA'] }), 200);
  assert.equal(await status(send('POST', '/staff/appointments/999999999/confirm', 'doble', {})), 403, 'revocado de inmediato');
  // Un perfil personalizado desactivado (en la base) deja de aportar permisos de inmediato.
  const p = expect(await send('POST', '/admin/roles', 'adminpuro', { name: `Temporal ${tag}`, permissions: ['patients:read'] }), 201);
  await makeUser('conperfil', ['CONSULTA', p.code]);
  assert.equal(await status(get('/staff/patients', 'conperfil')), 200);
  await ownerPool().query('UPDATE roles SET active = FALSE WHERE id = $1', [p.id]);
  assert.equal(await status(get('/staff/patients', 'conperfil')), 403);
});

// ---------------------------------------------------------------- alcance

test('9. Alcance por sede: un usuario de la sede A no ve ni modifica nada de la sede B', async () => {
  const list = expect(await get('/staff/appointments?pageSize=100', 'sedeA'), 200);
  const codes = list.items.map((i) => i.code);
  assert.ok(codes.includes(reqA.code));
  assert.ok(!codes.includes(reqB.code), 'la solicitud de B no aparece en el listado');
  assert.equal(await status(get(`/staff/appointments/${reqA.id}`, 'sedeA')), 200);
  assert.equal(await status(get(`/staff/appointments/${reqB.id}`, 'sedeA')), 404, 'no se revela que existe');
  for (const path of ['confirm', 'take']) assert.equal(await status(send('POST', `/staff/appointments/${reqB.id}/${path}`, 'sedeA', {})), 404, path);
  assert.equal(await status(send('POST', `/staff/appointments/${reqB.id}/cancel`, 'sedeA', { reason: 'Motivo de prueba' })), 404);
  assert.equal(await status(send('POST', `/staff/appointments/${reqB.id}/notes`, 'sedeA', { note: 'Nota de prueba' })), 404);
  // Calendario y tablero: solo lo suyo
  const cal = expect(await get(`/staff/calendar?from=${day(0)}&to=${day(10)}`, 'sedeA'), 200);
  assert.ok(cal.every((e) => e.siteId === A.site.id));
  assert.ok(cal.some((e) => e.code === reqA.code));
  // Pacientes: solo los que tienen solicitudes en su alcance
  const pa = await pool.query('SELECT patient_id FROM appointments WHERE id = $1', [reqA.id]);
  const pb = await pool.query('SELECT patient_id FROM appointments WHERE id = $1', [reqB.id]);
  assert.equal(await status(get(`/staff/patients/${pa.rows[0].patient_id}`, 'sedeA')), 200);
  assert.equal(await status(get(`/staff/patients/${pb.rows[0].patient_id}`, 'sedeA')), 404);
  assert.equal(await status(send('PATCH', `/staff/patients/${pb.rows[0].patient_id}`, 'sedeA', { phone: '3001112233' })), 404);
  const patients = expect(await get('/staff/patients?pageSize=100', 'sedeA'), 200);
  assert.ok(patients.items.every((p) => p.id !== pb.rows[0].patient_id));
  // Los identificadores de sede/profesional que envía el cliente tampoco abren la sede B
  assert.equal(await status(send('POST', `/staff/appointments/${reqA.id}/reschedule`, 'sedeA', { siteId: B.site.id, professionalId: B.professional.id, date: day(6), time: '09:00' })), 404);
  const target = patient();
  assert.equal(await status(send('POST', '/staff/appointments', 'sedeA', { ...target, specialtyId: B.service.id, siteId: B.site.id, professionalId: B.professional.id, date: day(6), time: '09:00' })), 404);
  assert.equal(await status(send('POST', '/staff/communications', 'sedeA', { appointmentId: reqB.id, channel: 'WHATSAPP', templateCode: 'CITA_CONFIRMADA' })), 404);
  // Catálogo: solo su sede
  const sites = expect(await get('/staff/catalog/sites', 'sedeA'), 200);
  assert.deepEqual(sites.map((s) => s.id), [A.site.id]);
});

test('10. Alcance por agenda: un usuario con una agenda asignada solo ve las solicitudes de ese profesional', async () => {
  const codes = expect(await get('/staff/appointments?pageSize=100', 'agendaB'), 200).items.map((i) => i.code);
  assert.ok(codes.includes(reqB.code));
  assert.ok(!codes.includes(reqA.code));
  assert.equal(await status(get(`/staff/appointments/${reqA.id}`, 'agendaB')), 404);
  assert.equal(await status(send('POST', `/staff/appointments/${reqA.id}/confirm`, 'agendaB', {})), 404);
  // Varias asignaciones: sede A + agenda B ven ambas
  await makeUser('mixto', ['ADMISIONISTA'], [{ type: 'SEDE', siteId: A.site.id }, { type: 'AGENDA', professionalId: B.professional.id }]);
  const both = expect(await get('/staff/appointments?pageSize=100', 'mixto'), 200).items.map((i) => i.code);
  assert.ok(both.includes(reqA.code) && both.includes(reqB.code));
  // Sin ninguna asignación no hay acceso operativo aunque el perfil lo permita
  await ownerPool().query('DELETE FROM user_scopes WHERE user_id = $1', [ids.mixto]);
  assert.deepEqual(expect(await get('/staff/appointments?pageSize=100', 'mixto'), 200).items, []);
  assert.equal(await status(get(`/staff/appointments/${reqA.id}`, 'mixto')), 404);
});

test('11. Aislamiento entre instituciones: nadie ve ni modifica datos de otra institución, ni con alcance completo', async () => {
  const o = ownerPool();
  const { rows: [inst] } = await o.query("INSERT INTO institutions (key, name) VALUES ($1, $2) RETURNING id", [`otra_${tag}`, 'Otra institución']);
  const { rows: [site] } = await o.query("INSERT INTO sites (code, name, institution_id) VALUES ($1,$2,$3) RETURNING id", [`OT-${tag}`.slice(0, 40), `Sede otra ${tag}`, inst.id]);
  const { rows: [svc] } = await o.query("INSERT INTO specialties (code, name, slot_minutes, institution_id) VALUES ($1,$2,30,$3) RETURNING id", [`OS-${tag}`.slice(0, 40), `Servicio otra ${tag}`, inst.id]);
  const { rows: [pro] } = await o.query("INSERT INTO professionals (full_name, institution_id) VALUES ($1,$2) RETURNING id", [`Profesional otra ${tag}`, inst.id]);
  await o.query('INSERT INTO professional_services (professional_id, specialty_id) VALUES ($1,$2)', [pro.id, svc.id]);
  await o.query('INSERT INTO professional_sites (professional_id, site_id) VALUES ($1,$2)', [pro.id, site.id]);
  for (let weekday = 1; weekday <= 7; weekday++) await o.query("INSERT INTO schedules (professional_id, site_id, weekday, start_time, end_time) VALUES ($1,$2,$3,'08:00','12:00')", [pro.id, site.id, weekday]);
  const fx2 = { site: { id: site.id }, service: { id: svc.id }, professional: { id: pro.id } };
  const req2 = { code: expect(await request(fx2, day(4), '08:00'), 201).code };
  req2.id = await appointmentId(req2.code);

  const hash = await bcrypt.hash(PASSWORD, 4);
  const mk = async (name, roleCode) => {
    const { rows: [u] } = await o.query(
      `INSERT INTO users (username, full_name, password_hash, role_id, institution_id) VALUES ($1,$2,$3,(SELECT id FROM roles WHERE code = $4),$5) RETURNING id`,
      [`qa_${name}_${tag}`, `QA ${name}`, hash, roleCode, inst.id]);
    await o.query("INSERT INTO user_scopes (user_id, scope_type) VALUES ($1,'INSTITUCION')", [u.id]);
    c[name] = await login(`qa_${name}_${tag}`);
    ids[name] = u.id;
  };
  await mk('recep2', 'ADMISIONISTA');
  await mk('admin2', 'ADMINISTRADOR');

  // La otra institución ve lo suyo y nada de la principal
  const own = expect(await get('/staff/appointments?pageSize=100', 'recep2'), 200).items.map((i) => i.code);
  assert.deepEqual(own, [req2.code]);
  assert.equal(await status(get(`/staff/appointments/${reqA.id}`, 'recep2')), 404);
  assert.equal(await status(send('POST', `/staff/appointments/${reqA.id}/confirm`, 'recep2', {})), 404);
  assert.deepEqual(expect(await get('/staff/catalog/sites', 'recep2'), 200).map((x) => x.id), [site.id], 'solo el catálogo de su institución');
  // La principal, aun con alcance completo (Coordinador), no ve la solicitud de la otra
  const mine = expect(await get('/staff/appointments?pageSize=100', 'coord'), 200).items.map((i) => i.code);
  assert.ok(mine.includes(reqA.code) && !mine.includes(req2.code));
  assert.equal(await status(get(`/staff/appointments/${req2.id}`, 'coord')), 404);
  assert.equal(await status(send('POST', `/staff/appointments/${req2.id}/confirm`, 'coord', {})), 404);
  const cal = expect(await get(`/staff/calendar?from=${day(0)}&to=${day(10)}`, 'coord'), 200);
  assert.ok(cal.every((e) => e.code !== req2.code));
  // Identificadores de otra institución enviados por el cliente: 404 (nunca se acepta la institución del cuerpo)
  assert.equal(await status(send('POST', '/staff/appointments', 'coord', { ...patient(), specialtyId: svc.id, siteId: site.id, professionalId: pro.id, date: day(6), time: '09:00' })), 404);
  assert.equal(await status(send('POST', `/staff/appointments/${reqA.id}/reschedule`, 'coord', { siteId: site.id, professionalId: pro.id, date: day(6), time: '09:00' })), 404);
  assert.equal(await status(api(`/staff/catalog/services/${svc.id}`, { method: 'PATCH', cookie: boss, body: { name: 'Robado' } })), 404);
  assert.equal(await status(api(`/staff/catalog/sites/${site.id}`, { method: 'PATCH', cookie: boss, body: { name: 'Robada' } })), 404);
  assert.equal(await status(api(`/staff/catalog/professionals/${pro.id}`, { method: 'PATCH', cookie: boss, body: { fullName: 'Robado' } })), 404);
  const catalog = expect(await get('/staff/catalog/services', 'coord'), 200);
  assert.ok(catalog.every((s) => s.id !== svc.id), 'el catálogo de la otra institución no se lista');
  // Administración: cada administrador ve solo a las personas de su institución
  const users2 = expect(await get('/admin/users', 'admin2'), 200);
  assert.ok(users2.every((u) => u.username.endsWith(`_${tag}`)) && users2.length === 2);
  assert.equal(await status(send('PATCH', `/admin/users/${ids.recep}`, 'admin2', { active: false })), 404, 'usuario de otra institución');
  assert.equal(await status(send('PATCH', `/admin/users/${ids.recep2}`, 'adminpuro', { active: false })), 404);
  assert.ok(!expect(await get('/admin/users', 'adminpuro'), 200).some((u) => u.id === ids.recep2));
  // Los alcances que se asignan deben ser de la propia institución
  assert.equal(await status(send('PATCH', `/admin/users/${ids.recep}`, 'adminpuro', { scopes: [{ type: 'SEDE', siteId: site.id }] })), 400);
  // Auditoría: cada institución ve solo los eventos de su gente
  const logs = expect(await get('/admin/audit-logs?q=qa_', 'admin2'), 200);
  assert.ok(logs.items.every((l) => !l.username || l.username.endsWith(`_${tag}`)));

  // Última cuenta administradora: el servidor y la base lo impiden
  const hash2 = await bcrypt.hash(PASSWORD, 4);
  const { rows: [second] } = await o.query(
    `INSERT INTO users (username, full_name, password_hash, role_id, institution_id) VALUES ($1,'QA admin 2b',$2,(SELECT id FROM roles WHERE code = 'ADMINISTRADOR'),$3) RETURNING id`,
    [`qa_admin2b_${tag}`, hash2, inst.id]);
  await o.query("INSERT INTO user_scopes (user_id, scope_type) VALUES ($1,'INSTITUCION')", [second.id]);
  expect(await send('PATCH', `/admin/users/${second.id}`, 'admin2', { active: false }), 200); // queda admin2 activo
  await assert.rejects(pool.query('UPDATE users SET active = FALSE WHERE id = $1', [ids.admin2]), /Administrador institucional activa/);
  await assert.rejects(pool.query("UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'CONSULTA') WHERE id = $1", [ids.admin2]), /Administrador institucional activa/);
  await assert.rejects(pool.query('DELETE FROM users WHERE id = $1', [ids.admin2]), (e) => e.code === '42501' || /Administrador institucional activa/.test(e.message));
  // Con otro administrador activo en la institución sí se puede cambiar el estado de la cuenta
  await o.query('UPDATE users SET active = TRUE WHERE id = $1', [second.id]);
  await pool.query('UPDATE users SET active = FALSE WHERE id = $1', [second.id]);
  assert.equal((await o.query('SELECT active FROM users WHERE id = $1', [ids.admin2])).rows[0].active, true);
  // El perfil protegido no se elimina: otra defensa de la base
  await assert.rejects(pool.query("DELETE FROM roles WHERE code = 'ADMINISTRADOR'"), /no se eliminan/);
});

test('12. Conversaciones: fuera del alcance no se listan ni se abren ni se toman', async () => {
  const pa = (await pool.query('SELECT patient_id FROM appointments WHERE id = $1', [reqA.id])).rows[0].patient_id;
  const pb = (await pool.query('SELECT patient_id FROM appointments WHERE id = $1', [reqB.id])).rows[0].patient_id;
  const conv = async (patientId, text) => {
    const { rows: [x] } = await pool.query("INSERT INTO conversations (contact, status, unread_count, patient_id) VALUES ($1, 'ESPERA_ASESOR', 1, $2) RETURNING id", [`+57${newPhone()}`, patientId]);
    await pool.query("INSERT INTO conversation_messages (conversation_id, direction, sender, body) VALUES ($1, 'ENTRANTE', 'PACIENTE', $2)", [x.id, text]);
    return x.id;
  };
  const convA = await conv(pa, `Hola ${reqA.code}`);
  const convB = await conv(pb, `Hola ${reqB.code}`);
  const free = await conv(null, 'Hola, ¿atienden hoy?');
  const seen = expect(await get('/staff/conversations?pageSize=100', 'sedeA'), 200).items.map((i) => i.id);
  assert.ok(seen.includes(convA) && !seen.includes(convB) && !seen.includes(free));
  assert.equal(await status(get(`/staff/conversations/${convA}`, 'sedeA')), 200);
  for (const id of [convB, free]) {
    assert.equal(await status(get(`/staff/conversations/${id}`, 'sedeA')), 404, `abrir ${id}`);
    assert.equal(await status(send('POST', `/staff/conversations/${id}/take`, 'sedeA', {})), 404, `tomar ${id}`);
    assert.equal(await status(send('POST', `/staff/conversations/${id}/close`, 'sedeA', {})), 404, `cerrar ${id}`);
  }
  // Alcance completo: ve todas. Sin permiso de conversaciones: nada, aunque tenga alcance.
  const all = expect(await get('/staff/conversations?pageSize=100', 'coord'), 200).items.map((i) => i.id);
  assert.ok([convA, convB, free].every((id) => all.includes(id)));
  assert.equal(await status(get(`/staff/conversations/${convA}`, 'audit')), 403);
  // El conteo del panel respeta el alcance
  const open = expect(await get('/staff/conversations', 'sedeA'), 200).open;
  assert.ok((open.ESPERA_ASESOR ?? 0) >= 1);
  // Separación de permisos: responder, tomar y cerrar son permisos distintos
  const custom = expect(await send('POST', '/admin/roles', 'adminpuro', { name: `Solo asignar ${tag}`, permissions: ['conversations:read', 'conversations:assign'] }), 201);
  await makeUser('asigna', [custom.code]);
  assert.equal(await status(send('POST', `/staff/conversations/${convA}/take`, 'asigna', {})), 200);
  assert.equal(await status(send('POST', `/staff/conversations/${convA}/reply`, 'asigna', { text: 'x' })), 403, 'sin conversations:reply');
  assert.equal(await status(send('POST', `/staff/conversations/${convA}/close`, 'asigna', {})), 403, 'sin conversations:close');
});

test('13. Compatibilidad: los permisos heredados siguen funcionando por implicación (sin duplicar ni romper)', async () => {
  const o = ownerPool();
  const { rows: [inst] } = await o.query("SELECT id FROM institutions WHERE key = 'principal'");
  const { rows: [r] } = await o.query("INSERT INTO roles (code, name, institution_id, is_system) VALUES ($1, 'QA heredado', $2, FALSE) RETURNING id", [`QA_HEREDADO_${tag}`.toUpperCase(), inst.id]);
  await o.query("INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE code IN ('appointments:read', 'appointments:manage', 'availability:manage', 'patients:manage', 'patients:read')", [r.id]);
  await makeUser('heredado', [`QA_HEREDADO_${tag}`.toUpperCase()]);
  const me = (await get('/auth/me', 'heredado')).body.user.permissions;
  for (const p of ['appointments:create', 'appointments:update', 'appointments:confirm', 'appointments:reschedule', 'appointments:cancel', 'communications:manual_notice',
    'schedules:manage', 'schedules:read', 'patients:create', 'patients:update']) assert.ok(me.includes(p), `implícito: ${p}`);
  assert.ok(!me.includes('users:manage') && !me.includes('conversations:read') && !me.includes('catalog:manage'), 'las implicaciones no escalan a otros módulos');
  // Operaciones de siempre con el permiso antiguo
  assert.equal(await status(send('POST', '/staff/appointments/999999999/confirm', 'heredado', {})), 404);
  assert.equal(await status(send('POST', '/staff/appointments/999999999/cancel', 'heredado', { reason: 'Motivo de prueba' })), 404);
  assert.equal(await status(send('POST', '/staff/catalog/exceptions', 'heredado', {})), 400);
  assert.equal(await status(send('PATCH', '/staff/patients/999999999', 'heredado', { phone: '3001112233' })), 404);
  assert.equal(await status(send('POST', '/staff/catalog/services', 'heredado', {})), 403);
  // Sigue vigente el perfil heredado PROFESIONAL (agenda propia) y los permisos finos originales (appointments:read, communications:manage, conversations:read)
  const system = expect(await get('/admin/roles', 'adminpuro'), 200);
  assert.ok(system.some((p) => p.code === 'PROFESIONAL' && p.isSystem), 'PROFESIONAL se conserva');
  const perms = expect(await get('/admin/permissions', 'adminpuro'), 200).map((p) => p.code);
  for (const code of ['appointments:read', 'communications:manage', 'conversations:read', 'appointments:manage', 'appointments:attend', 'consents:manage']) assert.ok(perms.includes(code), code);
  assert.equal(new Set(perms).size, perms.length, 'sin permisos duplicados');
  // Permisos del catálogo pedidos por la especificación
  for (const code of ['users:read', 'users:manage', 'roles:read', 'roles:manage', 'appointments:create', 'appointments:update', 'appointments:confirm', 'appointments:reschedule',
    'appointments:cancel', 'appointments:mark_absent', 'patients:create', 'patients:update', 'schedules:read', 'schedules:manage', 'professionals:read', 'professionals:manage',
    'communications:read', 'communications:manual_notice', 'conversations:reply', 'conversations:assign', 'conversations:close', 'audit:read', 'audit:security_read',
    'settings:read', 'settings:manage', 'catalog:read', 'catalog:manage']) assert.ok(perms.includes(code), `catálogo: ${code}`);
});

test('14. Cambios de perfiles, permisos y asignaciones quedan en la auditoría de seguridad con antes y después', async () => {
  const { rows } = await pool.query(
    "SELECT action, module, detail FROM audit_logs WHERE module = 'security' AND action = ANY($1::text[]) ORDER BY id", [['CREAR_PERFIL', 'ACTUALIZAR_PERFIL', 'ASIGNAR_PERFILES', 'ASIGNAR_ALCANCE']]);
  const actions = new Set(rows.map((r) => r.action));
  for (const a of ['CREAR_PERFIL', 'ACTUALIZAR_PERFIL', 'ASIGNAR_PERFILES']) assert.ok(actions.has(a), a);
  const upd = rows.find((r) => r.action === 'ACTUALIZAR_PERFIL' && r.detail.antes && r.detail.despues);
  assert.ok(upd.detail.antes.permisos && upd.detail.despues.permisos);
  // El Administrador con auditoría de seguridad la ve; el Coordinador (solo operativa) no.
  const sec = expect(await get('/admin/audit-logs?q=PERFIL', 'adminpuro'), 200);
  assert.ok(sec.items.some((l) => l.action === 'CREAR_PERFIL'));
  const ops = expect(await get('/admin/audit-logs?q=PERFIL', 'coord'), 200);
  assert.ok(ops.items.every((l) => l.module !== 'security'));
});
