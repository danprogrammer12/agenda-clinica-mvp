// Integración Salutis ↔ SaludSystem12: asignación equitativa, turnos ocupados externos y puente de envío (con cliente simulado).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.js';
import { bookAndConfirmWhatsApp } from '../../src/modules/booking/booking.service.js';
import { pushConfirmed, pullBusySlots, getSyncSettings } from '../../src/modules/saludsystem/sync.service.js';
import { toInstant } from '../../src/lib/time.js';
import { api, confirmedPerson, day, expect, fixture, login, ownerPool, pool, slotsFor, start, stop } from './helpers.js';

let admin; let fx; let profB; let payerId;
const rnd = () => `${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
const uniq = () => String(Math.floor(Math.random() * 1e7)).padStart(7, '0');

before(async () => {
  await start();
  admin = await login('admin');
  fx = await fixture(admin, { start: '07:00', end: '12:00' });
  const nameB = `Profesional B ${rnd()}`;
  profB = expect(await api('/staff/catalog/professionals', { method: 'POST', cookie: admin, body: { fullName: nameB, serviceIds: [fx.service.id], siteIds: [fx.site.id] } }), 201).id;
  for (let weekday = 1; weekday <= 7; weekday++) {
    expect(await api(`/staff/catalog/professionals/${profB}/schedules`, { method: 'POST', cookie: admin, body: { siteId: fx.site.id, weekday, start: '07:00', end: '12:00' } }), 201);
  }
});
after(stop);

const book = async (date, time) => {
  const person = await confirmedPerson();
  return bookAndConfirmWhatsApp({ ip: '127.0.0.1' }, {
    documentType: person.documentType, documentNumber: person.documentNumber, firstNames: person.firstNames, lastNames: person.lastNames,
    phone: `+57${person.phone}`, specialtyId: fx.service.id, siteId: fx.site.id, date, time, consentVersion: config.consentVersion, contactConsent: true,
    confirmation: { messageId: `wamid.${rnd()}`, text: 'Sí, confirmo la cita', at: new Date().toISOString() }, consentEvidence: { messageId: `wamid.${rnd()}` },
  }, { idempotencyKey: `wamid.${rnd()}` });
};
const profOf = async (code) => (await pool.query('SELECT professional_id AS p, id FROM appointments WHERE code = $1', [code])).rows[0];

test('1. Sin elegir profesional, se asigna al de menor carga semanal y se reparte', async () => {
  const d = day(5);
  const first = await profOf((await book(d, '07:00')).code);
  const second = await profOf((await book(d, '07:00')).code);
  assert.notEqual(first.p, second.p, 'dos citas a la misma hora van a profesionales distintos');
  const third = await profOf((await book(d, '08:00')).code);
  const fourth = await profOf((await book(d, '08:00')).code);
  assert.notEqual(third.p, fourth.p);
});

test('2. Un turno ocupado en SaludSystem12 no se ofrece y suma a la carga', async () => {
  const d = day(6);
  const slotsBefore = await slotsFor(fx, d);
  assert.ok(JSON.stringify(slotsBefore).includes('09:00'));
  const owner = ownerPool();
  for (const p of [fx.professional.id, profB]) {
    await owner.query('INSERT INTO external_busy_slots (professional_id, start_at, end_at, source_ref) VALUES ($1,$2,$3,$4)',
      [p, toInstant(d, '09:00'), toInstant(d, '09:30'), `T-${rnd()}`]);
  }
  const after9 = JSON.stringify(await slotsFor(fx, d));
  assert.ok(!after9.includes('"09:00"') && !after9.includes('09:00"') || !after9.includes('09:00'), 'el turno de las 09:00 ya no se ofrece');
});

test('3. Administración: EPS, códigos y CUPS se configuran por la API', async () => {
  const created = expect(await api('/staff/saludsystem/payers', { method: 'POST', cookie: admin, body: { name: `EPS QA ${rnd()}`, saludsystemAdmin: `Q${uniq()}`.slice(0, 12) } }), 201);
  payerId = created.id;
  expect(await api(`/staff/saludsystem/professionals/${fx.professional.id}/codes`, { method: 'PUT', cookie: admin, body: { codes: [{ code: `M${uniq()}`, isPrimary: true }] } }), 200);
  expect(await api(`/staff/saludsystem/services/${fx.service.id}`, { method: 'PATCH', cookie: admin, body: { cupsFirst: '890203', cupsControl: '890303' } }), 200);
  expect(await api(`/staff/saludsystem/professionals/${fx.professional.id}/codes`, { method: 'PUT', cookie: admin, body: { codes: [{ code: 'A1' }, { code: 'A2' }] } }), 400);
  const status = expect(await api('/staff/saludsystem/status', { cookie: admin }), 200);
  assert.equal(status.sync.enabled, false);
});

test('4. Puente: envía confirmadas con EPS, distingue rechazo definitivo de reintento y no hace nada sin EPS', async () => {
  const d = day(7);
  const appt = await profOf((await book(d, '10:00')).code);
  const settings = await getSyncSettings();
  const calls = [];
  const fake = (resultado, numero = null, mensaje = '') => ({ createCita: async (p) => { calls.push(p); return { resultado, numero, mensaje }; } });

  assert.deepEqual(await pushConfirmed({ client: fake('CREADA', 1), settings }), { sent: 0, rejected: 0, retried: 0 }, 'sin EPS no se envía');

  { const pr = await api(`/staff/saludsystem/appointments/${appt.id}/payer`, { method: 'PATCH', cookie: admin, body: { payerId } }); assert.equal(pr.status, 200, JSON.stringify(pr.body)); }
  const { rows: [row] } = await pool.query('SELECT professional_id FROM appointments WHERE id = $1', [appt.id]);
  await pool.query(`UPDATE appointments SET saludsystem_next_try_at = NULL WHERE id = $1`, [appt.id]);
  const owner = ownerPool();
  await owner.query(`INSERT INTO professional_external_codes (professional_id, code, is_primary) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [row.professional_id, `P${uniq()}`]);

  assert.equal((await pushConfirmed({ client: fake('ERROR_SQL', null, 'timeout'), settings })).retried, 1);
  const r1 = (await pool.query('SELECT saludsystem_sync_status s, status FROM appointments WHERE id = $1', [appt.id])).rows[0];
  assert.equal(r1.s, 'PENDIENTE');
  await pool.query('UPDATE appointments SET saludsystem_next_try_at = NULL WHERE id = $1', [appt.id]);

  assert.equal((await pushConfirmed({ client: fake('PACIENTE_NO_EXISTE', null, 'no existe'), settings })).rejected, 1);
  assert.equal((await pool.query('SELECT saludsystem_sync_status s FROM appointments WHERE id = $1', [appt.id])).rows[0].s, 'ERROR');

  expect(await api(`/staff/saludsystem/appointments/${appt.id}/retry`, { method: 'POST', cookie: admin }), 200);
  assert.equal((await pushConfirmed({ client: fake('CREADA', 4321), settings })).sent, 1);
  const done = (await pool.query('SELECT status, saludsystem_ref r, saludsystem_sync_status s FROM appointments WHERE id = $1', [appt.id])).rows[0];
  assert.deepEqual({ ...done }, { status: 'REGISTRADA_EN_SALUDSYSTEM12', r: '4321', s: 'ENVIADO' });
  const sent = calls.at(-1);
  assert.equal(sent.admin.length > 0, true);
  assert.equal(sent.simular, false);
});

