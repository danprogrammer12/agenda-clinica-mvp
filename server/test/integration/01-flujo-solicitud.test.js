// PRIORIDAD ABSOLUTA DEL PROYECTO:
// formulario del paciente → registro en base de datos → solicitud PENDIENTE →
// calendario administrativo → gestión por el personal autorizado.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, appointmentId, day, expect, fixture, login, patient, pool, request, slotsFor, start, stop, verifiedRequest } from './helpers.js';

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

test('el catálogo público solo ofrece lo configurado en el panel', async () => {
  const services = expect(await api('/catalog/services?bookable=true'), 200);
  assert.ok(services.some((s) => s.id === fx.service.id), 'el servicio con profesional y horario debe poder solicitarse');
  const sites = expect(await api(`/catalog/sites?specialtyId=${fx.service.id}`), 200);
  assert.deepEqual(sites.map((s) => s.id), [fx.site.id]);
  const pros = expect(await api(`/catalog/professionals?specialtyId=${fx.service.id}&siteId=${fx.site.id}`), 200);
  assert.deepEqual(pros.map((p) => p.id), [fx.professional.id]);
});

test('la solicitud del paciente queda PENDIENTE, aparece en el calendario y NO se confirma sola', async () => {
  const date = day(3);
  const slots = await slotsFor(fx, date);
  assert.equal(slots.length, 8, '08:00–12:00 en turnos de 30 minutos');
  const person = patient({ contactConsent: true });

  // Pasos 1–7: el paciente verifica su teléfono con el código (OTP) y envía el formulario.
  // (Desde la migración 005 la autorización solo se registra con verificación; ver 06-verificacion-otp.)
  const sent = expect(await verifiedRequest(fx, date, '09:00', person), 201);
  assert.equal(sent.verification, 'OTP_TITULAR');
  assert.match(sent.code, /^SOL-\d{6}$/);
  assert.equal(sent.status, 'PENDIENTE');
  assert.equal(sent.siteName, fx.site.name);
  assert.equal(sent.professionalName, fx.professional.fullName);
  assert.ok(sent.receivedAt, 'debe registrar fecha y hora de recepción');
  assert.equal(sent.id, undefined, 'el id interno no se expone al portal');
  const id = await appointmentId(sent.code);

  // Registro persistente: estado, historial, consentimientos y notificación sin envío.
  const { rows: [row] } = await pool.query('SELECT status, channel, assigned_to, site_id FROM appointments WHERE id = $1', [id]);
  assert.deepEqual(row, { status: 'PENDIENTE', channel: 'PORTAL', assigned_to: null, site_id: fx.site.id });
  const { rows: consents } = await pool.query(
    `SELECT consent_type, granted, channel, (phone_verification_id IS NOT NULL) AS evidence
       FROM consent_records WHERE appointment_id = $1 ORDER BY consent_type`, [id],
  );
  assert.deepEqual(consents, [
    { consent_type: 'CONTACTO_NOTIFICACIONES', granted: true, channel: 'PORTAL', evidence: true },
    { consent_type: 'TRATAMIENTO_DATOS', granted: true, channel: 'PORTAL', evidence: true },
  ]);
  const { rows: outbox } = await pool.query(
    'SELECT event_type, channel, recipient, status, sent_at, provider_message_id FROM communications WHERE appointment_id = $1', [id],
  );
  assert.deepEqual(outbox, [{
    event_type: 'SOLICITUD_RECIBIDA', channel: 'WHATSAPP', recipient: `+57${person.phone}`, status: 'SIN_CANAL', sent_at: null, provider_message_id: null,
  }], 'sin canal configurado no se envía ni se simula nada');

  // Paso 8: aparece automáticamente en el calendario administrativo, como pendiente.
  const calendar = expect(await api(`/staff/calendar?from=${date}&to=${day(4)}&siteId=${fx.site.id}`, { cookie: recepcion }), 200);
  const event = calendar.find((e) => e.code === sent.code);
  assert.ok(event, 'la solicitud debe aparecer en el calendario');
  assert.equal(event.status, 'PENDIENTE');
  const dash = expect(await api('/staff/dashboard', { cookie: recepcion }), 200);
  assert.ok(dash.counts.PENDIENTE >= 1);
  assert.ok(dash.received.today >= 1);
  assert.ok(dash.byService.some((s) => s.id === fx.service.id));

  // El paciente consulta el estado con código + documento (mecanismo seguro): sigue pendiente.
  expect(await api('/public/requests/lookup', { method: 'POST', body: { code: sent.code, documentNumber: '00000' } }), 404);
  const lookup = expect(await api('/public/requests/lookup', { method: 'POST', body: { code: sent.code, documentNumber: person.documentNumber } }), 200);
  assert.equal(lookup.status, 'PENDIENTE');
  assert.equal(lookup.patientName, 'Paciente D. P.');
  assert.equal(lookup.site, fx.site.name);

  // Pasos 9–10: el personal revisa y aprueba. Solo entonces es una cita confirmada.
  const detail = expect(await api(`/staff/appointments/${id}`, { cookie: recepcion }), 200);
  assert.deepEqual(detail.history.map((h) => [h.action, h.username]), [['CREAR', null]]);
  assert.ok(detail.allowedActions.includes('CONFIRMAR'));
  const confirmed = expect(await api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: recepcion, body: { note: 'Confirmada con el paciente' } }), 200);
  assert.equal(confirmed.status, 'CONFIRMADA');
  assert.deepEqual(confirmed.history.map((h) => [h.action, h.username]), [['CREAR', null], ['CONFIRMAR', 'qa_recepcion']]);
  assert.equal(confirmed.assignedUsername, 'qa_recepcion');

  // Paso 11: el paciente ve el nuevo estado.
  assert.equal(expect(await api('/public/requests/lookup', { method: 'POST', body: { code: sent.code, documentNumber: person.documentNumber } }), 200).status, 'CONFIRMADA');
  const after = expect(await api(`/staff/calendar?from=${date}&to=${day(4)}&professionalId=${fx.professional.id}`, { cookie: recepcion }), 200);
  assert.equal(after.find((e) => e.code === sent.code).status, 'CONFIRMADA');
});

