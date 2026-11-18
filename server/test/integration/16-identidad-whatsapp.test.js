// D22: identidad en WhatsApp. Un registro existente NUNCA lo reescribe un canal público; WhatsApp confirma solo con prueba fuerte
// (el teléfono ya confirmado del paciente, o un código enviado al teléfono registrado). Todo lo demás es una solicitud PENDIENTE.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.js';
import { bookAndConfirmWhatsApp, requestFromWhatsApp } from '../../src/modules/booking/booking.service.js';
import { api, day, expect, fixture, login, newPhone, patient, pool, request, sendCode, start, stop, verifiedRequest } from './helpers.js';

let admin;
let recepcion;
let fx;
before(async () => {
  await start();
  admin = await login('admin');
  recepcion = await login('recepcion');
  fx = await fixture(admin, { start: '07:00', end: '13:00' });
});
after(stop);

const rnd = () => `${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
const REQ = { ip: '127.0.0.1' };

function input(date, time, person, over = {}) {
  return {
    documentType: person.documentType, documentNumber: person.documentNumber, firstNames: person.firstNames, lastNames: person.lastNames,
    phone: `+57${person.phone}`, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time,
    consentVersion: config.consentVersion, contactConsent: true,
    confirmation: { messageId: `wamid.${rnd()}`, text: 'CONFIRMO', at: new Date().toISOString() }, consentEvidence: { messageId: `wamid.${rnd()}` },
    ...over,
  };
}
const book = (i) => bookAndConfirmWhatsApp(REQ, i, { idempotencyKey: `wamid.${rnd()}` });
const rejectsIdentity = (promise) => assert.rejects(promise, (e) => { assert.equal(e.code, 'IDENTIDAD_NO_CONFIRMADA'); assert.equal(e.status, 409); return true; });
const row = async (person) => (await pool.query(
  'SELECT phone, first_names, last_names, phone_verified_at, phone_verification_method FROM patients WHERE document_number = $1', [person.documentNumber],
)).rows[0];

test('cadena de toma de control: otro teléfono NO se adueña de un registro sin teléfono confirmado', async () => {
  const victim = patient({ firstNames: 'Victima', lastNames: 'Real' });
  expect(await request(fx, day(3), '07:00', victim), 201); // portal sin verificar: el registro queda con teléfono SIN confirmar
  const before = await row(victim);
  assert.equal(before.phone_verified_at, null);

  const attacker = { ...victim, firstNames: 'Atacante', lastNames: 'Falso', phone: newPhone() };
  await rejectsIdentity(book(input(day(3), '08:00', attacker)));

  const after = await row(victim);
  assert.deepEqual(after, before, 'el registro de la víctima no cambió (teléfono, nombres ni verificación)');
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE p.document_number = $1 AND a.channel = 'WHATSAPP'", [victim.documentNumber]);
  assert.equal(rows[0].n, 0);
});

test('documento nuevo por WhatsApp: ya no se confirma automáticamente', async () => {
  const fresh = patient();
  await rejectsIdentity(book(input(day(3), '08:30', fresh)));
  assert.equal(await row(fresh), undefined, 'tampoco se crea el registro del paciente');
});

test('teléfono ya confirmado del paciente: WhatsApp confirma (prueba fuerte)', async () => {
  const titular = patient();
  expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...titular, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(4), time: '07:00' },
  }), 201);
  const done = await book(input(day(7), '08:00', titular));
  assert.equal(done.status, 'CONFIRMADA');
  assert.equal(done.verification, 'WHATSAPP_TITULAR');
});

test('código al teléfono registrado (step-up): WhatsApp confirma aunque el chat sea otro número', async () => {
  const titular = patient();
  expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...titular, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(4), time: '09:00' },
  }), 201);
  // El código se envía al teléfono REGISTRADO y se escribe en el chat de otro número.
  const { verificationId, code } = await sendCode(titular);
  const token = expect(await api('/public/verifications/check', { method: 'POST', body: { verificationId, code } }), 200).verificationToken;
  const done = await bookAndConfirmWhatsApp(REQ, { ...input(day(8), '09:30', titular), verificationToken: token }, { idempotencyKey: `wamid.${rnd()}` });
  assert.equal(done.status, 'CONFIRMADA');
  assert.equal(done.verification, 'OTP_TITULAR');
});

test('el código de OTRO teléfono no sirve como prueba para un documento con teléfono confirmado', async () => {
  const titular = patient();
  expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...titular, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(4), time: '10:00' },
  }), 201);
  const attackerPhone = newPhone();
  const attacker = { ...titular, phone: attackerPhone };
  const { verificationId, code } = await sendCode(attacker);
  const token = expect(await api('/public/verifications/check', { method: 'POST', body: { verificationId, code } }), 200).verificationToken;
  await rejectsIdentity(bookAndConfirmWhatsApp(REQ, { ...input(day(4), '10:30', attacker), verificationToken: token }, { idempotencyKey: `wamid.${rnd()}` }));
});

test('solicitud por WhatsApp: queda PENDIENTE, no atribuible y no toca el registro del paciente', async () => {
  const victim = patient({ firstNames: 'Victima', lastNames: 'Real' });
  expect(await request(fx, day(5), '07:00', victim), 201);
  const before = await row(victim);
  const other = { ...victim, firstNames: 'Otro', phone: newPhone() };
  const result = await requestFromWhatsApp(REQ, input(day(9), '08:00', other), { idempotencyKey: `wamid.${rnd()}` });
  assert.equal(result.status, 'PENDIENTE');
  assert.equal(result.verification, 'WHATSAPP_OTRO_TELEFONO');
  assert.deepEqual(await row(victim), before);
  const { rows: [a] } = await pool.query('SELECT channel, status, confirmation_evidence FROM appointments WHERE code = $1', [result.code]);
  assert.equal(a.channel, 'WHATSAPP');
  assert.equal(a.status, 'PENDIENTE');
  const { rows: consents } = await pool.query('SELECT 1 FROM consent_records WHERE appointment_id = (SELECT id FROM appointments WHERE code = $1)', [result.code]);
  assert.equal(consents.length, 0, 'sin evidencia atribuible al titular no se registra su autorización');
});

test('portal con OTP: verificar OTRO teléfono no reescribe un registro existente sin teléfono confirmado', async () => {
  const victim = patient({ firstNames: 'Victima', lastNames: 'Real' });
  expect(await request(fx, day(6), '07:00', victim), 201);
  const before = await row(victim);
  const attacker = { ...victim, firstNames: 'Atacante', phone: newPhone() };
  const res = expect(await verifiedRequest(fx, day(10), '08:00', attacker), 201);
  assert.equal(res.verification, 'OTP_OTRO_TELEFONO');
  assert.deepEqual(await row(victim), before, 'el registro conserva su teléfono, sus nombres y su estado de verificación');
});

test('portal con OTP del MISMO teléfono registrado: se confirma el teléfono sin reescribir nombres', async () => {
  const owner = patient({ firstNames: 'Titular', lastNames: 'Real' });
  expect(await request(fx, day(6), '09:00', owner), 201);
  const res = expect(await verifiedRequest(fx, day(6), '09:30', { ...owner, firstNames: 'Otro', lastNames: 'Nombre' }), 201);
  assert.equal(res.verification, 'OTP_TITULAR');
  const after = await row(owner);
  assert.notEqual(after.phone_verified_at, null, 'el teléfono queda confirmado');
  assert.equal(after.first_names, 'Titular', 'los nombres del registro no se reescriben');
});
