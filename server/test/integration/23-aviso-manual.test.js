// Aviso MANUAL de reprogramación por WhatsApp y su constancia. Abrir WhatsApp no cambia nada en el servidor: la constancia es una
// anotación de una persona (usuario, fecha y hora), no una confirmación de entrega.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.js';
import { api, appointmentId, day, expect, fixture, login, patient, pool, request, start, stop, verifiedRequest } from './helpers.js';

let admin;
let coord;
let recepcion;
let consulta;
let profesional;
let fx;

before(async () => {
  await start();
  [admin, coord, recepcion, consulta, profesional] = await Promise.all(['admin', 'coordinador', 'recepcion', 'consulta', 'profesional'].map((r) => login(r)));
  fx = await fixture(admin);
});
after(stop);

let offset = 20;
async function solicitud({ verificada }) {
  const person = patient();
  const d = offset++;
  const sent = expect(verificada ? await verifiedRequest(fx, day(d), '08:00', person) : await request(fx, day(d), '08:00', person), 201);
  return { person, code: sent.code, id: await appointmentId(sent.code), token: sent.managePath.split('/').pop() };
}
const reprogramarPersonal = async (a, time = '10:00') => expect(await api(`/staff/appointments/${a.id}/reschedule`, {
  method: 'POST', cookie: recepcion, body: { date: day(offset++), time },
}), 200);
const reprogramarPaciente = async (a, time = '09:00') => expect(await api('/public/manage/reschedule', {
  method: 'POST', body: { token: a.token, documentNumber: a.person.documentNumber, professionalId: fx.professional.id, date: day(offset++), time },
}), 200);
const detalle = async (a, cookie = recepcion) => expect(await api(`/staff/appointments/${a.id}`, { cookie }), 200);
const constancia = (a, cookie = recepcion) => api(`/staff/appointments/${a.id}/manual-notice`, { method: 'POST', cookie, body: {} });
const instantanea = async (a) => {
  const { rows: [r] } = await pool.query(
    `SELECT status, start_at, updated_at,
            (SELECT count(*) FROM appointment_status_history WHERE appointment_id = a.id)::int AS historial,
            (SELECT count(*) FROM communications WHERE appointment_id = a.id)::int AS comunicaciones
       FROM appointments a WHERE id = $1`, [a.id],
  );
  return r;
};

test('el aviso solo aparece cuando la cita fue reprogramada (por el personal o por el paciente)', async () => {
  const a = await solicitud({ verificada: true });
  const inicial = (await detalle(a)).manualNotice;
  assert.equal(inicial.eligible, false);
  assert.equal(inicial.reason, 'SIN_REPROGRAMACION');
  assert.equal(inicial.whatsappDigits, null);

  await reprogramarPersonal(a);
  const trasPersonal = (await detalle(a)).manualNotice;
  assert.equal(trasPersonal.eligible, true);
  assert.equal(trasPersonal.authorization, 'REGISTRADA', 'teléfono verificado: la autorización consta a nombre del paciente');
  assert.equal(trasPersonal.whatsappDigits, `57${a.person.phone}`, 'usa el teléfono de contacto de la solicitud');
  assert.ok(trasPersonal.rescheduledAt);

  const b = await solicitud({ verificada: true });
  await reprogramarPaciente(b);
  const trasPaciente = (await detalle(b)).manualNotice;
  assert.equal(trasPaciente.eligible, true, 'también cuando reprograma el paciente con su enlace');
  assert.equal(trasPaciente.whatsappDigits, `57${b.person.phone}`);
});

test('sin verificar: vale la autorización DECLARADA en esa solicitud (versión con contacto obligatorio) y solo para su teléfono', async () => {
  const a = await solicitud({ verificada: false });
  await reprogramarPaciente(a);
  const n = (await detalle(a)).manualNotice;
  assert.equal(n.eligible, true);
  assert.equal(n.authorization, 'DECLARADA_EN_SOLICITUD');
  assert.equal(n.whatsappDigits, `57${a.person.phone}`);
});

test('7. sin autorización aplicable no se ofrece el aviso y la constancia se rechaza (y queda auditado el intento)', async () => {
  const a = await solicitud({ verificada: false });
  // Solicitud anterior a la obligatoriedad del contacto: no hay constancia de que lo autorizara.
  await pool.query("UPDATE appointments SET declared_consent_version = 'borrador-2026-11' WHERE id = $1", [a.id]);
  await reprogramarPaciente(a);
  const n = (await detalle(a)).manualNotice;
  assert.equal(n.eligible, false);
  assert.equal(n.reason, 'SIN_AUTORIZACION');
  assert.equal(n.whatsappDigits, null, 'sin autorización no se entrega el teléfono para el enlace');
  const res = await constancia(a);
  assert.equal(res.status, 409);
  assert.match(res.body.error, /autorización de contacto aplicable/);
  const { rows } = await pool.query("SELECT result, detail FROM audit_logs WHERE action = 'CONSTANCIA_AVISO_MANUAL' AND entity_id = $1", [a.code]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].result, 'FALLO');
  assert.equal(rows[0].detail.motivo, 'SIN_AUTORIZACION');
});

