// Fase 2: un único motor de agendamiento para portal, panel y WhatsApp (D17).
// El canal de WhatsApp se prueba llamando al motor directamente (no hay webhook hasta la fase 5): lo que se
// demuestra es la regla de negocio que ese canal usará, con evidencia de la confirmación expresa.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.js';
import { bookAndConfirmWhatsApp, findAlternatives } from '../../src/modules/booking/booking.service.js';
import {
  api, appointmentId, confirmedPerson, day, expect, fixture, login, newPhone, patient, pool, request, slotsFor, start, stop,
} from './helpers.js';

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

/** Datos de una reserva por WhatsApp: el teléfono es el número desde el que escribe el paciente (+57…). */
function whatsappInput(date, time, person, over = {}) {
  return {
    documentType: person.documentType, documentNumber: person.documentNumber,
    firstNames: person.firstNames, lastNames: person.lastNames, phone: `+57${person.phone}`,
    specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time,
    consentVersion: config.consentVersion, contactConsent: true,
    confirmation: { messageId: `wamid.${rnd()}`, text: 'Sí, confirmo la cita', at: new Date().toISOString() },
    consentEvidence: { messageId: `wamid.${rnd()}` },
    ...over,
  };
}
const book = (input, key = `wamid.${rnd()}`) => bookAndConfirmWhatsApp(REQ, input, { idempotencyKey: key });
const rejects = (promise, status, code) => assert.rejects(promise, (err) => {
  assert.equal(err.status, status, `${err.status} ${err.message}`);
  if (code) assert.equal(err.code, code);
  return true;
});
const countAt = async (date, time, statuses = "('CONFIRMADA')") => (await pool.query(
  `SELECT count(*)::int AS n FROM appointments WHERE professional_id = $1 AND status IN ${statuses}
     AND to_char(start_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI') = $2`,
  [fx.professional.id, `${date} ${time}`],
)).rows[0].n;

test('el portal sigue creando solo solicitudes PENDIENTES: no acepta canal, estado ni confirmaciones del cliente', async () => {
  const date = day(3);
  const sent = expect(await request(fx, date, '07:00', {
    channel: 'WHATSAPP', status: 'CONFIRMADA', confirm: true,
    confirmation: { messageId: 'wamid.inventado', text: 'Sí', at: new Date().toISOString() },
  }), 201);
  assert.equal(sent.status, 'PENDIENTE');
  const { rows: [row] } = await pool.query('SELECT status, channel, confirmation_evidence FROM appointments WHERE code = $1', [sent.code]);
  assert.deepEqual(row, { status: 'PENDIENTE', channel: 'PORTAL', confirmation_evidence: null });
  assert.equal(await countAt(date, '07:00'), 0, 'una solicitud no ocupa el turno');
});

test('WhatsApp: reserva y confirma con evidencia de la confirmación expresa y de la autorización', async () => {
  const date = day(4);
  const person = await confirmedPerson();
  const input = whatsappInput(date, '08:00', person);
  const done = await book(input);
  assert.equal(done.status, 'CONFIRMADA');
  assert.equal(done.verification, 'WHATSAPP_TITULAR');
  assert.match(done.code, /^SOL-\d{6}$/);

  // Persistida: la confirmación solo se comunica después de COMMIT.
  const { rows: [row] } = await pool.query(
    'SELECT status, channel, confirmation_evidence AS ev, verification FROM appointments WHERE code = $1', [done.code],
  );
  assert.equal(row.status, 'CONFIRMADA');
  assert.equal(row.channel, 'WHATSAPP');
  assert.equal(row.ev.messageId, input.confirmation.messageId);
  assert.equal(await countAt(date, '08:00'), 1);

  const { rows: consents } = await pool.query(
    `SELECT channel, granted, evidence_type, purpose, evidence_note, phone_verification_id
       FROM consent_records WHERE appointment_id = $1 ORDER BY consent_type`, [await appointmentId(done.code)],
  );
  assert.equal(consents.length, 2);
  for (const c of consents) {
    assert.equal(c.channel, 'WHATSAPP');
    assert.equal(c.evidence_type, 'MENSAJE_ESCRITO');
    assert.match(c.evidence_note, new RegExp(input.consentEvidence.messageId.replace('.', '\\.')));
    assert.equal(c.phone_verification_id, null, 'no se presenta como verificación por código');
  }
  const { rows: [pt] } = await pool.query('SELECT phone_verification_method AS m FROM patients WHERE document_number = $1', [person.documentNumber]);
  assert.equal(pt.m, 'PERSONAL', 'escribir por WhatsApp no cambia cómo se confirmó el teléfono del paciente');

  // El personal la ve como cualquier otra cita, con su canal y evidencia, y el historial queda a nombre del sistema.
  const detail = expect(await api(`/staff/appointments/${await appointmentId(done.code)}`, { cookie: recepcion }), 200);
  assert.equal(detail.channel, 'WHATSAPP');
  assert.equal(detail.status, 'CONFIRMADA');
  assert.ok(detail.history.some((h) => /WhatsApp/.test(h.note ?? '')));
  const calendar = expect(await api(`/staff/calendar?from=${date}&to=${day(5)}&professionalId=${fx.professional.id}`, { cookie: recepcion }), 200);
  assert.equal(calendar.find((e) => e.code === done.code).status, 'CONFIRMADA', 'el calendario lo refleja de inmediato');
});