test('validación del formulario en el servidor', async () => {
  const date = day(4);
  const bad = async (over, field) => {
    const res = await request(fx, date, '08:00', over);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    if (field) assert.ok(res.body.details?.some((d) => d.field === field), `debe señalar ${field}: ${JSON.stringify(res.body)}`);
  };
  await bad({ dataConsent: false }, 'dataConsent');
  // Los mensajes se muestran al paciente: deben llegar en español (zod 4 ignora la opción antigua errorMap).
  const consent = await request(fx, date, '08:00', { dataConsent: false });
  assert.equal(consent.body.details.find((d) => d.field === 'dataConsent').message, 'Debe aceptar el tratamiento de datos personales');
  await bad({ firstNames: '<script>alert(1)</script>' }, 'firstNames');
  await bad({ lastNames: '' }, 'lastNames');
  await bad({ phone: 'no-es-telefono' }, 'phone');
  await bad({ email: 'correo-invalido' }, 'email');
  await bad({ documentNumber: "1' OR '1'='1" }, 'documentNumber');
  await bad({ documentType: 'XX' }, 'documentType');
  await bad({ time: '25:99' }, 'time');
  await bad({ specialtyId: 999_999_999 }); // servicio inexistente
  expect(await request(fx, day(-1), '08:00'), 400); // fecha pasada
  expect(await request(fx, day(400), '08:00'), 400); // fuera de la ventana de agendamiento
  expect(await request(fx, date, '07:00'), 409); // hora fuera del horario configurado
  // Nada de lo anterior dejó registros.
  const { rows } = await pool.query(
    'SELECT count(*)::int AS n FROM appointments WHERE specialty_id = $1 AND start_at >= $2::date AND start_at < $2::date + 2', [fx.service.id, date],
  );
  assert.equal(rows[0].n, 0);
});

