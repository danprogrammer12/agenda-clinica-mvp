// Control de acceso: sesión, roles, alcance del rol PROFESIONAL y registro de accesos denegados.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, appointmentId, day, expect, fixture, login, PASSWORD, pool, request, ROLES, start, stop } from './helpers.js';

let cookies;
let fx;
let other;
let own;     // solicitud del profesional vinculado al usuario qa_profesional
let foreign; // solicitud de otro profesional

before(async () => {
  await start();
  cookies = { admin: await login('admin') };
  fx = await fixture(cookies.admin);
  other = await fixture(cookies.admin, { site: fx.site });

  // El usuario con rol PROFESIONAL se vincula a su registro de profesional.
  const users = expect(await api('/admin/users', { cookie: cookies.admin }), 200);
  const proUser = users.find((u) => u.username === ROLES.profesional[0]);
  expect(await api(`/admin/users/${proUser.id}`, {
    method: 'PATCH', cookie: cookies.admin, body: { role: 'PROFESIONAL', professionalId: fx.professional.id },
  }), 200);
  for (const role of ['coordinador', 'recepcion', 'profesional', 'consulta']) cookies[role] = await login(role);

  own = { code: expect(await request(fx, day(3), '08:00'), 201).code };
  foreign = { code: expect(await request(other, day(3), '08:00'), 201).code };
  own.id = await appointmentId(own.code);
  foreign.id = await appointmentId(foreign.code);
});
after(stop);

const get = (path, role) => api(path, role ? { cookie: cookies[role] } : {});
const send = (method, path, role, body) => api(path, { method, cookie: role ? cookies[role] : undefined, body });

test('sin sesión no se accede a ninguna ruta administrativa', async () => {
  for (const path of [
    '/staff/dashboard', '/staff/appointments', `/staff/appointments/${own.id}`, '/staff/calendar?from=2030-01-01&to=2030-01-02',
    '/staff/patients', '/staff/patients/1', '/staff/catalog/services', '/staff/catalog/exceptions?from=2030-01-01&to=2030-01-02',
    '/staff/assistant/summary', '/admin/users', '/admin/roles', '/admin/audit-logs', '/auth/me',
  ]) {
    assert.equal((await get(path)).status, 401, path);
  }
  expect(await send('POST', `/staff/appointments/${own.id}/confirm`), 401);
  expect(await send('POST', '/staff/catalog/services', null, { name: 'Intruso', slotMinutes: 30 }), 401);
  // Una cookie falsificada tampoco sirve.
  assert.equal((await api('/staff/appointments', { cookie: 'agenda_session=eyJhbGciOiJub25lIn0.eyJzdWIiOjF9.' })).status, 401);
});

