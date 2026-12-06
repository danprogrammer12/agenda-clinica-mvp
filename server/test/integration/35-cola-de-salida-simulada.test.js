// D39: cola de salida en SIMULACIÓN. El conector valida con @simular=1; ni la cita ni citas01 cambian.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createSalutis, syncOnce } from '../../../connector/nucleo.js';
import { bookAndConfirmWhatsApp } from '../../src/modules/booking/booking.service.js';
import { config } from '../../src/config.js';
import { api, apiBaseUrl, confirmedPerson, day, expect, fixture, login, pool, start, stop } from './helpers.js';

let admin; let fx; let salutis; let appt; let payerId;
const rnd = () => `${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
const uniq = () => String(Math.floor(Math.random() * 1e7)).padStart(7, '0');

before(async () => {
  await start();
  admin = await login('admin');
  fx = await fixture(admin, { start: '07:00', end: '12:00' });
  payerId = expect(await api('/staff/saludsystem/payers', { method: 'POST', cookie: admin, body: { name: `EPS QA ${rnd()}`, saludsystemAdmin: `Q${uniq()}`.slice(0, 12) } }), 201).id;
  const code = `S${uniq()}`;
  expect(await api(`/staff/saludsystem/professionals/${fx.professional.id}/codes`, { method: 'PUT', cookie: admin, body: { codes: [{ code, isPrimary: true }] } }), 200);
  expect(await api(`/staff/saludsystem/services/${fx.service.id}`, { method: 'PATCH', cookie: admin, body: { cupsFirst: '890203', cupsControl: '890303' } }), 200);
  const { key } = expect(await api('/staff/saludsystem/connector/key', { method: 'POST', cookie: admin }), 200);
  salutis = createSalutis({ url: apiBaseUrl(), llave: key });
  const person = await confirmedPerson();
  const r = await bookAndConfirmWhatsApp({ ip: '127.0.0.1' }, {
    documentType: person.documentType, documentNumber: person.documentNumber, firstNames: person.firstNames, lastNames: person.lastNames,
    phone: `+57${person.phone}`, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(9), time: '10:00',
    consentVersion: config.consentVersion, contactConsent: true,
    confirmation: { messageId: `wamid.${rnd()}`, text: 'Sí, confirmo la cita', at: new Date().toISOString() }, consentEvidence: { messageId: `wamid.${rnd()}` },
  }, { idempotencyKey: `wamid.${rnd()}` });
  appt = (await pool.query('SELECT id FROM appointments WHERE code = $1', [r.code])).rows[0].id;
  expect(await api(`/staff/saludsystem/appointments/${appt}/payer`, { method: 'PATCH', cookie: admin, body: { payerId } }), 200);
});
after(async () => {
  await api('/staff/saludsystem/settings', { method: 'PUT', cookie: admin, body: { outbox: { mode: 'OFF' } } });
  await stop();
});

const setMode = (m) => api('/staff/saludsystem/settings', { method: 'PUT', cookie: admin, body: { outbox: { mode: m } } });
const state = async () => (await pool.query('SELECT status, saludsystem_sync_status s, saludsystem_sim_result r, saludsystem_sim_at at FROM appointments WHERE id = $1', [appt])).rows[0];

test('apagada por defecto: no entrega citas', async () => {
  const r = await salutis.outbox();
  assert.equal(r.mode, 'OFF');
  assert.deepEqual(r.jobs, []);
});

test('en simulación el conector recibe la cita, devuelve el resultado y nada cambia', async () => {
  expect(await setMode('SIMULAR'), 200);
  const seen = [];
  const simulate = async (jobs) => { seen.push(...jobs); return jobs.map((j) => ({ id: j.id, startAt: j.startAt, professionalId: j.professionalId, resultado: 'SIMULADA', mensaje: 'Validaciones correctas' })); };
  const out = await syncOnce({ salutis, readSlots: async () => [], simulate });
  assert.ok(out.simuladas >= 1);
  const job = seen.find((j) => j.id === appt);
  assert.ok(job, 'la cita confirmada llegó al conector');
  assert.equal(job.simular, true, 'el servidor nunca pide escribir');
  assert.equal(job.codProc, '890203');
  assert.equal(job.fecha, day(9).replaceAll('-', ''));

  const s = await state();
  assert.equal(s.status, 'CONFIRMADA', 'la cita sigue confirmada');
  assert.equal(s.s, 'NO_APLICA', 'no se tocó el estado del envío');
  assert.match(s.r, /^SIMULADA/);
  const st = expect(await api('/staff/saludsystem/status', { cookie: admin }), 200);
  assert.equal(st.outbox.mode, 'SIMULAR');
  assert.ok(st.outbox.simulated.some((x) => x.resultado === 'SIMULADA'));

  seen.length = 0;
  await syncOnce({ salutis, readSlots: async () => [], simulate });
  assert.ok(!seen.some((j) => j.id === appt), 'una cita ya simulada no se vuelve a pedir');
});

test('el envío REAL no se puede encender desde la API; un resultado de otra hora se ignora', async () => {
  assert.equal((await setMode('REAL')).status, 400);
  const before = await state();
  const r = await salutis.outboxResult([{ id: appt, startAt: new Date(0).toISOString(), professionalId: fx.professional.id, resultado: 'CREADA', mensaje: 'x' }]);
  assert.equal(r.saved, 0);
  assert.equal((await state()).r, before.r);
});

test('si el procedimiento falla por cita, se informa el error y el resto sigue', async () => {
  await pool.query('UPDATE appointments SET saludsystem_sim_at = NULL, saludsystem_sim_result = NULL WHERE id = $1', [appt]);
  await syncOnce({ salutis, readSlots: async () => [], simulate: async (jobs) => jobs.map((j) => ({ id: j.id, startAt: j.startAt, professionalId: j.professionalId, resultado: 'PACIENTE_NO_EXISTE', mensaje: 'Registrar el paciente' })) });
  assert.match((await state()).r, /^PACIENTE_NO_EXISTE/);
  assert.equal((await state()).status, 'CONFIRMADA');
});