test('el horario pendiente es una preferencia: no bloquea el turno; al confirmar se valida la disponibilidad', async () => {
  const date = day(5);
  const person = patient();
  const first = expect(await request(fx, date, '10:00', person), 201);

  // El mismo paciente, mismo servicio, mismo día (otra hora): duplicada.
  const dup = await request(fx, date, '11:00', person);
  assert.equal(dup.status, 409, JSON.stringify(dup.body));
  assert.match(dup.body.error, /solicitud activa/);

  // Otro paciente puede pedir el mismo horario mientras la primera siga pendiente: es solo una preferencia.
  const second = expect(await request(fx, date, '10:00'), 201);
  assert.ok((await slotsFor(fx, date)).some((s) => s.time === '10:00'), 'una solicitud pendiente no ocupa el turno');

  // El detalle advierte al personal que hay otra solicitud por el mismo horario.
  const firstId = await appointmentId(first.code);
  const secondId = await appointmentId(second.code);
  const detail = expect(await api(`/staff/appointments/${firstId}`, { cookie: recepcion }), 200);
  assert.ok(detail.slotStatus.competing.some((c) => c.code === second.code));
  assert.equal(detail.slotStatus.takenBy, null);

  // El asistente de gestión no modifica nada: tras consultarlo la solicitud sigue igual.
  const summary = expect(await api('/staff/assistant/summary', { cookie: recepcion }), 200);
  assert.equal(summary.readOnly, true);
  const { rows } = await pool.query('SELECT status FROM appointments WHERE code = $1', [first.code]);
  assert.equal(rows[0].status, 'PENDIENTE');

  // Se confirma la primera: ahora sí ocupa el turno.
  expect(await api(`/staff/appointments/${firstId}/confirm`, { method: 'POST', cookie: recepcion, body: {} }), 200);
  assert.ok(!(await slotsFor(fx, date)).some((s) => s.time === '10:00'), 'una cita confirmada ocupa el turno');
  expect(await request(fx, date, '10:00'), 409); // ya no se puede pedir

  // La segunda no se puede confirmar: el backend lo impide e indica la cita que ocupa el horario.
  const blocked = await api(`/staff/appointments/${secondId}/confirm`, { method: 'POST', cookie: recepcion, body: {} });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.match(blocked.body.error, new RegExp(first.code));
  const again = expect(await api(`/staff/appointments/${secondId}`, { cookie: recepcion }), 200);
  assert.equal(again.status, 'PENDIENTE', 'el intento fallido no cambia el estado');
  assert.equal(again.slotStatus.takenBy, first.code);

  // Alternativa: reprogramarla a otro horario libre y confirmarla.
  expect(await api(`/staff/appointments/${secondId}/reschedule`, {
    method: 'POST', cookie: recepcion, body: { date, time: '10:30', note: 'Horario ocupado; se ofrece alternativa' },
  }), 200);
  expect(await api(`/staff/appointments/${secondId}/confirm`, { method: 'POST', cookie: recepcion, body: {} }), 200);
});

test('confirmaciones simultáneas del mismo profesional y horario: solo una se confirma', async () => {
  const date = day(6);
  // Tres pacientes piden el mismo horario: las tres quedan registradas como preferencia.
  const sent = await Promise.all([request(fx, date, '08:30'), request(fx, date, '08:30'), request(fx, date, '08:30')]);
  assert.deepEqual(sent.map((r) => r.status), [201, 201, 201]);
  const ids = await Promise.all(sent.map((r) => appointmentId(r.body.code)));

  // El personal intenta confirmar las tres a la vez: el bloqueo del profesional las serializa.
  const results = await Promise.all(ids.map((id) => api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: recepcion, body: {} })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
  const { rows } = await pool.query(
    "SELECT count(*)::int AS n FROM appointments WHERE id = ANY($1) AND status = 'CONFIRMADA'", [ids],
  );
  assert.equal(rows[0].n, 1);
});

test('gestión administrativa: observación, reprogramación, cancelación y bitácora', async () => {
  const date = day(7);
  const sent = expect(await request(fx, date, '08:00'), 201);
  const id = await appointmentId(sent.code);
  const act = (path, body) => api(`/staff/appointments/${id}/${path}`, { method: 'POST', cookie: recepcion, body });

  const noted = expect(await act('notes', { note: 'Paciente prefiere la mañana' }), 200);
  assert.equal(noted.status, 'PENDIENTE', 'una observación no cambia el estado');
  assert.equal(noted.history.at(-1).action, 'OBSERVACION');

  expect(await act('confirm', {}), 200);
  expect(await act('attend', {}), 409); // la cita aún no ha ocurrido
  expect(await act('reject', { reason: 'No aplica' }), 409); // una confirmada no se rechaza: se cancela

  const moved = expect(await act('reschedule', { professionalId: fx.professional.id, date: day(8), time: '11:30', note: 'A solicitud del paciente' }), 200);
  assert.equal(moved.status, 'REPROGRAMADA');
  assert.equal(moved.siteId, fx.site.id);
  assert.ok(moved.history.at(-1).previousStartAt && moved.history.at(-1).newStartAt);
  assert.ok((await slotsFor(fx, date)).some((s) => s.time === '08:00'), 'el horario anterior queda libre');
  // Reprogramada = pendiente de reconfirmar: todavía no ocupa el nuevo turno.
  assert.ok((await slotsFor(fx, day(8))).some((s) => s.time === '11:30'));
  expect(await act('reschedule', { date: day(8), time: '11:30' }), 400); // misma fecha y hora

  expect(await act('confirm', { note: 'Reconfirmada' }), 200);
  assert.ok(!(await slotsFor(fx, day(8))).some((s) => s.time === '11:30'), 'al reconfirmar ocupa el nuevo turno');
  expect(await act('cancel', { reason: 'x' }), 400); // motivo obligatorio
  const cancelled = expect(await act('cancel', { reason: 'El paciente no puede asistir' }), 200);
  assert.equal(cancelled.status, 'CANCELADA');
  assert.equal(cancelled.cancelReason, 'El paciente no puede asistir');
  assert.deepEqual(cancelled.allowedActions, []);
  assert.ok((await slotsFor(fx, day(8))).some((s) => s.time === '11:30'), 'la cancelación libera el turno');
  expect(await act('confirm', {}), 409); // estado final

  // Historial: cada modificación con su autor.
  assert.deepEqual(cancelled.history.map((h) => h.action), ['CREAR', 'OBSERVACION', 'CONFIRMAR', 'REPROGRAMAR', 'CONFIRMAR', 'CANCELAR']);
  assert.ok(cancelled.history.slice(1).every((h) => h.username === 'qa_recepcion'));

  expect(await api(`/staff/appointments/${id}`, { cookie: recepcion }), 200); // la consulta del detalle también se audita

  // Bitácora de auditoría (solo quien tiene audit:read).
  const logs = expect(await api(`/admin/audit-logs?q=${sent.code}`, { cookie: admin }), 200);
  const actions = logs.items.map((l) => l.action);
  for (const a of ['CREAR_SOLICITUD', 'OBSERVACION', 'CONFIRMAR', 'REPROGRAMAR', 'CANCELAR', 'VER_DETALLE']) {
    assert.ok(actions.includes(a), `falta ${a} en auditoría`);
  }
  assert.ok(logs.items.filter((l) => l.action !== 'CREAR_SOLICITUD').every((l) => l.username === 'qa_recepcion'));
});

