// Pacientes (sin duplicados, datos protegidos), citas creadas por el personal y enlace privado del paciente.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, appointmentId, day, expect, fixture, login, patient, pool, request, slotsFor, start, stop, verifiedRequest } from './helpers.js';

let admin;
let recepcion;
let fx;
let second; // otro servicio con el mismo profesional y sede

before(async () => {
  await start();
  admin = await login('admin');
  recepcion = await login('recepcion');
  fx = await fixture(admin);
  const service = expect(await api('/staff/catalog/services', {
    method: 'POST', cookie: admin, body: { name: `Servicio QA motivo ${Date.now()}`, slotMinutes: 30, requiresReason: true },
  }), 201);
  expect(await api(`/staff/catalog/professionals/${fx.professional.id}`, {
    method: 'PATCH', cookie: admin, body: { serviceIds: [fx.service.id, service.id] },
  }), 200);
  second = { ...fx, service };
});
after(stop);

test('un paciente no se duplica y el portal no altera el registro de un paciente existente', async () => {
  // Apellido único (solo letras) para poder buscar a este paciente por nombre sin ambigüedad.
  const lastNames = `Unico ${Array.from({ length: 10 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('')}`;
  const person = patient({ lastNames, phone: '3001110000', email: 'original.qa@ejemplo.test' });
  // La primera solicitud la envía el titular con su teléfono verificado (OTP): queda como su teléfono registrado.
  const first = expect(await verifiedRequest(fx, day(3), '08:00', person), 201);

  // Segunda solicitud con el mismo documento pero otro teléfono y otro nombre (posible tercero), sin verificar.
  const again = { ...person, firstNames: 'Otro', lastNames: 'Nombre', phone: '3009998888', email: 'cambiado.qa@ejemplo.test' };
  const secondReq = expect(await request(second, day(4), '08:00', { ...again, reason: 'Control' }), 201);

  const { rows } = await pool.query(
    'SELECT id, full_name, phone, email FROM patients WHERE document_type = $1 AND document_number = $2',
    [person.documentType, person.documentNumber],
  );
  assert.equal(rows.length, 1, 'un solo registro por documento');
  assert.deepEqual(
    { full_name: rows[0].full_name, phone: rows[0].phone, email: rows[0].email },
    { full_name: `Paciente ${lastNames}`, phone: '3001110000', email: 'original.qa@ejemplo.test' },
    'el portal público no sobrescribe los datos del paciente',
  );

  // El contacto digitado queda en la solicitud y el panel avisa de la diferencia.
  const detail = expect(await api(`/staff/appointments/${await appointmentId(secondReq.code)}`, { cookie: recepcion }), 200);
  assert.equal(detail.contactPhone, '3009998888');
  assert.equal(detail.contactName, 'Otro Nombre');
  assert.equal(detail.phone, '3001110000');
  assert.equal(detail.contactDiffers, true);
  const firstDetail = expect(await api(`/staff/appointments/${await appointmentId(first.code)}`, { cookie: recepcion }), 200);
  assert.equal(firstDetail.contactDiffers, false);

  // Gestión de pacientes: búsqueda, historial y consentimientos.
  const byDoc = expect(await api(`/staff/patients?q=${person.documentNumber}`, { cookie: recepcion }), 200);
  assert.equal(byDoc.total, 1);
  assert.equal(byDoc.items[0].requestCount, 2);
  const byName = expect(await api(`/staff/patients?q=${encodeURIComponent(lastNames)}`, { cookie: recepcion }), 200);
  assert.deepEqual(byName.items.map((p) => p.id), [rows[0].id]);
  const record = expect(await api(`/staff/patients/${rows[0].id}`, { cookie: recepcion }), 200);
  assert.deepEqual(record.appointments.map((a) => a.code).sort(), [first.code, secondReq.code].sort());
  // Solo la solicitud verificada registra autorización a nombre del paciente (antes de la 005 se registraban las dos).
  assert.equal(record.consents.filter((c) => c.consentType === 'TRATAMIENTO_DATOS' && c.granted).length, 1);

  // Actualización permitida: nombres y contacto. Queda auditada sin copiar los valores a la bitácora.
  const patch = (body) => api(`/staff/patients/${rows[0].id}`, { method: 'PATCH', cookie: recepcion, body });
  expect(await patch({ documentNumber: '123456' }), 400); // el documento no se edita desde aquí
  expect(await patch({ phone: 'abc' }), 400);
  expect(await patch({ firstNames: 'Solo' }), 400); // nombres y apellidos van juntos
  expect(await patch({ phone: '3005557777', firstNames: 'Paciente', lastNames: 'Actualizado' }), 200);
  const updated = expect(await api(`/staff/patients/${rows[0].id}`, { cookie: recepcion }), 200);
  assert.equal(updated.phone, '3005557777');
  assert.equal(updated.fullName, 'Paciente Actualizado');

  const { rows: logs } = await pool.query(
    "SELECT action, username, detail FROM audit_logs WHERE module = 'patients' AND entity_id = $1 ORDER BY id", [String(rows[0].id)],
  );
  assert.ok(logs.some((l) => l.action === 'VER_PACIENTE' && l.username === 'qa_recepcion'));
  const change = logs.find((l) => l.action === 'ACTUALIZAR_PACIENTE');
  assert.deepEqual(change.detail.campos.sort(), ['firstNames', 'lastNames', 'phone']);
  assert.ok(!JSON.stringify(change.detail).includes('3005557777'), 'la bitácora no guarda el dato personal');
});

