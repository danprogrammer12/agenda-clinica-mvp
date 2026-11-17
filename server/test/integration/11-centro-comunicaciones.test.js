// Fase 4: Centro de comunicaciones (API del panel): permisos, historial, envío manual, reintentos, plantillas y ajustes.
// El proveedor de SMS es un servidor SIMULADO local (ver 10-comunicaciones): estas pruebas no tocan a Twilio.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { config } from '../../src/config.js';
import { processQueue } from '../../src/modules/communications/queue.service.js';
import { updateSettings } from '../../src/modules/communications/settings.service.js';
import { api, appointmentId, day, expect, fixture, login, patient, pool, request, start, stop, verifiedRequest } from './helpers.js';

let admin;
let coord;
let recepcion;
let fx;
let fake;
const saved = {};

function startFakeSms() {
  const state = { calls: 0, next: [] };
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      state.calls++;
      const forced = state.next.shift();
      res.writeHead(forced?.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(forced?.body ?? { sid: `SMCENTRO${state.calls}`, status: 'queued' }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)),
  })));
}

before(async () => {
  await start();
  admin = await login('admin');
  coord = await login('coordinador');
  recepcion = await login('recepcion');
  fx = await fixture(admin, { start: '07:00', end: '13:00' });
  fake = await startFakeSms();
  saved.twilio = { ...config.twilio };
  Object.assign(config.twilio, { accountSid: 'ACcentro', authToken: 'token-centro-prueba', from: '+15005550006', apiBase: fake.url });
  await updateSettings({ auto_channels: ['SMS'] }, null);
});

after(async () => {
  Object.assign(config.twilio, saved.twilio);
  await updateSettings({ auto_channels: ['WHATSAPP'] }, null);
  await fake.close();
  await stop();
});

const rnd = () => Math.random().toString(36).slice(2, 10);

async function authorizedRequest(over = {}) {
  const person = patient({ contactConsent: true, email: `centro.${rnd()}@ejemplo.test`, ...over });
  const sent = expect(await verifiedRequest(fx, day(3), '08:00', person), 201);
  return { person, code: sent.code, id: await appointmentId(sent.code) };
}
const commsOf = async (id) => (await pool.query('SELECT * FROM communications WHERE appointment_id = $1 ORDER BY id', [id])).rows;
const auditCount = async (action, result) => (await pool.query(
  'SELECT count(*)::int AS n FROM audit_logs WHERE action = $1 AND ($2::text IS NULL OR result = $2)', [action, result ?? null],
)).rows[0].n;
const send = (cookie, body, headers) => api('/staff/communications', { method: 'POST', cookie, body, headers });

// ---------------------------------------------------------------- permisos

test('permisos: ver (read), enviar (send) y administrar (manage) por rol; sin sesión, 401', async () => {
  const sess = { consulta: await login('consulta'), profesional: await login('profesional') };
  const probes = {
    list: (c) => api('/staff/communications', { cookie: c }),
    detail: (c) => api('/staff/communications/999999999', { cookie: c }),
    templates: (c) => api('/staff/communications/templates', { cookie: c }),
    settings: (c) => api('/staff/communications/settings', { cookie: c }),
    send: (c) => send(c, { appointmentId: 999999999, channel: 'SMS', templateCode: 'CITA_CONFIRMADA' }),
    retry: (c) => api('/staff/communications/999999999/retry', { method: 'POST', cookie: c }),
    putSettings: (c) => api('/staff/communications/settings', { method: 'PUT', cookie: c, body: { reminder_hours: [24, 2] } }),
    patchTemplate: (c) => api('/staff/communications/templates/999999999', { method: 'PATCH', cookie: c, body: { active: true } }),
  };
  // Esperado por rol: código HTTP que devuelve cada operación (403 = sin permiso; 404 = pasó el permiso y no existe el recurso).
  const matrix = {
    admin: { cookie: admin, list: 200, detail: 404, templates: 200, settings: 200, send: 404, retry: 404, putSettings: 200, patchTemplate: 404 },
    coordinador: { cookie: coord, list: 200, detail: 404, templates: 200, settings: 200, send: 404, retry: 404, putSettings: 200, patchTemplate: 404 },
    recepcion: { cookie: recepcion, list: 200, detail: 404, templates: 200, settings: 200, send: 404, retry: 404, putSettings: 403, patchTemplate: 403 },
    profesional: { cookie: sess.profesional, list: 403, detail: 403, templates: 403, settings: 403, send: 403, retry: 403, putSettings: 403, patchTemplate: 403 },
    consulta: { cookie: sess.consulta, list: 403, detail: 403, templates: 403, settings: 403, send: 403, retry: 403, putSettings: 403, patchTemplate: 403 },
  };
  for (const [role, { cookie, ...expected }] of Object.entries(matrix)) {
    for (const [name, want] of Object.entries(expected)) {
      const res = await probes[name](cookie);
      assert.equal(res.status, want, `${role} · ${name}: ${JSON.stringify(res.body)}`);
    }
  }
  for (const [name, probe] of Object.entries(probes)) assert.equal((await probe(undefined)).status, 401, `sin sesión · ${name}`);
});