test('matriz de permisos por rol', async () => {
  const matrix = [
    // [método, ruta, cuerpo, { rol: estado esperado }]
    ['GET', '/staff/appointments', null, { admin: 200, coordinador: 200, recepcion: 200, profesional: 200, consulta: 200 }],
    ['GET', '/staff/calendar?from=2030-01-01&to=2030-01-02', null, { admin: 200, coordinador: 200, recepcion: 200, profesional: 200, consulta: 200 }],
    ['GET', '/staff/assistant/summary', null, { admin: 200, coordinador: 200, recepcion: 200, profesional: 403, consulta: 200 }],
    ['GET', '/staff/patients', null, { admin: 200, coordinador: 200, recepcion: 200, profesional: 403, consulta: 403 }],
    ['GET', '/staff/catalog/services', null, { admin: 200, coordinador: 200, recepcion: 200, profesional: 403, consulta: 200 }], // catalog:read: lectura del catálogo para quien opera
    ['POST', '/staff/catalog/services', { name: 'x' }, { admin: 400, coordinador: 400, recepcion: 403, profesional: 403, consulta: 403 }],
    ['POST', '/staff/catalog/exceptions', {}, { admin: 400, coordinador: 400, recepcion: 403, profesional: 403, consulta: 403 }],
    ['POST', `/staff/catalog/professionals/${fx.professional.id}/schedules`, {}, { coordinador: 400, recepcion: 403, consulta: 403 }],
    ['GET', '/admin/users', null, { admin: 200, coordinador: 403, recepcion: 403, profesional: 403, consulta: 403 }],
    ['POST', '/admin/users', {}, { admin: 400, coordinador: 403, recepcion: 403 }],
    ['GET', '/admin/audit-logs', null, { admin: 200, coordinador: 200, recepcion: 403, profesional: 403, consulta: 200 }], // el Auditor lee la auditoría operativa
    // 404 = tiene permiso y pasa al manejador (la solicitud 0 no existe); 403 = sin permiso.
    ['POST', '/staff/appointments/999999999/confirm', {}, { admin: 404, recepcion: 404, profesional: 403, consulta: 403 }],
    ['POST', '/staff/appointments/999999999/cancel', { reason: 'Motivo de prueba' }, { coordinador: 404, profesional: 403, consulta: 403 }],
    ['POST', '/staff/appointments/999999999/notes', { note: 'Nota de prueba' }, { recepcion: 404, profesional: 403, consulta: 403 }],
    ['POST', '/staff/appointments/999999999/attend', {}, { recepcion: 404, profesional: 404, consulta: 403 }],
    ['POST', '/staff/appointments', {}, { recepcion: 400, profesional: 403, consulta: 403 }],
    ['PATCH', '/staff/patients/999999999', { phone: '3001112233' }, { recepcion: 404, profesional: 403, consulta: 403 }],
  ];
  for (const [method, path, body, expected] of matrix) {
    for (const [role, status] of Object.entries(expected)) {
      const res = await send(method, path, role, body ?? undefined);
      assert.equal(res.status, status, `${role} ${method} ${path} → ${res.status} ${JSON.stringify(res.body)}`);
    }
  }
});

test('el rol Consulta ve pero no modifica', async () => {
  expect(await get(`/staff/appointments/${own.id}`, 'consulta'), 200);
  assert.deepEqual((await get(`/staff/appointments/${own.id}`, 'consulta')).body.allowedActions, [], 'no se le ofrecen acciones');
  for (const action of ['take', 'confirm', 'request-info', 'reject', 'reschedule', 'cancel', 'attend', 'notes', 'patient-link', 'register-saludsystem12']) {
    assert.equal((await send('POST', `/staff/appointments/${own.id}/${action}`, 'consulta', { reason: 'Motivo', note: 'Nota', message: 'Mensaje' })).status, 403, action);
  }
  const { rows } = await pool.query('SELECT status FROM appointments WHERE id = $1', [own.id]);
  assert.equal(rows[0].status, 'PENDIENTE');
});

test('un profesional solo ve y atiende su propia agenda', async () => {
  const list = expect(await get('/staff/appointments?pageSize=100', 'profesional'), 200);
  assert.ok(list.items.length >= 1 && list.items.every((a) => a.professionalId === fx.professional.id));
  assert.ok(!list.items.some((a) => a.code === foreign.code));

  expect(await get(`/staff/appointments/${own.id}`, 'profesional'), 200);
  expect(await get(`/staff/appointments/${foreign.id}`, 'profesional'), 404); // ajena: igual que inexistente

  const calendar = expect(await get(`/staff/calendar?from=${day(3)}&to=${day(4)}`, 'profesional'), 200);
  assert.ok(calendar.some((e) => e.code === own.code) && !calendar.some((e) => e.code === foreign.code));
  // Ni siquiera filtrando explícitamente por el otro profesional.
  assert.deepEqual(expect(await get(`/staff/calendar?from=${day(3)}&to=${day(4)}&professionalId=${other.professional.id}`, 'profesional'), 200), []);

  const dash = expect(await get('/staff/dashboard', 'profesional'), 200);
  assert.ok(dash.pending.every((a) => a.professionalId === fx.professional.id));
  assert.ok(dash.byProfessional.every((p) => p.id === fx.professional.id));

  // Puede marcar como atendida su cita (confirmada y ya ocurrida), no la de otro.
  for (const a of [own, foreign]) {
    expect(await send('POST', `/staff/appointments/${a.id}/confirm`, 'recepcion'), 200);
    await pool.query("UPDATE appointments SET start_at = now() - interval '2 hours', end_at = now() - interval '90 minutes' WHERE id = $1", [a.id]);
  }
  expect(await send('POST', `/staff/appointments/${foreign.id}/attend`, 'profesional'), 404);
  assert.equal(expect(await send('POST', `/staff/appointments/${own.id}/attend`, 'profesional'), 200).status, 'ATENDIDA');
  const { rows } = await pool.query('SELECT status FROM appointments WHERE id = $1', [foreign.id]);
  assert.equal(rows[0].status, 'CONFIRMADA');
});