test('límite de solicitudes activas del portal y motivo obligatorio', async () => {
  // El cupo del titular (3) cuenta sus solicitudes verificadas en su teléfono (ver 06-verificacion-otp).
  const person = patient();
  expect(await request(second, day(5), '09:00', person), 400); // este servicio exige motivo
  expect(await verifiedRequest(second, day(5), '09:00', person, { reason: 'Primera vez' }), 201);
  expect(await verifiedRequest(fx, day(5), '10:00', person), 201);
  expect(await verifiedRequest(fx, day(6), '10:00', person), 201);
  const fourth = await verifiedRequest(fx, day(7), '10:00', person);
  assert.equal(fourth.status, 409);
  assert.match(fourth.body.error, /máximo de solicitudes activas/);
});

test('el personal crea una cita para un paciente que llama: queda confirmada y a su nombre', async () => {
  // Cita creada por el personal SIN autorización de contacto: el aviso queda omitido (la prueba verifica justamente ese caso).
  const person = patient({ phone: '3002220000', contactConsent: false });
  const date = day(8);
  const body = { ...person, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time: '09:00' };

  expect(await api('/staff/appointments', { method: 'POST', body }), 401);
  expect(await api('/staff/appointments', { method: 'POST', cookie: recepcion, body: { ...body, dataConsent: false } }), 400);
  assert.equal(expect(await api(`/staff/patients/lookup?documentType=CC&documentNumber=${person.documentNumber}`, { cookie: recepcion }), 200).found, false);

  const created = expect(await api('/staff/appointments', { method: 'POST', cookie: recepcion, body: { ...body, note: 'Llamó a la Clínica' } }), 201);
  assert.equal(created.status, 'CONFIRMADA');
  const detail = expect(await api(`/staff/appointments/${created.id}`, { cookie: recepcion }), 200);
  assert.equal(detail.channel, 'ADMISIONES');
  assert.equal(detail.assignedUsername, 'qa_recepcion');
  assert.deepEqual(detail.history.map((h) => [h.action, h.username, h.note]), [['CREAR', 'qa_recepcion', 'Llamó a la Clínica']]);
  // Este paciente no autorizó el contacto: el evento queda registrado como OMITIDO (con el motivo), no se envía nada.
  assert.deepEqual(detail.notifications.map((n) => [n.eventType, n.status]), [['CITA_CONFIRMADA', 'OMITIDO']]);
  assert.match(detail.notifications[0].error, /autorización de contacto/);
  expect(await api('/staff/appointments', { method: 'POST', cookie: recepcion, body: { ...body, documentNumber: patient().documentNumber } }), 409); // turno ocupado

  // confirmNow=false → queda en gestión; y aquí el personal SÍ actualiza el registro del paciente.
  const pending = expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion, body: { ...body, time: '10:00', phone: '3002229999', confirmNow: false },
  }), 201);
  assert.equal(pending.status, 'EN_GESTION');
  const found = expect(await api(`/staff/patients/lookup?documentType=CC&documentNumber=${person.documentNumber}`, { cookie: recepcion }), 200);
  assert.equal(found.found, true);
  assert.equal(found.patient.phone, '3002229999');
  assert.equal(found.patient.activeAppointments, 2);

  // Posibles duplicados visibles en el detalle y en el asistente.
  const dup = expect(await api(`/staff/appointments/${pending.id}`, { cookie: recepcion }), 200);
  assert.deepEqual(dup.possibleDuplicates.map((d) => d.code), [created.code]);
  const summary = expect(await api('/staff/assistant/summary', { cookie: recepcion }), 200);
  assert.ok(summary.findings.find((f) => f.key === 'posibles_duplicados')?.items.some((i) => i.code === pending.code));

  // Registro manual en SaludSystem12 (sin integración): solo deja constancia.
  expect(await api(`/staff/appointments/${pending.id}/register-saludsystem12`, { method: 'POST', cookie: recepcion }), 409); // sin confirmar
  const reg = expect(await api(`/staff/appointments/${created.id}/register-saludsystem12`, { method: 'POST', cookie: recepcion, body: { externalRef: 'SS12-QA-1' } }), 200);
  assert.equal(reg.status, 'REGISTRADA_EN_SALUDSYSTEM12');
  assert.equal(reg.saludsystemRef, 'SS12-QA-1');
});