test('6. sin teléfono válido para WhatsApp no hay aviso ni constancia; un teléfono distinto del registrado tampoco sirve para la autorización registrada', async () => {
  const sinTelefono = await solicitud({ verificada: false });
  await pool.query("UPDATE appointments SET contact_phone = '123' WHERE id = $1", [sinTelefono.id]);
  await reprogramarPaciente(sinTelefono);
  const n = (await detalle(sinTelefono)).manualNotice;
  assert.equal(n.eligible, false);
  assert.equal(n.reason, 'SIN_TELEFONO');
  assert.equal((await constancia(sinTelefono)).status, 409);

  // Autorización REGISTRADA (teléfono verificado) pero la solicitud trae otro teléfono: no se reutiliza para ese número.
  const registrada = await solicitud({ verificada: true });
  await pool.query("UPDATE appointments SET contact_phone = '3119998877' WHERE id = $1", [registrada.id]);
  await reprogramarPersonal(registrada);
  const d = (await detalle(registrada)).manualNotice;
  assert.equal(d.eligible, false);
  assert.equal(d.reason, 'TELEFONO_DISTINTO');
  assert.equal(d.whatsappDigits, null);
  assert.equal((await constancia(registrada)).status, 409);
});

test('quien no puede ver datos de contacto no recibe el teléfono', async () => {
  const a = await solicitud({ verificada: true });
  await reprogramarPersonal(a);
  const visto = (await detalle(a, consulta)).manualNotice;
  assert.equal(visto.eligible, true);
  assert.equal(visto.whatsappDigits, null, 'el rol Consulta no tiene patients:read: no ve el teléfono');
  assert.equal((await detalle(a, admin)).manualNotice.whatsappDigits, `57${a.person.phone}`);
});

test('8. abrir WhatsApp no cambia nada: consultar el aviso repetidas veces no modifica estado, historial, mensajes ni fecha de cambio', async () => {
  const a = await solicitud({ verificada: true });
  await reprogramarPersonal(a);
  const antes = await instantanea(a);
  for (let i = 0; i < 3; i++) await detalle(a);
  const despues = await instantanea(a);
  assert.deepEqual(despues, antes);
  assert.equal(despues.status, 'REPROGRAMADA');
});

test('9. la constancia queda con usuario, fecha y hora; no cambia el estado ni crea mensajes; una por reprogramación', async () => {
  const a = await solicitud({ verificada: true });
  await reprogramarPersonal(a);
  const antes = await instantanea(a);

  const res = expect(await constancia(a), 200);
  assert.equal(res.status, antes.status, 'el estado de la cita no cambia');
  assert.equal(res.manualNotice.reason, 'YA_REGISTRADA');
  assert.equal(res.manualNotice.done.by, 'Usuario QA ADMISIONISTA');
  assert.ok(res.manualNotice.done.at);

  const entrada = res.history.at(-1);
  assert.equal(entrada.action, 'OBSERVACION');
  assert.equal(entrada.username, 'qa_recepcion');
  assert.ok(entrada.createdAt);
  assert.match(entrada.note, /^Constancia de aviso manual por WhatsApp/);
  assert.match(entrada.note, /no confirma que el mensaje se haya entregado/);

  const despues = await instantanea(a);
  assert.equal(despues.status, antes.status);
  assert.equal(despues.comunicaciones, antes.comunicaciones, 'la constancia no crea ni marca mensajes como enviados');
  assert.equal(despues.historial, antes.historial + 1);

  const { rows } = await pool.query("SELECT username, result, detail FROM audit_logs WHERE action = 'CONSTANCIA_AVISO_MANUAL' AND entity_id = $1", [a.code]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].username, 'qa_recepcion');
  assert.equal(rows[0].result, 'EXITO');
  assert.equal(rows[0].detail.canal, 'WHATSAPP_MANUAL');
  assert.equal(rows[0].detail.entregaConfirmada, false);
  assert.equal(rows[0].detail.autorizacion, 'REGISTRADA');

  // Una sola constancia por cambio de horario…
  const repetida = await constancia(a);
  assert.equal(repetida.status, 409);
  assert.match(repetida.body.error, /Ya se dejó constancia/);
  // …y un nuevo cambio de horario vuelve a pedir el aviso.
  await reprogramarPersonal(a, '10:30');
  const nuevo = (await detalle(a)).manualNotice;
  assert.equal(nuevo.eligible, true);
  expect(await constancia(a, coord), 200);
});

test('10. permisos de la constancia: solo quien gestiona solicitudes; sin sesión no; el rol Profesional y Consulta no', async () => {
  const a = await solicitud({ verificada: true });
  await reprogramarPersonal(a);
  assert.equal((await api(`/staff/appointments/${a.id}/manual-notice`, { method: 'POST', body: {} })).status, 401);
  assert.equal((await constancia(a, consulta)).status, 403);
  assert.equal((await constancia(a, profesional)).status, 403);
  assert.equal((await detalle(a)).manualNotice.eligible, true, 'los intentos denegados no registraron nada');
  expect(await constancia(a, recepcion), 200);
  const { rows: denegados } = await pool.query("SELECT username FROM audit_logs WHERE action = 'ACCESO_DENEGADO' AND detail->>'path' LIKE $1", [`%${a.id}/manual-notice`]);
  assert.ok(denegados.length >= 2, 'los accesos denegados quedan en la bitácora');
});

test('una solicitud cancelada ya no ofrece el aviso del cambio de horario', async () => {
  const a = await solicitud({ verificada: true });
  await reprogramarPersonal(a);
  expect(await api(`/staff/appointments/${a.id}/cancel`, { method: 'POST', cookie: recepcion, body: { reason: 'Prueba del aviso manual' } }), 200);
  const n = (await detalle(a)).manualNotice;
  assert.equal(n.eligible, false);
  assert.equal(n.reason, 'ESTADO');
  assert.equal((await constancia(a)).status, 409);
  assert.ok(config.consentVersion >= 'borrador-2026-11b');
});
