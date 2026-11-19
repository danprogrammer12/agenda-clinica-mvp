// Toda reprogramación (la hace el personal o el propio paciente con su enlace) crea su aviso para el paciente.
// El estado del aviso es el real: SIN_CANAL si no hay credenciales del canal, OMITIDO si no hay autorización de contacto REGISTRADA.
// La autorización solo se registra a nombre del paciente con evidencia atribuible (teléfono verificado con código, o autorización
// verbal del personal): una casilla marcada en una solicitud sin verificar queda asociada solo a esa solicitud (D16).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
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

const avisos = async (code) => (await pool.query(
  `SELECT c.channel, c.status, c.last_error FROM communications c
    WHERE c.appointment_id = (SELECT id FROM appointments WHERE code = $1) AND c.event_type = 'CITA_REPROGRAMADA'`, [code],
)).rows;

async function solicitud(offset, { verificada }) {
  const person = patient();
  const sent = expect(verificada ? await verifiedRequest(fx, day(offset), '08:00', person) : await request(fx, day(offset), '08:00', person), 201);
  return { person, code: sent.code, token: sent.managePath.split('/').pop() };
}

const reprogramarConEnlace = async (a, offset, time) => expect(await api('/public/manage/reschedule', {
  method: 'POST', body: { token: a.token, documentNumber: a.person.documentNumber, professionalId: fx.professional.id, date: day(offset), time },
}), 200);

test('el paciente reprograma con su enlace: siempre se crea el aviso y su estado respeta la autorización registrada', async () => {
  const conAutorizacion = await solicitud(11, { verificada: true });
  const sinVerificar = await solicitud(13, { verificada: false });
  await reprogramarConEnlace(conAutorizacion, 14, '09:00');
  await reprogramarConEnlace(sinVerificar, 16, '10:00');

  const a = await avisos(conAutorizacion.code);
  assert.ok(a.length >= 1, 'se crea el aviso de reprogramación');
  assert.ok(a.every((c) => c.status === 'SIN_CANAL'), 'con autorización registrada pero sin credenciales: «sin canal», nunca «enviado»');

  // Teléfono sin verificar: la casilla marcada queda solo en la solicitud; el aviso automático se omite (el manual cubre ese caso).
  const c = await avisos(sinVerificar.code);
  assert.ok(c.length >= 1 && c.every((x) => x.status === 'OMITIDO' && /autorizaci/i.test(x.last_error)));
});

test('cita creada por el personal sin autorización de contacto: el aviso de reprogramación se omite con el motivo', async () => {
  const person = patient({ contactConsent: false });
  const created = expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...person, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(19), time: '08:00' },
  }), 201);
  expect(await api(`/staff/appointments/${created.id}/reschedule`, { method: 'POST', cookie: recepcion, body: { date: day(20), time: '09:00' } }), 200);
  const rows = await avisos(created.code);
  assert.ok(rows.length >= 1 && rows.every((x) => x.status === 'OMITIDO' && /autorizaci/i.test(x.last_error)));
});

test('el personal reprograma: aviso creado y visible en el detalle con su estado real', async () => {
  const a = await solicitud(17, { verificada: true });
  const id = await appointmentId(a.code);
  expect(await api(`/staff/appointments/${id}/reschedule`, { method: 'POST', cookie: recepcion, body: { date: day(18), time: '10:00' } }), 200);
  const detail = expect(await api(`/staff/appointments/${id}`, { cookie: recepcion }), 200);
  const aviso = detail.notifications.find((n) => n.eventType === 'CITA_REPROGRAMADA');
  assert.ok(aviso, 'el detalle muestra el aviso');
  assert.equal(aviso.status, 'SIN_CANAL');
  assert.ok(detail.history.some((h) => h.previousStartAt), 'el historial conserva el horario anterior');
});
