// Autorización de contacto en el portal: el SERVIDOR la exige (no solo el formulario), queda asociada a la solicitud con su trazabilidad
// y no se reutiliza para otra persona ni se registra a nombre de un titular sin evidencia.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.js';
import { api, appointmentId, day, expect, fixture, login, patient, pool, request, start, stop, verifiedRequest } from './helpers.js';

let admin;
let recepcion;
let fx;

before(async () => {
  await start();
  admin = await login('admin');
  recepcion = await login('recepcion');
  fx = await fixture(admin);
});
after(stop);

const post = (over, offset = 30, time = '08:00') => request(fx, day(offset), time, over);
const personRows = async (documentNumber) => (await pool.query('SELECT id FROM patients WHERE document_number = $1', [documentNumber])).rows;
const consents = async (patientId) => (await pool.query(
  'SELECT consent_type, granted, appointment_id, text_version, channel, phone_verification_id, ip, created_at FROM consent_records WHERE patient_id = $1 ORDER BY id', [patientId],
)).rows;

test('1. la API rechaza la solicitud del portal sin autorización de contacto y no crea nada', async () => {
  const person = patient();
  const { contactConsent: _omit, ...withoutField } = person;
  // Directo a la API (el ayudante `request` completaría los datos faltantes): el cuerpo realmente no trae el campo.
  const res = await api('/public/requests', {
    method: 'POST',
    body: { ...withoutField, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(30), time: '08:00' },
  });
  assert.equal(res.status, 400);
  assert.ok(res.body.details.some((d) => d.field === 'contactConsent' && /autorizar el contacto/.test(d.message)), JSON.stringify(res.body));
  assert.deepEqual(await personRows(person.documentNumber), [], 'no se creó ni el paciente');
});

test('2. la API rechaza una autorización inválida: false, nula, texto, número u otro tipo', async () => {
  for (const [i, bad] of [false, null, 'true', 'si', 1, 0, {}, [], [true]].entries()) {
    const person = patient();
    const res = await post({ ...person, contactConsent: bad }, 31 + (i % 20));
    assert.equal(res.status, 400, `contactConsent=${JSON.stringify(bad)} debe rechazarse`);
    assert.deepEqual(await personRows(person.documentNumber), []);
  }
});

test('3a. con teléfono verificado el consentimiento queda registrado a nombre del titular y asociado a ESTA solicitud', async () => {
  const person = patient();
  const sent = expect(await verifiedRequest(fx, day(32), '08:00', person), 201);
  const id = await appointmentId(sent.code);
  const [{ id: patientId }] = await personRows(person.documentNumber);
  const rows = await consents(patientId);
  const contact = rows.find((r) => r.consent_type === 'CONTACTO_NOTIFICACIONES');
  assert.ok(contact, 'hay registro de la autorización de contacto');
  assert.equal(contact.granted, true);
  assert.equal(contact.appointment_id, id, 'asociada a la solicitud');
  assert.equal(contact.text_version, config.consentVersion, 'con la versión del texto aceptado');
  assert.equal(contact.channel, 'PORTAL');
  assert.ok(contact.phone_verification_id, 'ligada a la verificación del teléfono (evidencia)');
  assert.ok(contact.ip, 'con la IP desde la que se otorgó');
  assert.ok(contact.created_at, 'con fecha y hora');
  assert.ok(rows.some((r) => r.consent_type === 'TRATAMIENTO_DATOS' && r.appointment_id === id), 'la autorización de datos es un registro distinto');
});

test('3b. sin verificar, lo declarado queda en la solicitud y en la bitácora, pero NO se registra a nombre del paciente', async () => {
  const person = patient();
  const sent = expect(await post(person, 33), 201);
  const { rows: [appt] } = await pool.query('SELECT id, patient_id, verification, declared_consent_version FROM appointments WHERE code = $1', [sent.code]);
  assert.equal(appt.verification, 'SIN_VERIFICAR');
  assert.equal(appt.declared_consent_version, config.consentVersion, 'versión del texto aceptado, en la solicitud');
  assert.deepEqual(await consents(appt.patient_id), [], 'sin evidencia no hay autorización atribuida al titular (D16)');
  const { rows: [log] } = await pool.query(
    "SELECT detail, ip, created_at, module FROM audit_logs WHERE action = 'CREAR_SOLICITUD' AND entity_id = $1", [sent.code],
  );
  assert.equal(log.detail.autorizaContactoDeclarada, true, 'queda constancia de lo declarado');
  assert.equal(log.detail.versionTextoAutorizacion, config.consentVersion);
  assert.equal(log.detail.autorizaContacto, false, 'pero no cuenta como autorización registrada');
  assert.equal(log.module, 'portal');
  assert.ok(log.created_at && log.ip !== undefined, 'con fecha, hora y origen');
});

test('4. una autorización no se reutiliza: ni para otra persona, ni un tercero con el documento de un titular la registra a su nombre', async () => {
  const titular = patient();
  expect(await verifiedRequest(fx, day(34), '08:00', titular), 201);
  const [{ id: titularId }] = await personRows(titular.documentNumber);
  const before = (await consents(titularId)).length;

  // Otra persona con su propio documento: sus registros son suyos.
  const otra = patient();
  expect(await verifiedRequest(fx, day(35), '08:00', otra), 201);
  const [{ id: otraId }] = await personRows(otra.documentNumber);
  assert.notEqual(otraId, titularId);
  assert.equal((await consents(titularId)).length, before, 'la solicitud de otra persona no toca los registros del titular');

  // Un tercero usa el documento del titular con SU teléfono sin verificar: la casilla queda en esa solicitud, no a nombre del titular.
  expect(await post({ ...patient(), documentNumber: titular.documentNumber, contactConsent: true }, 36), 201);
  assert.equal((await consents(titularId)).length, before, 'sin evidencia no se agregan autorizaciones al titular');
});

test('5. el alcance es el portal: el personal que crea una cita para quien llama no está obligado a esta casilla', async () => {
  const person = patient({ contactConsent: false });
  const res = await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...person, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(37), time: '08:00' },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
});