test('los accesos denegados y los inicios de sesión quedan en la bitácora', async () => {
  expect(await get('/admin/users', 'recepcion'), 403);
  const denied = expect(await get('/admin/audit-logs?result=DENEGADO&q=qa_recepcion', 'admin'), 200);
  assert.ok(denied.items.some((l) => l.action === 'ACCESO_DENEGADO' && l.detail?.permission === 'users:read'));

  assert.equal((await api('/auth/login', { method: 'POST', body: { username: ROLES.recepcion[0], password: 'incorrecta' } })).status, 401);
  assert.equal((await api('/auth/login', { method: 'POST', body: { username: 'no_existe', password: PASSWORD } })).status, 401);
  const { rows } = await pool.query(
    "SELECT result FROM audit_logs WHERE action = 'LOGIN' AND detail->>'username' = $1 ORDER BY id DESC LIMIT 1", [ROLES.recepcion[0]],
  );
  assert.equal(rows[0].result, 'FALLO');
  // Las contraseñas nunca se guardan en texto plano.
  const { rows: users } = await pool.query('SELECT password_hash FROM users WHERE username = $1', [ROLES.recepcion[0]]);
  assert.match(users[0].password_hash, /^\$2[aby]\$\d\d\$/);
});

test('administración de usuarios: roles válidos, vínculo de profesional y desactivación inmediata', async () => {
  const username = `qa_temp_${Date.now().toString(36)}`;
  const create = (body) => send('POST', '/admin/users', 'admin', { username, fullName: 'Usuario Temporal QA', password: PASSWORD, ...body });
  expect(await create({ role: 'INVENTADO' }), 400);
  expect(await create({ role: 'CONSULTA', password: 'corta' }), 400);
  expect(await create({ role: 'PROFESIONAL' }), 400); // falta indicar el profesional
  const { id } = expect(await create({ role: 'CONSULTA' }), 201);
  expect(await create({ role: 'CONSULTA' }), 409); // usuario repetido

  const session = await login(username);
  expect(await api('/staff/appointments', { cookie: session }), 200);
  expect(await send('PATCH', `/admin/users/${id}`, 'admin', { active: false }), 200);
  expect(await api('/staff/appointments', { cookie: session }), 401); // la sesión abierta deja de servir de inmediato
  assert.equal((await api('/auth/login', { method: 'POST', body: { username, password: PASSWORD } })).status, 401);

  // Un administrador no puede quitarse a sí mismo el acceso.
  const me = expect(await get('/auth/me', 'admin'), 200).user;
  expect(await send('PATCH', `/admin/users/${me.id}`, 'admin', { active: false }), 403);
  // La sesión no expone el hash de la contraseña.
  assert.equal(me.password_hash, undefined);
});

test('protecciones HTTP: tipo de contenido, cabeceras y errores sin detalles internos', async () => {
  const csrf = await api('/public/requests', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'a=1' });
  assert.equal(csrf.status, 415);
  const health = await api('/health');
  assert.equal(health.headers.get('x-powered-by'), null);
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.match(health.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
  const login = await api('/auth/login', { method: 'POST', body: { username: ROLES.consulta[0], password: PASSWORD } });
  assert.match(login.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(login.headers.get('set-cookie'), /SameSite=Strict/i);
  // Un error de la aplicación no revela SQL ni trazas.
  const bad = await api('/staff/appointments/abc', { cookie: cookies.admin });
  assert.equal(bad.status, 400);
  assert.ok(!JSON.stringify(bad.body).match(/select|stack|at\s+\w+\s+\(/i));
  expect(await api('/no-existe'), 404);
});