test('enlace privado: el paciente ve, reprograma y cancela su solicitud sin poder confirmarla', async () => {
  const person = patient();
  const date = day(9);
  const sent = expect(await request(fx, date, '08:00', person), 201);
  assert.match(sent.managePath, /^\/cita\/[A-Za-z0-9_-]{43}$/);
  const auth = { token: sent.managePath.split('/').pop(), documentNumber: person.documentNumber };
  const manage = (action, body) => api(`/public/manage/${action}`, { method: 'POST', body });

  // El token solo existe como hash en la base de datos.
  const { rows: links } = await pool.query('SELECT token_hash FROM appointment_access_links WHERE appointment_id = $1', [await appointmentId(sent.code)]);
  assert.match(links[0].token_hash, /^[0-9a-f]{64}$/);
  assert.notEqual(links[0].token_hash, auth.token);

  // Documento equivocado o token inexistente: mismo 404.
  expect(await manage('view', { ...auth, documentNumber: '11223344' }), 404);
  expect(await manage('view', { ...auth, token: 'x'.repeat(43) }), 404);
  const view = expect(await manage('view', auth), 200);
  assert.equal(view.code, sent.code);
  assert.equal(view.status, 'PENDIENTE');
  assert.equal(view.site, fx.site.name);
  assert.equal(view.canCancel && view.canReschedule, true);

  // Reprogramar una solicitud pendiente: cambia de hora y SIGUE pendiente.
  const moved = expect(await manage('reschedule', { ...auth, professionalId: fx.professional.id, date, time: '11:00' }), 200);
  assert.equal(moved.status, 'PENDIENTE');
  assert.equal(moved.time, '11:00');
  assert.ok((await slotsFor(fx, date)).some((s) => s.time === '08:00'));

  // Si ya estaba confirmada, al moverla queda REPROGRAMADA (requiere reconfirmación del personal).
  const id = await appointmentId(sent.code);
  expect(await api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: recepcion }), 200);
  assert.equal(expect(await manage('reschedule', { ...auth, date, time: '10:00' }), 200).status, 'REPROGRAMADA');
  const detail = expect(await api(`/staff/appointments/${id}`, { cookie: recepcion }), 200);
  assert.equal(detail.history.at(-1).action, 'REPROGRAMAR');
  assert.equal(detail.history.at(-1).username, null, 'la acción queda registrada como hecha por el paciente');
  assert.ok(detail.patientLink?.lastUsedAt);

  // El personal regenera el enlace: el anterior deja de funcionar.
  const regen = expect(await api(`/staff/appointments/${id}/patient-link`, { method: 'POST', cookie: recepcion }), 200);
  expect(await manage('view', auth), 404);
  const auth2 = { token: regen.path.split('/').pop(), documentNumber: person.documentNumber };

  expect(await manage('cancel', { ...auth2, reason: 'x' }), 400);
  const cancelled = expect(await manage('cancel', { ...auth2, reason: 'Ya no puedo asistir' }), 200);
  assert.equal(cancelled.status, 'CANCELADA');
  assert.equal(cancelled.canCancel, false);
  expect(await manage('cancel', { ...auth2, reason: 'Otra vez' }), 409);
  expect(await manage('reschedule', { ...auth2, date, time: '09:00' }), 409);
  const after = expect(await api(`/staff/appointments/${id}`, { cookie: recepcion }), 200);
  assert.equal(after.cancelReason, 'Cancelada por el paciente: Ya no puedo asistir');
});
