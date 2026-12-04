// Alcance en operaciones por identificador, bloqueo por usuario + IP y cambio de la propia contraseña.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.js';
import { api, appointmentId, day, expect, fixture, login, PASSWORD, patient, pool, request, start, stop } from './helpers.js';

const tag = Date.now().toString(36);
let boss;
let A; let B;
const c = {};

async function makeUser(name, profiles, scopes) {
  const username = `qa29_${name}_${tag}`;
  const { id } = expect(await api('/admin/users', {
    method: 'POST', cookie: boss, body: { username, fullName: `QA ${name}`, password: PASSWORD, profiles, ...(scopes ? { scopes } : {}) },
  }), 201);
  return { id, username };
}

before(async () => {
  process.env.TRUST_PROXY = '1'; // permite simular distintas IP con X-Forwarded-For (la app lo lee al crearse)
  await start();
  boss = await login('admin');
  A = await fixture(boss, { days: [1, 2, 3, 4, 5, 6, 7] });
  B = await fixture(boss, { service: A.service });
  const sede = [{ type: 'SEDE', siteId: A.site.id }];
  c.recepA = await login((await makeUser('recepa', ['ADMISIONISTA'], sede)).username);
  c.coordA = await login((await makeUser('coorda', ['COORDINADOR'], sede)).username);
});
after(async () => {
  delete process.env.TRUST_PROXY;
  await stop();
});

test('el enlace privado solo se genera dentro del alcance, y un intento ajeno no revoca el del paciente', async () => {
  const person = patient();
  const sent = expect(await request(B, day(5), '08:00', person), 201);
  const idB = await appointmentId(sent.code);
  const token = sent.managePath.split('/').pop();
  const view = () => api('/public/manage/view', { method: 'POST', body: { token, documentNumber: person.documentNumber } });
  expect(await view(), 200);

  expect(await api(`/staff/appointments/${idB}/patient-link`, { method: 'POST', cookie: c.recepA }), 404);
  expect(await view(), 200);

  const own = expect(await request(A, day(5), '08:30'), 201);
  expect(await api(`/staff/appointments/${await appointmentId(own.code)}/patient-link`, { method: 'POST', cookie: c.recepA }), 200);
});

test('los posibles duplicados no nombran solicitudes de otra sede', async () => {
  const person = patient();
  const inA = expect(await request(A, day(6), '09:00', person), 201);
  const inB = expect(await request(B, day(7), '09:00', person), 201);
  const idA = await appointmentId(inA.code);
  const all = expect(await api(`/staff/appointments/${idA}`, { cookie: boss }), 200);
  assert.deepEqual(all.possibleDuplicates.map((d) => d.code), [inB.code]);
  const limited = expect(await api(`/staff/appointments/${idA}`, { cookie: c.recepA }), 200);
  assert.deepEqual(limited.possibleDuplicates, []);
});

test('en un profesional compartido, quien gestiona una sede no toca lo de la otra', async () => {
  const shared = await fixture(boss, { site: A.site, service: A.service, days: [1] });
  const id = shared.professional.id;
  const patch = (cookie, body) => api(`/staff/catalog/professionals/${id}`, { method: 'PATCH', cookie, body });
  const read = async () => expect(await api('/staff/catalog/professionals', { cookie: boss }), 200).find((p) => p.id === id);
  expect(await patch(boss, { siteIds: [A.site.id, B.site.id] }), 200);

  // Sin horarios en la sede B: guardar solo con la sede propia (o con la lista completa) la conserva.
  expect(await patch(c.coordA, { siteIds: [A.site.id] }), 200);
  assert.deepEqual((await read()).siteIds, [A.site.id, B.site.id].sort((x, y) => x - y));
  expect(await patch(c.coordA, { siteIds: [A.site.id, B.site.id] }), 200);

  // Tampoco puede agregar una sede ajena nueva.
  const other = await fixture(boss);
  expect(await patch(c.coordA, { siteIds: [A.site.id, other.site.id] }), 400);

  expect(await api(`/staff/catalog/professionals/${id}/schedules`, { method: 'POST', cookie: boss, body: { siteId: B.site.id, weekday: 2, start: '08:00', end: '10:00' } }), 201);
  const { schedules } = await read();
  const atB = schedules.find((s) => s.siteId === B.site.id);
  const atA = schedules.find((s) => s.siteId === A.site.id);
  expect(await api(`/staff/catalog/schedules/${atB.id}`, { method: 'DELETE', cookie: c.coordA }), 404);
  expect(await api(`/staff/catalog/schedules/${atA.id}`, { method: 'DELETE', cookie: c.coordA }), 200);
  assert.ok((await read()).schedules.some((s) => s.id === atB.id));
});