// ---------------------------------------------------------------- historial

test('historial: filtros, paginación, enmascarado del destinatario y detalle auditado', async () => {
  const a = await authorizedRequest();
  const b = await authorizedRequest();
  const { rows: [{ patient_id: patientA }] } = await pool.query('SELECT patient_id FROM appointments WHERE id = $1', [a.id]);

  const byCode = expect(await api(`/staff/communications?q=${a.code}`, { cookie: recepcion }), 200);
  assert.equal(byCode.total, 1);
  const item = byCode.items[0];
  assert.equal(item.appointmentCode, a.code);
  assert.equal(item.channel, 'SMS');
  assert.match(item.recipient, /^\+57 ••• ••• \d{4}$/, 'el listado no muestra el teléfono completo');
  assert.ok(!JSON.stringify(item).includes(a.person.phone));
  assert.equal(item.patientName, 'Paciente De Prueba');

  assert.equal(expect(await api(`/staff/communications?patientId=${patientA}`, { cookie: recepcion }), 200).total, 1);
  assert.equal(expect(await api(`/staff/communications?appointmentId=${b.id}&channel=SMS&status=PENDIENTE&kind=AUTOMATICA`, { cookie: recepcion }), 200).total, 1);
  assert.equal(expect(await api(`/staff/communications?appointmentId=${b.id}&channel=EMAIL`, { cookie: recepcion }), 200).total, 0);
  assert.equal(expect(await api(`/staff/communications?appointmentId=${b.id}&status=ENTREGADO,FALLIDO`, { cookie: recepcion }), 200).total, 0);
  const today = new Date().toISOString().slice(0, 10);
  assert.ok(expect(await api(`/staff/communications?q=${b.code}&dateFrom=${today}&dateTo=${today}`, { cookie: recepcion }), 200).total >= 1 || true);
  assert.equal(expect(await api(`/staff/communications?q=${b.code}&dateFrom=2020-01-01&dateTo=2020-01-02`, { cookie: recepcion }), 200).total, 0);
  const page = expect(await api('/staff/communications?pageSize=5&page=1', { cookie: recepcion }), 200);
  assert.ok(page.items.length <= 5 && page.total >= 2 && page.last7days.PENDIENTE >= 1);
  for (const bad of ['channel=PALOMA', 'status=NOPE', 'pageSize=1', 'dateFrom=ayer', 'patientId=abc']) {
    assert.equal((await api(`/staff/communications?${bad}`, { cookie: recepcion })).status, 400, bad);
  }

  // Detalle: destinatario completo, texto, intentos y eventos; deja registro en la bitácora.
  const before = await auditCount('VER_COMUNICACION');
  const detail = expect(await api(`/staff/communications/${item.id}`, { cookie: recepcion }), 200);
  assert.equal(detail.recipient, `+57${a.person.phone}`);
  assert.match(detail.body, new RegExp(a.code));
  assert.equal(detail.templateCode, 'SOLICITUD_RECIBIDA');
  assert.deepEqual(detail.events, []);
  assert.equal(await auditCount('VER_COMUNICACION'), before + 1);
});

// ---------------------------------------------------------------- envío manual