test('WhatsApp: sin la confirmación expresa, sin la autorización o con datos inválidos no se reserva nada', async () => {
  const date = day(4);
  const person = patient();
  await rejects(book(whatsappInput(date, '08:30', person, { confirmation: undefined })), 400);
  await rejects(book(whatsappInput(date, '08:30', person, { confirmation: { messageId: 'wamid.x', text: '' } })), 400);
  await rejects(book(whatsappInput(date, '08:30', person, { consentEvidence: undefined })), 400);
  await rejects(book(whatsappInput(date, '08:30', person), 'corta'), 400); // clave de idempotencia inválida
  await rejects(book(whatsappInput(date, '08:30', person, { phone: 'no-es-un-telefono' })), 400);
  assert.equal(await countAt(date, '08:30', "('CONFIRMADA','PENDIENTE')"), 0);
  assert.ok((await slotsFor(fx, date)).some((s) => s.time === '08:30'), 'el horario sigue libre');
  const { rows } = await pool.query('SELECT 1 FROM patients WHERE document_number = $1', [person.documentNumber]);
  assert.equal(rows.length, 0, 'ni siquiera se crea el paciente');
  // La base de datos tampoco admite una cita de WhatsApp sin evidencia.
  const sent = expect(await request(fx, day(9), '07:00'), 201);
  await assert.rejects(
    pool.query("UPDATE appointments SET channel = 'WHATSAPP' WHERE code = $1", [sent.code]),
    (err) => err.code === '23514' && /appointments_whatsapp_con_confirmacion/.test(err.message),
  );
});

test('idempotencia: un reintento devuelve la misma cita; la misma clave con otros datos se rechaza', async () => {
  const date = day(4);
  const person = await confirmedPerson();
  const input = whatsappInput(date, '09:00', person);
  const key = `wamid.${rnd()}`;
  const first = await book(input, key);
  const retry = await book(input, key);
  assert.equal(retry.code, first.code);
  assert.equal(retry.replayed, true);
  assert.equal(retry.managePath, undefined, 'el enlace privado no se guarda ni se repite');
  assert.equal(await countAt(date, '09:00'), 1, 'una sola cita');
  await rejects(book({ ...input, time: '09:30' }, key), 409);

  // Reintentos simultáneos con la misma clave: una sola cita.
  const two = whatsappInput(date, '10:00', await confirmedPerson());
  const k2 = `wamid.${rnd()}`;
  const results = await Promise.allSettled([book(two, k2), book(two, k2), book(two, k2)]);
  const codes = new Set(results.filter((r) => r.status === 'fulfilled').map((r) => r.value.code));
  assert.equal(codes.size, 1, JSON.stringify(results.map((r) => r.status === 'fulfilled' ? r.value.code : r.reason.message)));
  assert.equal(await countAt(date, '10:00'), 1);

  // Portal: cabecera Idempotency-Key.
  const body = { ...patient(), specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(6), time: '07:00' };
  const pk = `portal.${rnd()}`;
  const p1 = expect(await api('/public/requests', { method: 'POST', body, headers: { 'Idempotency-Key': pk } }), 201);
  const p2 = expect(await api('/public/requests', { method: 'POST', body, headers: { 'Idempotency-Key': pk } }), 201);
  assert.equal(p2.code, p1.code);
  assert.equal((await api('/public/requests', { method: 'POST', body, headers: { 'Idempotency-Key': 'inválida!' } })).status, 400);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM appointments WHERE patient_id = (SELECT id FROM patients WHERE document_number = $1)', [body.documentNumber]);
  assert.equal(rows[0].n, 1);
});

test('concurrencia entre canales: WhatsApp y el personal compiten por el mismo turno y solo uno lo obtiene', async () => {
  const date = day(5);
  for (const time of ['10:00', '10:30', '11:00']) {
    const pending = expect(await request(fx, date, time), 201); // solicitud del portal pendiente en ese horario
    const pendingId = await appointmentId(pending.code);
    const [wa, staff] = await Promise.allSettled([
      book(whatsappInput(date, time, await confirmedPerson())),
      api(`/staff/appointments/${pendingId}/confirm`, { method: 'POST', cookie: recepcion }),
    ]);
    const waWon = wa.status === 'fulfilled';
    const staffWon = staff.value.status === 200;
    assert.notEqual(waWon, staffWon, `exactamente uno gana (${time}): ${JSON.stringify([wa.status, staff.value.status])}`);
    if (!waWon) assert.equal(wa.reason.status, 409);
    if (!staffWon) assert.equal(staff.value.status, 409);
    assert.equal(await countAt(date, time), 1, `un solo confirmado a las ${time}`);
  }
});