test('una cita de otra sede que ocupa el turno no se identifica: ni en el detalle, ni al confirmar, ni en el asistente', async () => {
  const first = expect(await request(A, day(8), '10:00'), 201);
  const second = expect(await request(A, day(8), '10:00'), 201);
  const idFirst = await appointmentId(first.code);
  const idSecond = await appointmentId(second.code);
  // Simula la cita del mismo profesional en otra sede (la agenda normal no permite crear el cruce).
  expect(await api(`/staff/appointments/${idFirst}/confirm`, { method: 'POST', cookie: boss }), 200);
  await pool.query('UPDATE appointments SET site_id = $2 WHERE id = $1', [idFirst, B.site.id]);

  const detail = expect(await api(`/staff/appointments/${idSecond}`, { cookie: c.recepA }), 200);
  assert.equal(detail.slotStatus.takenBy, 'de otra sede');
  const confirm = expect(await api(`/staff/appointments/${idSecond}/confirm`, { method: 'POST', cookie: c.recepA }), 409);
  const summary = expect(await api('/staff/assistant/summary', { cookie: c.recepA }), 200);
  assert.ok(summary.findings.some((f) => f.key === 'horario_ocupado'), 'el aviso se mantiene');
  assert.ok(!JSON.stringify([detail.slotStatus, confirm, summary]).includes(first.code));
});

const from = (ip, username, password = PASSWORD) => api('/auth/login', {
  method: 'POST', body: { username, password }, headers: { 'X-Forwarded-For': ip },
});

test('los fallos desde una IP no dejan sin acceso al titular desde otra', async () => {
  const u = await makeUser('ip', ['ADMISIONISTA']);
  for (let i = 0; i < config.loginMaxFailures; i++) expect(await from('203.0.113.10', u.username, 'Incorrecta*123'), 401);
  expect(await from('203.0.113.10', u.username), 401);
  expect(await from('198.51.100.7', u.username), 200);
  // El panel muestra el bloqueo y el administrador puede quitarlo.
  const listed = expect(await api('/admin/users', { cookie: boss }), 200).find((x) => x.username === u.username);
  assert.ok(listed.lockedUntil);
  expect(await api(`/admin/users/${u.id}`, { method: 'PATCH', cookie: boss, body: { unlock: true } }), 200);
  expect(await from('203.0.113.10', u.username), 200);
});

test('muchos fallos desde varias IP bloquean la cuenta entera', async () => {
  const u = await makeUser('varias', ['ADMISIONISTA']);
  const previous = config.loginAccountMaxFailures;
  config.loginAccountMaxFailures = 8; // la API corre en este mismo proceso
  try {
    for (let i = 0; i < 8; i++) expect(await from(`203.0.113.${20 + i}`, u.username, 'Incorrecta*123'), 401);
    expect(await from('198.51.100.8', u.username), 401);
    const { rows: [row] } = await pool.query('SELECT locked_until > now() AS locked FROM users WHERE id = $1', [u.id]);
    assert.equal(row.locked, true);
    expect(await api(`/admin/users/${u.id}`, { method: 'PATCH', cookie: boss, body: { unlock: true } }), 200);
    expect(await from('198.51.100.8', u.username), 200);
  } finally {
    config.loginAccountMaxFailures = previous;
  }
});