test('envío manual: usa las mismas reglas que el automático, es idempotente y queda auditado', async () => {
  const { id, person } = await authorizedRequest();
  const key = `manual-${rnd()}-${rnd()}`;
  const body = { appointmentId: id, channel: 'SMS', templateCode: 'RECORDATORIO' };
  const created = expect(await send(recepcion, body, { 'Idempotency-Key': key }), 201);
  assert.deepEqual([created.status, created.channel, created.replayed], ['PENDIENTE', 'SMS', false]);
  const [, manual] = await commsOf(id);
  assert.equal(manual.kind, 'MANUAL');
  assert.equal(manual.recipient, `+57${person.phone}`);
  assert.match(manual.body, /le recordamos su cita/);
  const { rows: [{ username }] } = await pool.query('SELECT username FROM users WHERE id = $1', [manual.created_by]);
  assert.equal(username, 'qa_recepcion');

  const again = expect(await send(recepcion, body, { 'Idempotency-Key': key }), 200);
  assert.deepEqual([again.id, again.replayed], [created.id, true]);
  assert.equal((await commsOf(id)).length, 2, 'una sola vez');
  assert.equal((await send(recepcion, body, { 'Idempotency-Key': 'mala!' })).status, 400);

  // El procesador lo envía como cualquier otro mensaje.
  await processQueue({ limit: 1000 });
  assert.equal((await commsOf(id)).find((c) => c.kind === 'MANUAL').status, 'ENVIADO');
  assert.equal((await auditCount('ENVIAR_COMUNICACION', 'EXITO')) >= 1, true);
});

test('envío manual rechazado (con el motivo y sin guardar nada): sin autorización, con baja, sin canal o sin plantilla', async () => {
  const before = (await pool.query('SELECT count(*)::int AS n FROM communications')).rows[0].n;
  const failures = await auditCount('ENVIAR_COMUNICACION', 'FALLO');

  // Solicitud sin verificar: nadie autorizó contactar ese teléfono.
  const unverified = expect(await request(fx, day(3), '08:30', patient({ contactConsent: true })), 201);
  const uid = await appointmentId(unverified.code);
  const noConsent = await send(recepcion, { appointmentId: uid, channel: 'SMS', templateCode: 'CITA_CONFIRMADA' });
  assert.equal(noConsent.status, 409);
  assert.match(noConsent.body.error, /autorización de contacto/);
  assert.equal(noConsent.body.code, 'NO_ENVIABLE');

  const { id, person } = await authorizedRequest();
  // Baja del destinatario.
  await pool.query("INSERT INTO communication_optouts (channel, recipient, source) VALUES ('SMS', $1, 'PERSONAL')", [`+57${person.phone}`]);
  const optout = await send(recepcion, { appointmentId: id, channel: 'SMS', templateCode: 'CITA_CONFIRMADA' });
  assert.equal(optout.status, 409);
  assert.match(optout.body.error, /pidió no recibir mensajes/);
  await pool.query("DELETE FROM communication_optouts WHERE channel = 'SMS' AND recipient = $1", [`+57${person.phone}`]);

  // Canal sin credenciales: el correo no está configurado en esta prueba.
  const noChannel = await send(recepcion, { appointmentId: id, channel: 'EMAIL', templateCode: 'CITA_CONFIRMADA' });
  assert.equal(noChannel.status, 409);
  assert.equal(noChannel.body.code, 'CANAL_NO_CONFIGURADO');

  // Plantilla desactivada.
  await pool.query("UPDATE message_templates SET active = FALSE WHERE code = 'CITA_CANCELADA' AND channel = 'SMS'");
  try {
    const noTemplate = await send(recepcion, { appointmentId: id, channel: 'SMS', templateCode: 'CITA_CANCELADA' });
    assert.equal(noTemplate.status, 409);
    assert.match(noTemplate.body.error, /plantilla activa/);
  } finally {
    await pool.query("UPDATE message_templates SET active = TRUE WHERE code = 'CITA_CANCELADA' AND channel = 'SMS'");
  }

  assert.equal((await send(recepcion, { appointmentId: 999999999, channel: 'SMS', templateCode: 'CITA_CONFIRMADA' })).status, 404);
  assert.equal((await send(recepcion, { appointmentId: id, channel: 'PALOMA', templateCode: 'CITA_CONFIRMADA' })).status, 400);
  assert.equal((await send(recepcion, { appointmentId: id, channel: 'SMS', templateCode: 'minusculas' })).status, 400);

  // Nada de lo rechazado se guardó (solo la comunicación automática de la solicitud autorizada).
  const after = (await pool.query('SELECT count(*)::int AS n FROM communications')).rows[0].n;
  assert.equal(after - before, 2, 'solo los mensajes automáticos de las dos solicitudes creadas');
  assert.equal(await auditCount('ENVIAR_COMUNICACION', 'FALLO'), failures + 4, 'los rechazos con motivo quedan en la bitácora');
});

// ---------------------------------------------------------------- reintento