test('turno ocupado: no se confirma y se ofrecen alternativas reales calculadas por el mismo motor de disponibilidad', async () => {
  const date = day(7);
  const other = await confirmedPerson();
  expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...other, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time: '09:00' },
  }), 201);
  await rejects(book(whatsappInput(date, '09:00', await confirmedPerson())), 409);
  assert.equal(await countAt(date, '09:00'), 1, 'el turno sigue siendo de la primera cita');

  const alternatives = await findAlternatives({ specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time: '09:00' });
  assert.equal(alternatives.length, 5);
  assert.ok(!alternatives.some((a) => a.date === date && a.time === '09:00'), 'no ofrece el turno ocupado');
  assert.ok(['08:30', '09:30'].includes(alternatives[0].time) && alternatives[0].date === date, 'la más cercana primero');
  for (const a of alternatives) {
    assert.ok((await slotsFor(fx, a.date)).some((s) => s.time === a.time && s.professionalId === a.professionalId), `${a.date} ${a.time} existe en la agenda`);
  }
  const chosen = alternatives[0];
  const done = await book(whatsappInput(chosen.date, chosen.time, await confirmedPerson()));
  assert.equal(done.status, 'CONFIRMADA', 'la alternativa ofrecida se puede reservar');
});

test('identidad: si el documento tiene otro teléfono confirmado, WhatsApp no confirma (pasa a un asesor)', async () => {
  const date = day(8);
  const titular = patient();
  expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...titular, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time: '07:00' },
  }), 201);
  const { rows: [before] } = await pool.query('SELECT phone, phone_verified_at FROM patients WHERE document_number = $1', [titular.documentNumber]);

  // Otro número escribe con el documento del titular.
  await rejects(book(whatsappInput(date, '08:00', { ...titular, phone: newPhone() }, {})), 409, 'IDENTIDAD_NO_CONFIRMADA');
  assert.equal(await countAt(date, '08:00', "('CONFIRMADA','PENDIENTE')"), 0, 'no queda ninguna cita ni solicitud');
  const { rows: [after] } = await pool.query('SELECT phone, phone_verified_at FROM patients WHERE document_number = $1', [titular.documentNumber]);
  assert.deepEqual(after, before, 'el registro del titular no cambió');

  // El mismo titular, desde su teléfono (con otro formato: +57…), sí puede (otro día: el mismo servicio no se repite el mismo día).
  const ok = await book(whatsappInput(day(10), '08:00', titular));
  assert.equal(ok.verification, 'WHATSAPP_TITULAR');
});

test('el panel filtra por canal de origen en la lista y en el calendario', async () => {
  const date = day(11);
  const portal = expect(await request(fx, date, '07:00'), 201);
  const wa = await book(whatsappInput(date, '07:30', await confirmedPerson()));
  const staff = expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...patient(), specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time: '08:00' },
  }), 201);
  const listUrl = (channel) => `/staff/appointments?channel=${channel}&professionalId=${fx.professional.id}&dateFrom=${date}&dateTo=${date}`;
  const codes = async (channel) => expect(await api(listUrl(channel), { cookie: recepcion }), 200).items.map((i) => i.code);
  assert.deepEqual(await codes('PORTAL'), [portal.code]);
  assert.deepEqual(await codes('WHATSAPP'), [wa.code]);
  assert.deepEqual(await codes('ADMISIONES'), [staff.code]);
  const calUrl = `/staff/calendar?from=${date}&to=${day(12)}&professionalId=${fx.professional.id}&channel=WHATSAPP`;
  const cal = expect(await api(calUrl, { cookie: recepcion }), 200);
  assert.deepEqual(cal.map((e) => [e.code, e.channel]), [[wa.code, 'WHATSAPP']]);
  assert.equal((await api('/staff/appointments?channel=OTRO', { cookie: recepcion })).status, 400);
});

test('el agente es un usuario de sistema que no puede iniciar sesión en el panel', async () => {
  const res = await api('/auth/login', { method: 'POST', body: { username: 'agente_whatsapp', password: 'Cualquier*Clave1' } });
  assert.equal(res.status, 401);
  const { rows: [u] } = await pool.query("SELECT active, password_hash FROM users WHERE username = 'agente_whatsapp'");
  assert.equal(u.active, false);
  assert.ok(!u.password_hash.startsWith('$2'), 'sin contraseña utilizable');
});