test('cambiar la propia contraseña exige la actual, aplica la regla y cierra las demás sesiones', async () => {
  const u = await makeUser('clave', ['ADMISIONISTA']);
  const first = await login(u.username);
  const second = await login(u.username);
  const change = (currentPassword, newPassword) => api('/auth/password', { method: 'POST', cookie: first, body: { currentPassword, newPassword } });
  const next = 'Otra-Clave-2026';
  expect(await change('Incorrecta*123', next), 400);
  expect(await change(PASSWORD, 'corta'), 400);
  expect(await change(PASSWORD, PASSWORD), 400);
  const done = await change(PASSWORD, next);
  assert.equal(done.status, 204);
  const renewed = done.headers.get('set-cookie').split(';')[0];
  expect(await api('/auth/me', { cookie: renewed }), 200);
  expect(await api('/auth/me', { cookie: second }), 401);
  expect(await api('/auth/login', { method: 'POST', body: { username: u.username, password: PASSWORD } }), 401);
  await login(u.username, next);
});

test('SaludSystem12: con alcance de una sede no se ve ni se cambia lo de otra, ni lo de toda la institución', async () => {
  const base = '/staff/saludsystem';
  const own = await appointmentId(expect(await request(A, day(4), '10:00'), 201).code);
  const other = await appointmentId(expect(await request(B, day(4), '10:00'), 201).code);
  await pool.query("UPDATE appointments SET status = 'CONFIRMADA', saludsystem_sync_status = 'ERROR' WHERE id = ANY($1::int[])", [[own, other]]);

  const seen = expect(await api(`${base}/status`, { cookie: c.coordA }), 200).errors.map((e) => e.id);
  assert.ok(seen.includes(own));
  assert.ok(!seen.includes(other));

  const payer = (id) => api(`${base}/appointments/${id}/payer`, { method: 'PATCH', cookie: c.coordA, body: { payerId: null } });
  const retry = (id) => api(`${base}/appointments/${id}/retry`, { method: 'POST', cookie: c.coordA });
  expect(await payer(other), 404);
  expect(await retry(other), 404);
  expect(await retry(own), 200);

  const codes = (professionalId) => api(`${base}/professionals/${professionalId}/codes`, { method: 'PUT', cookie: c.coordA, body: { codes: [] } });
  expect(await codes(B.professional.id), 404);
  const shared = await fixture(boss, { site: A.site, service: A.service });
  expect(await api(`/staff/catalog/professionals/${shared.professional.id}`, { method: 'PATCH', cookie: boss, body: { siteIds: [A.site.id, B.site.id] } }), 200);
  expect(await codes(shared.professional.id), 403);
  expect(await codes(A.professional.id), 200);

  expect(await api(`${base}/payers`, { method: 'POST', cookie: c.coordA, body: { name: 'EPS ajena', saludsystemAdmin: 'X1' } }), 403);
  expect(await api(`${base}/services/${A.service.id}`, { method: 'PATCH', cookie: c.coordA, body: { cupsFirst: '890203' } }), 403);
});

test('al confirmar, la casilla registra teléfono y autorización; sin ella no se registra nada', async () => {
  const state = async (id) => (await pool.query(
    `SELECT p.phone_verification_method AS method,
            (SELECT count(*)::int FROM consent_records c WHERE c.patient_id = p.id AND c.channel = 'VERBAL') AS verbal,
            (SELECT count(*)::int FROM communications m WHERE m.appointment_id = a.id AND m.event_type = 'CITA_CONFIRMADA' AND m.status <> 'OMITIDO') AS avisos
       FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.id = $1`, [id])).rows[0];
  const confirm = async (time, body) => {
    const id = await appointmentId(expect(await request(A, day(3), time), 201).code);
    expect(await api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: c.recepA, body }), 200);
    return state(id);
  };
  assert.deepEqual(await confirm('11:00', {}), { method: null, verbal: 0, avisos: 0 });
  const marked = await confirm('11:30', { contactConfirmed: true });
  assert.equal(marked.method, 'PERSONAL');
  assert.equal(marked.verbal, 1);
  assert.ok(marked.avisos >= 1);
});