test('solicitar información adicional y rechazar', async () => {
  const date = day(9);
  const person = patient();
  const sent = expect(await request(fx, date, '09:30', person), 201);
  const id = await appointmentId(sent.code);
  const act = (path, body) => api(`/staff/appointments/${id}/${path}`, { method: 'POST', cookie: recepcion, body });

  expect(await act('request-info', {}), 400);
  const asked = expect(await act('request-info', { message: 'Por favor confirme su número de contacto' }), 200);
  assert.equal(asked.status, 'INFO_SOLICITADA');
  const lookup = expect(await api('/public/requests/lookup', { method: 'POST', body: { code: sent.code, documentNumber: person.documentNumber } }), 200);
  assert.equal(lookup.status, 'INFO_SOLICITADA');
  assert.equal(lookup.infoRequest, 'Por favor confirme su número de contacto');

  const rejected = expect(await act('reject', { reason: 'No fue posible contactar al paciente' }), 200);
  assert.equal(rejected.status, 'RECHAZADA');
  assert.ok((await slotsFor(fx, date)).some((s) => s.time === '09:30'), 'el rechazo libera el turno');
  const final = expect(await api('/public/requests/lookup', { method: 'POST', body: { code: sent.code, documentNumber: person.documentNumber } }), 200);
  assert.equal(final.status, 'RECHAZADA');
  assert.equal(final.infoRequest, null);
});

test('una cita confirmada que ya ocurrió se puede marcar como atendida', async () => {
  const sent = expect(await request(fx, day(10), '08:00'), 201);
  const id = await appointmentId(sent.code);
  expect(await api(`/staff/appointments/${id}/attend`, { method: 'POST', cookie: recepcion }), 409); // pendiente: no se atiende
  expect(await api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: recepcion }), 200);
  // Solo para la prueba: se mueve la cita al pasado directamente en la base de datos.
  await pool.query("UPDATE appointments SET start_at = now() - interval '2 hours', end_at = now() - interval '90 minutes' WHERE id = $1", [id]);
  const attended = expect(await api(`/staff/appointments/${id}/attend`, { method: 'POST', cookie: recepcion, body: { note: 'Asistió' } }), 200);
  assert.equal(attended.status, 'ATENDIDA');
  assert.deepEqual(attended.allowedActions, []);
});

test('una solicitud con fecha vencida no se puede confirmar sin reprogramar', async () => {
  const sent = expect(await request(fx, day(11), '08:00'), 201);
  const id = await appointmentId(sent.code);
  await pool.query("UPDATE appointments SET start_at = now() - interval '2 hours', end_at = now() - interval '90 minutes' WHERE id = $1", [id]);
  const res = await api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: recepcion });
  assert.equal(res.status, 409);
  const summary = expect(await api('/staff/assistant/summary', { cookie: recepcion }), 200);
  assert.ok(summary.findings.find((f) => f.key === 'fecha_vencida')?.items.some((i) => i.code === sent.code));
});