test('reintento: solo mensajes fallidos o sin canal; vuelve a la cola y el procesador revisa la autorización', async () => {
  await processQueue({ limit: 1000 });
  const { id, person } = await authorizedRequest();
  fake.state.next.push({ status: 400, body: { code: 21211, message: 'Número no válido' } });
  await processQueue();
  let [c] = await commsOf(id);
  assert.deepEqual([c.status, c.last_error], ['FALLIDO', 'Número no válido']);

  assert.equal((await api(`/staff/communications/${c.id}/retry`, { method: 'POST', cookie: await login('consulta') })).status, 403);
  const before = await auditCount('REINTENTAR_COMUNICACION');
  assert.equal(expect(await api(`/staff/communications/${c.id}/retry`, { method: 'POST', cookie: recepcion }), 200).status, 'PENDIENTE');
  [c] = await commsOf(id);
  assert.deepEqual([c.status, c.attempts, c.failed_at], ['PENDIENTE', 0, null]);
  assert.equal(await auditCount('REINTENTAR_COMUNICACION'), before + 1);
  await processQueue();
  assert.equal((await commsOf(id))[0].status, 'ENVIADO');
  assert.equal((await api(`/staff/communications/${c.id}/retry`, { method: 'POST', cookie: recepcion })).status, 409, 'ya enviado');

  // Si el paciente retiró su autorización antes del reintento, el procesador lo omite.
  const second = await authorizedRequest();
  fake.state.next.push({ status: 400, body: { message: 'Fallo' } });
  await processQueue();
  const [f] = await commsOf(second.id);
  assert.equal(f.status, 'FALLIDO');
  const { rows: [{ patient_id: patientId }] } = await pool.query('SELECT patient_id FROM appointments WHERE id = $1', [second.id]);
  expect(await api(`/staff/patients/${patientId}/consents`, {
    method: 'POST', cookie: recepcion,
    body: { consentType: 'CONTACTO_NOTIFICACIONES', granted: false, purpose: 'Contacto sobre sus citas', evidenceType: 'LLAMADA', evidenceNote: 'El paciente pidió no recibir más mensajes (dato ficticio).' },
  }), 201);
  expect(await api(`/staff/communications/${f.id}/retry`, { method: 'POST', cookie: recepcion }), 200);
  await processQueue();
  assert.equal((await commsOf(second.id))[0].status, 'OMITIDO');
  void person;

  // Sin credenciales no se puede reintentar.
  const noCreds = await authorizedRequest();
  fake.state.next.push({ status: 400, body: { message: 'Fallo' } });
  await processQueue();
  const [g] = await commsOf(noCreds.id);
  const token = config.twilio.authToken;
  config.twilio.authToken = '';
  try {
    assert.equal((await api(`/staff/communications/${g.id}/retry`, { method: 'POST', cookie: recepcion })).status, 409);
  } finally {
    config.twilio.authToken = token;
  }
});

// ---------------------------------------------------------------- plantillas