test('5. Lectura de turnos ocupados: inserta, actualiza y retira lo que ya no está en citas01', async () => {
  const { rows: [c] } = await pool.query('SELECT professional_id, code FROM professional_external_codes WHERE active LIMIT 1');
  const d = day(8);
  const f = d.replaceAll('-', '');
  const ref = `S-${rnd()}`;
  const client = (rows) => ({ turnosOcupados: async () => rows });
  await pullBusySlots({ client: client([{ codigoMed: c.code, fecha: f, hora: '11:00', horaFin: '11:30', numero: ref }]) });
  assert.equal((await pool.query('SELECT count(*)::int n FROM external_busy_slots WHERE source_ref = $1', [ref])).rows[0].n, 1);
  const range = `from=${d}&to=${day(9)}`;
  const busy = expect(await api(`/staff/saludsystem/busy?${range}`, { cookie: admin }), 200);
  assert.ok(busy.some((b) => b.ref === ref && b.professionalName));
  await pullBusySlots({ client: client([]) });
  assert.equal((await pool.query('SELECT count(*)::int n FROM external_busy_slots WHERE source_ref = $1', [ref])).rows[0].n, 0);
});

test('6. Cambiar una cita ya registrada (o durante el envío) deja una tarea manual y no la reenvía hasta resolverla', async () => {
  const settings = await getSyncSettings();
  const appt = await profOf((await book(day(9), '07:00')).code);
  const owner = ownerPool();
  await owner.query(`INSERT INTO professional_external_codes (professional_id, code, is_primary) VALUES ($1,$2,true) ON CONFLICT DO NOTHING`, [appt.p, `Z${uniq()}`]);
  expect(await api(`/staff/saludsystem/appointments/${appt.id}/payer`, { method: 'PATCH', cookie: admin, body: { payerId } }), 200);
  const ids = [];
  const client = (numero, during) => ({ createCita: async (p) => { ids.push(p.idSalutis); await during?.(); return { resultado: 'CREADA', numero, mensaje: '' }; } });
  const tasks = async () => (await pool.query('SELECT id, saludsystem_ref r, reason FROM saludsystem_manual_tasks WHERE appointment_id = $1 ORDER BY id', [appt.id])).rows;
  const move = (status, minutes) => owner.query(
    `UPDATE appointments SET status = $2, start_at = start_at + ($3 || ' minutes')::interval, end_at = end_at + ($3 || ' minutes')::interval WHERE id = $1`,
    [appt.id, status, String(minutes)]);

  await pushConfirmed({ client: client('100'), settings });
  await move('REPROGRAMADA', 60);
  assert.deepEqual((await tasks()).map((t) => [t.r, t.reason]), [['100', 'REPROGRAMADA']]);
  await owner.query(`UPDATE appointments SET status = 'CONFIRMADA' WHERE id = $1`, [appt.id]);
  ids.length = 0;
  await pushConfirmed({ client: client('101'), settings });
  assert.equal(ids.length, 0, 'con la tarea abierta no se reenvía');

  const status = expect(await api('/staff/saludsystem/status', { cookie: admin }), 200);
  const task = status.manual.find((t) => t.appointmentId === appt.id);
  expect(await api(`/staff/saludsystem/manual/${task.id}/resolve`, { method: 'POST', cookie: admin }), 200);
  expect(await api(`/staff/saludsystem/manual/${task.id}/resolve`, { method: 'POST', cookie: admin }), 404);

  await pushConfirmed({ client: client('101', () => move('CANCELADA', 0)), settings });
  assert.match(ids.at(-1), /-R1$/);
  assert.deepEqual((await tasks()).map((t) => [t.r, t.reason]), [['100', 'REPROGRAMADA'], ['101', 'CANCELADA']]);

  // Respuesta perdida: no se sabe si quedó creada, así que cancelar también deja tarea.
  await owner.query(`UPDATE saludsystem_manual_tasks SET resolved_at = now() WHERE appointment_id = $1`, [appt.id]);
  await owner.query(`UPDATE appointments SET status = 'CONFIRMADA', saludsystem_sync_status = 'PENDIENTE', saludsystem_sync_attempts = 1 WHERE id = $1`, [appt.id]);
  await move('CANCELADA', 0);
  assert.equal((await tasks()).at(-1).r, null);
});