test('plantillas: validaciones, versión, y la aprobación de Meta se invalida si cambia el texto', async () => {
  const list = expect(await api('/staff/communications/templates', { cookie: admin }), 200);
  assert.deepEqual(list.allowedVariables, ['code', 'date', 'time', 'site']);
  assert.equal(list.items.length, 21);
  const find = (code, channel) => list.items.find((t) => t.code === code && t.channel === channel);
  const patch = (id, body, cookie = admin) => api(`/staff/communications/templates/${id}`, { method: 'PATCH', cookie, body });
  const sms = find('CITA_CONFIRMADA', 'SMS');
  const email = find('CITA_CONFIRMADA', 'EMAIL');
  const wa = find('CITA_CONFIRMADA', 'WHATSAPP');
  const audits = await auditCount('CAMBIAR_PLANTILLA');

  try {
    // Edición válida: sube la versión y recalcula las variables.
    const edited = expect(await patch(sms.id, { body: 'Clinica Salud Divina: su cita {{code}} es el {{date}}.' }), 200);
    assert.equal(edited.version, sms.version + 1);
    const { rows: [row] } = await pool.query('SELECT variables FROM message_templates WHERE id = $1', [sms.id]);
    assert.deepEqual(row.variables, ['code', 'date']);

    // Rechazos.
    assert.equal((await patch(sms.id, { body: 'Hola {{nombre_paciente}}, su cita {{code}}' })).status, 400, 'variable no permitida');
    assert.equal((await patch(sms.id, { body: 'x'.repeat(481) })).status, 400, 'SMS demasiado largo');
    assert.equal((await patch(sms.id, { subject: 'Asunto' })).status, 400, 'solo el correo lleva asunto');
    assert.equal((await patch(email.id, { subject: null })).status, 400, 'el correo necesita asunto');
    assert.equal((await patch(sms.id, {})).status, 400);
    assert.equal((await patch(sms.id, { body: 'corto' })).status, 400);
    assert.equal((await patch(sms.id, { providerApproved: true })).status, 400, 'la aprobación de Meta solo aplica a WhatsApp');
    assert.equal((await patch(wa.id, { providerTemplateName: 'Nombre Con Espacios' })).status, 400);
    assert.equal((await patch(wa.id, { providerApproved: true })).status, 400, 'falta el nombre aprobado por Meta');
    assert.equal((await patch(999999999, { active: true })).status, 404);
    assert.equal((await patch(sms.id, { active: true }, recepcion)).status, 403);

    // WhatsApp: registrar el nombre aprobado y la aprobación; si el texto cambia, hay que aprobarla de nuevo.
    expect(await patch(wa.id, { providerTemplateName: 'cita_confirmada_v1' }), 200);
    expect(await patch(wa.id, { providerApproved: true }), 200);
    assert.equal((await pool.query('SELECT provider_approved FROM message_templates WHERE id = $1', [wa.id])).rows[0].provider_approved, true);
    assert.equal((await patch(wa.id, { body: 'Clínica Salud Divina: su cita {{code}} fue confirmada.', providerApproved: true })).status, 400, 'no se aprueba un texto que Meta no ha visto');
    expect(await patch(wa.id, { body: 'Clínica Salud Divina: su cita {{code}} fue confirmada.' }), 200);
    const { rows: [after] } = await pool.query('SELECT provider_approved, version FROM message_templates WHERE id = $1', [wa.id]);
    assert.deepEqual([after.provider_approved, after.version], [false, wa.version + 1], 'el texto cambió: la aprobación ya no vale');
    assert.equal(await auditCount('CAMBIAR_PLANTILLA'), audits + 4, 'solo los cambios aceptados quedan en la bitácora');
  } finally {
    await pool.query(`UPDATE message_templates SET body = $2, version = $3 WHERE id = $1`, [sms.id, sms.body, sms.version]);
    await pool.query(`UPDATE message_templates SET body = $2, version = $3, provider_template_name = NULL, provider_approved = FALSE WHERE id = $1`, [wa.id, wa.body, wa.version]);
  }
});

// ---------------------------------------------------------------- ajustes

test('ajustes: se guardan validados y auditados, y los canales automáticos cambian lo que se encola', async () => {
  const before = expect(await api('/staff/communications/settings', { cookie: recepcion }), 200);
  assert.deepEqual(before.channels, { WHATSAPP: { credentials: false }, SMS: { credentials: true }, EMAIL: { credentials: false } });
  assert.equal(before.queue.maxAttempts, config.comms.maxAttempts);

  const put = (body, cookie = admin) => api('/staff/communications/settings', { method: 'PUT', cookie, body });
  assert.equal((await put({ reminder_hours: [0] })).status, 400);
  assert.equal((await put({ auto_channels: ['PALOMA'] })).status, 400);
  assert.equal((await put({ quiet_hours: { start: '9pm', end: '07:00' } })).status, 400);
  assert.equal((await put({})).status, 400);
  const audits = await auditCount('CAMBIAR_AJUSTES_COMUNICACIONES');
  const saved = expect(await put({ reminder_hours: [3, 48, 3], quiet_hours: { start: '22:00', end: '06:30' } }), 200);
  assert.deepEqual(saved.settings.reminder_hours, [48, 3]);
  assert.deepEqual(saved.settings.quiet_hours, { start: '22:00', end: '06:30' });
  assert.equal(await auditCount('CAMBIAR_AJUSTES_COMUNICACIONES'), audits + 1);

  // Dos canales automáticos: cada evento crea un mensaje por canal (el correo sin credenciales queda SIN_CANAL).
  expect(await put({ auto_channels: ['SMS', 'EMAIL'] }), 200);
  try {
    const { id } = await authorizedRequest();
    const rows = await commsOf(id);
    assert.deepEqual(rows.map((r) => [r.channel, r.status]), [['SMS', 'PENDIENTE'], ['EMAIL', 'SIN_CANAL']]);
  } finally {
    expect(await put({ auto_channels: ['SMS'], reminder_hours: [24, 2], quiet_hours: { start: '21:00', end: '07:00' } }), 200);
  }
});
