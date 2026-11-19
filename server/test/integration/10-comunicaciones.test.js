// Fase 3: cola de comunicaciones, adaptadores, reintentos, webhooks con firma, recordatorios y consentimiento.
//
// IMPORTANTE: los proveedores son SERVIDORES SIMULADOS locales que registran cada petición. Estas son pruebas de
// CONTRATO (qué enviamos y cómo interpretamos las respuestas según la documentación de cada API); NO prueban la
// conexión con Meta, Twilio ni Resend. Esa prueba exige cuentas reales (docs/INTEGRACIONES.md).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { config } from '../../src/config.js';
import { withTransaction } from '../../src/db/pool.js';
import { probeAll } from '../../src/modules/communications/probe.js';
import { reconcile } from '../../src/modules/communications/delivery.service.js';
import { enqueueEvent, processQueue, scheduleReminders } from '../../src/modules/communications/queue.service.js';
import { updateSettings } from '../../src/modules/communications/settings.service.js';
import { svixSign, twilioSignature } from '../../src/modules/communications/signatures.js';
import {
  api, apiBaseUrl, appointmentId, day, expect, fixture, login, patient, pool, request, start, stop, verifiedRequest,
} from './helpers.js';

let admin;
let recepcion;
let fx;
let fake;
const original = {};

// ---------------------------------------------------------------- proveedores simulados

function startFake() {
  const calls = [];
  const queues = { meta: [], twilio: [], resend: [] };
  let seq = 0;
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      if (req.method === 'GET') {
        // Consultas de solo lectura de la prueba de conexión.
        calls.push({ route: 'probe', method: 'GET', url: req.url, headers: req.headers, body: '' });
        const probe = req.url.startsWith('/' + 'v21.0/PHONEID?') ? { id: 'PHONEID', display_phone_number: '+57 300 000 0000', verified_name: 'Clínica (prueba)', quality_rating: 'GREEN' }
          : req.url === '/2010-04-01/Accounts/ACprueba.json' ? { sid: 'ACprueba', status: 'active', friendly_name: 'Cuenta de prueba' }
            : req.url === '/domains' ? { data: [{ name: 'ejemplo.test', status: 'verified' }] } : null;
        res.writeHead(probe ? 200 : 404, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(probe ?? {}));
      }
      const route = req.url.includes('/PHONEID/messages') ? 'meta' : req.url.includes('/Messages.json') ? 'twilio' : req.url === '/emails' ? 'resend' : null;
      calls.push({ route, method: req.method, url: req.url, headers: req.headers, body: data });
      if (!route) { res.writeHead(404); return res.end('{}'); }
      const next = queues[route].shift();
      const n = ++seq;
      const ok = { meta: { messages: [{ id: `wamid.FAKE${n}` }] }, twilio: { sid: `SMFAKE${n}`, status: 'queued' }, resend: { id: `re_FAKE${n}` } };
      const status = next?.status ?? 200;
      const body = next?.body ?? (status < 300 ? ok[route] : { message: 'error simulado' });
      res.writeHead(status, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(body));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    queue: (route, ...responses) => queues[route].push(...responses),
    reset() { calls.length = 0; for (const q of Object.values(queues)) q.length = 0; },
    count: (route) => calls.filter((c) => c.route === route).length,
    last: (route) => calls.filter((c) => c.route === route).at(-1),
    close: () => new Promise((r) => server.close(r)),
  })));
}

const SVIX_SECRET = `whsec_${Buffer.from('clave-secreta-svix-de-pruebas-01').toString('base64')}`;

before(async () => {
  await start();
  admin = await login('admin');
  recepcion = await login('recepcion');
  fx = await fixture(admin, { start: '07:00', end: '13:00' });
  fake = await startFake();
  original.whatsapp = { ...config.whatsapp };
  original.twilio = { ...config.twilio };
  original.resend = { ...config.resend };
  original.publicBaseUrl = config.publicBaseUrl;
  Object.assign(config.whatsapp, { phoneNumberId: 'PHONEID', accessToken: 'token-meta-prueba', apiBase: fake.url, appSecret: 'secreto-app-prueba', verifyToken: 'verif-token-123' });
  Object.assign(config.twilio, { accountSid: 'ACprueba', authToken: 'token-twilio-prueba', from: '+15005550006', apiBase: fake.url });
  Object.assign(config.resend, { apiKey: 're_clave_prueba', from: 'Clínica <citas@ejemplo.test>', apiBase: fake.url, webhookSecret: SVIX_SECRET });
  config.publicBaseUrl = apiBaseUrl();
  await updateSettings({ auto_channels: ['SMS'] }, null);
});

after(async () => {
  Object.assign(config.whatsapp, original.whatsapp);
  Object.assign(config.twilio, original.twilio);
  Object.assign(config.resend, original.resend);
  config.publicBaseUrl = original.publicBaseUrl;
  await updateSettings({ auto_channels: ['WHATSAPP'], reminder_hours: [24, 2] }, null);
  // Estado limpio para las demás pruebas: ninguna plantilla de WhatsApp queda «aprobada» con un nombre inventado.
  await pool.query("UPDATE message_templates SET provider_template_name = NULL, provider_approved = FALSE WHERE channel = 'WHATSAPP'");
  await fake.close();
  await stop();
});

const rnd = () => Math.random().toString(36).slice(2, 10);
const channels = (...list) => updateSettings({ auto_channels: list }, null);

/** Solicitud del portal con el teléfono verificado y la autorización de contacto: genera un mensaje en la cola. */
async function authorizedRequest(over = {}, { date = day(3), time = '08:00' } = {}) {
  const person = patient({ contactConsent: true, email: `qa.${rnd()}@ejemplo.test`, ...over });
  const sent = expect(await verifiedRequest(fx, date, time, person), 201);
  return { person, code: sent.code };
}
const commsOf = async (code) => (await pool.query(
  'SELECT * FROM communications WHERE appointment_id = (SELECT id FROM appointments WHERE code = $1) ORDER BY id', [code],
)).rows;
const drain = async () => { await processQueue({ limit: 1000 }); fake.reset(); };
const setDue = (id) => pool.query('UPDATE communications SET next_attempt_at = now() WHERE id = $1', [id]);

// ---------------------------------------------------------------- creación de mensajes

test('sin credenciales del canal el mensaje queda SIN_CANAL y no se llama a ningún proveedor', async () => {
  await drain();
  const saved = config.twilio.authToken;
  config.twilio.authToken = '';
  try {
    const { code } = await authorizedRequest();
    const [c] = await commsOf(code);
    assert.equal(c.status, 'SIN_CANAL');
    assert.match(c.last_error, /no se envió ningún mensaje/);
    await processQueue();
    assert.equal((await commsOf(code))[0].status, 'SIN_CANAL', 'el procesador no lo toca');
    assert.equal(fake.calls.length, 0);
  } finally {
    config.twilio.authToken = saved;
  }
});

test('el mensaje guarda destinatario, plantilla, texto exacto y solo lo indispensable (sin datos clínicos)', async () => {
  await drain();
  const { person, code } = await authorizedRequest();
  const [c] = await commsOf(code);
  assert.equal(c.channel, 'SMS');
  assert.equal(c.status, 'PENDIENTE');
  assert.equal(c.recipient, `+57${person.phone}`);
  assert.equal(c.template_code, 'SOLICITUD_RECIBIDA');
  assert.equal(c.template_version, 1);
  assert.match(c.body, new RegExp(`solicitud ${code}`));
  assert.ok(!c.body.includes(person.documentNumber) && !c.body.includes(person.firstNames), 'sin documento ni nombre');
  assert.deepEqual(Object.keys(c.variables).sort(), ['code', 'date', 'site', 'time']);
  assert.equal(c.max_attempts, config.comms.maxAttempts);
  assert.ok(c.idempotency_key.startsWith('EV:SOLICITUD_RECIBIDA:'));
});

// ---------------------------------------------------------------- envío por SMS (Twilio)

test('SMS: se envía con el contrato de Twilio y solo entonces queda ENVIADO con el id del proveedor', async () => {
  await drain();
  const { person, code } = await authorizedRequest();
  const summary = await processQueue();
  assert.equal(summary.sent, 1);
  const call = fake.last('twilio');
  assert.equal(call.method, 'POST');
  assert.equal(call.url, '/2010-04-01/Accounts/ACprueba/Messages.json');
  assert.equal(call.headers.authorization, `Basic ${Buffer.from('ACprueba:token-twilio-prueba').toString('base64')}`);
  assert.match(call.headers['content-type'], /application\/x-www-form-urlencoded/);
  const form = Object.fromEntries(new URLSearchParams(call.body));
  assert.equal(form.To, `+57${person.phone}`);
  assert.equal(form.From, '+15005550006');
  assert.match(form.Body, new RegExp(code));
  assert.equal(form.StatusCallback, `${apiBaseUrl()}/api/webhooks/twilio`);

  const [c] = await commsOf(code);
  assert.equal(c.status, 'ENVIADO');
  assert.match(c.provider_message_id, /^SMFAKE/);
  assert.equal(c.provider, 'twilio');
  assert.equal(c.attempts, 1);
  assert.ok(c.sent_at);
  assert.equal(c.delivered_at, null, 'ENVIADO no es ENTREGADO: eso lo informa el webhook');
  assert.ok(!JSON.stringify(c).includes('token-twilio-prueba'), 'ninguna credencial queda guardada');
});

test('reintentos: un fallo temporal espera y reintenta; uno definitivo no; agotados los intentos queda FALLIDO', async () => {
  await drain();
  // 500 y luego éxito.
  const a = await authorizedRequest();
  fake.queue('twilio', { status: 500, body: { message: 'servicio no disponible' } }, { status: 200 });
  assert.equal((await processQueue()).retried, 1);
  let [c] = await commsOf(a.code);
  assert.equal(c.status, 'REINTENTO');
  assert.equal(c.attempts, 1);
  assert.equal(c.last_error, 'servicio no disponible');
  const waitS = (new Date(c.next_attempt_at).getTime() - Date.now()) / 1000;
  assert.ok(waitS > 50 && waitS <= 61, `espera de ~60 s, fue ${waitS}`);
  assert.equal((await processQueue()).processed, 0, 'todavía no toca');
  await setDue(c.id);
  assert.equal((await processQueue()).sent, 1);
  [c] = await commsOf(a.code);
  assert.deepEqual([c.status, c.attempts, c.last_error], ['ENVIADO', 2, null]);

  // 400: definitivo, sin reintentos.
  const b = await authorizedRequest();
  fake.queue('twilio', { status: 400, body: { code: 21211, message: 'Número no válido' } });
  assert.equal((await processQueue()).failed, 1);
  const [cb] = await commsOf(b.code);
  assert.deepEqual([cb.status, cb.attempts, cb.last_error], ['FALLIDO', 1, 'Número no válido']);
  assert.ok(cb.failed_at);
  assert.equal(fake.count('twilio'), 3);

  // 429 y 5xx repetidos: se agotan los intentos.
  const d = await authorizedRequest();
  fake.queue('twilio', ...Array.from({ length: config.comms.maxAttempts }, () => ({ status: 429, body: { message: 'demasiadas peticiones' } })));
  for (let i = 0; i < config.comms.maxAttempts; i++) {
    const [row] = await commsOf(d.code);
    await setDue(row.id);
    await processQueue();
  }
  const [cd] = await commsOf(d.code);
  assert.deepEqual([cd.status, cd.attempts], ['FALLIDO', config.comms.maxAttempts]);
  assert.equal(fake.count('twilio'), 3 + config.comms.maxAttempts);
});

test('sin respuesta del proveedor (red caída) se trata como fallo temporal', async () => {
  await drain();
  const saved = config.twilio.apiBase;
  config.twilio.apiBase = 'http://127.0.0.1:1'; // nadie escucha
  try {
    const { code } = await authorizedRequest();
    assert.equal((await processQueue()).retried, 1);
    const [c] = await commsOf(code);
    assert.equal(c.status, 'REINTENTO');
    assert.match(c.last_error, /Sin respuesta del proveedor/);
  } finally {
    config.twilio.apiBase = saved;
  }
});

test('procesadores simultáneos: cada mensaje se envía una sola vez', async () => {
  await drain();
  const made = [];
  for (let i = 0; i < 4; i++) made.push(await authorizedRequest());
  const results = await Promise.all([processQueue(), processQueue(), processQueue()]);
  assert.equal(results.reduce((n, r) => n + r.sent, 0), 4);
  assert.equal(fake.count('twilio'), 4, 'una llamada por mensaje');
  for (const m of made) assert.equal((await commsOf(m.code))[0].attempts, 1);
});

test('un procesador que murió a mitad de un envío no deja el mensaje atascado', async () => {
  await drain();
  const { code } = await authorizedRequest();
  const [c] = await commsOf(code);
  await pool.query("UPDATE communications SET status = 'PROCESANDO', attempts = 1, locked_until = now() - interval '1 minute' WHERE id = $1", [c.id]);
  assert.equal((await processQueue()).sent, 1);
  const [after] = await commsOf(code);
  assert.deepEqual([after.status, after.attempts], ['ENVIADO', 2]);
});

test('idempotencia: el mismo evento no crea dos mensajes', async () => {
  await drain();
  const { code } = await authorizedRequest();
  const id = await appointmentId(code);
  const create = () => withTransaction((db) => enqueueEvent(db, { appointmentId: id, eventType: 'CITA_CANCELADA', discriminator: 'fijo' }));
  assert.equal((await create()).length, 1);
  assert.equal((await create()).length, 0);
  assert.equal((await commsOf(code)).filter((c) => c.event_type === 'CITA_CANCELADA').length, 1);
});

// ---------------------------------------------------------------- consentimiento y bajas

test('sin autorización de contacto no se envía; si se retira mientras está en cola, se omite al enviar', async () => {
  await drain();
  // Solicitud sin verificar: nadie autorizó contactar ese teléfono.
  const unverified = expect(await request(fx, day(3), '08:30', patient({ contactConsent: true })), 201);
  const [u] = await commsOf(unverified.code);
  assert.equal(u.status, 'OMITIDO');
  assert.match(u.last_error, /autorización de contacto/);

  const { code } = await authorizedRequest();
  const [c] = await commsOf(code);
  assert.equal(c.status, 'PENDIENTE');
  const { rows: [{ patient_id: patientId }] } = await pool.query('SELECT patient_id FROM appointments WHERE code = $1', [code]);
  expect(await api(`/staff/patients/${patientId}/consents`, {
    method: 'POST', cookie: recepcion,
    body: {
      consentType: 'CONTACTO_NOTIFICACIONES', granted: false, purpose: 'Contacto sobre sus citas', evidenceType: 'LLAMADA',
      evidenceNote: 'El paciente llamó y pidió no recibir más mensajes (dato ficticio).',
    },
  }), 201);
  assert.equal((await processQueue()).omitted, 1);
  const [after] = await commsOf(code);
  assert.equal(after.status, 'OMITIDO');
  assert.match(after.last_error, /ya no tiene autorización/);
  assert.equal(fake.calls.length, 0, 'no se llamó al proveedor');
});

test('un destinatario dado de baja no recibe mensajes por ese canal', async () => {
  await drain();
  const person = patient({ contactConsent: true });
  await pool.query("INSERT INTO communication_optouts (channel, recipient, source) VALUES ('SMS', $1, 'PERSONAL')", [`+57${person.phone}`]);
  const sent = expect(await verifiedRequest(fx, day(3), '09:00', person), 201);
  const [c] = await commsOf(sent.code);
  assert.equal(c.status, 'OMITIDO');
  assert.match(c.last_error, /pidió no recibir mensajes/);
});

// ---------------------------------------------------------------- WhatsApp (Cloud API de Meta)

test('WhatsApp: exige una plantilla aprobada por Meta; con ella se envía con su nombre y parámetros', async () => {
  await drain();
  await channels('WHATSAPP');
  try {
    // Sin aprobar: falla de inmediato, sin llamar al proveedor.
    const a = await authorizedRequest();
    assert.equal((await processQueue()).failed, 1);
    const [ca] = await commsOf(a.code);
    assert.equal(ca.status, 'FALLIDO');
    assert.match(ca.last_error, /no está aprobada por Meta/);
    assert.equal(fake.calls.length, 0);

    // Aprobada (el nombre lo registra el personal tras la aprobación de Meta).
    await pool.query(`UPDATE message_templates SET provider_template_name = 'solicitud_recibida_v1', provider_approved = TRUE
                       WHERE code = 'SOLICITUD_RECIBIDA' AND channel = 'WHATSAPP'`);
    const b = await authorizedRequest();
    assert.equal((await processQueue()).sent, 1);
    const call = fake.last('meta');
    assert.equal(call.url, `/${config.whatsapp.apiVersion}/PHONEID/messages`);
    assert.equal(call.headers.authorization, 'Bearer token-meta-prueba');
    const body = JSON.parse(call.body);
    assert.deepEqual(body, {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: `57${b.person.phone}`, type: 'template',
      template: { name: 'solicitud_recibida_v1', language: { code: 'es' }, components: [{ type: 'body', parameters: [{ type: 'text', text: b.code }] }] },
    });
    const [cb] = await commsOf(b.code);
    assert.deepEqual([cb.status, cb.provider], ['ENVIADO', 'meta-whatsapp']);
    assert.match(cb.provider_message_id, /^wamid\.FAKE/);
  } finally {
    await channels('SMS');
    await pool.query("UPDATE message_templates SET provider_template_name = NULL, provider_approved = FALSE WHERE code = 'SOLICITUD_RECIBIDA' AND channel = 'WHATSAPP'");
  }
});

// ---------------------------------------------------------------- correo (Resend)

test('correo: HTML escapado, clave de idempotencia del proveedor y destinatario del paciente', async () => {
  await drain();
  await channels('EMAIL');
  try {
    const { person, code } = await authorizedRequest();
    assert.equal((await processQueue()).sent, 1);
    const call = fake.last('resend');
    assert.equal(call.headers.authorization, 'Bearer re_clave_prueba');
    const [c] = await commsOf(code);
    assert.equal(call.headers['idempotency-key'], c.idempotency_key, 'un reintento no duplica el correo');
    const body = JSON.parse(call.body);
    assert.equal(body.from, 'Clínica <citas@ejemplo.test>');
    assert.deepEqual(body.to, [person.email]);
    assert.match(body.subject, new RegExp(code));
    assert.match(body.html, /<!doctype html>/);
    assert.match(body.text, new RegExp(code));
    assert.equal(c.provider, 'resend');
    assert.match(c.provider_message_id, /^re_FAKE/);
  } finally {
    await channels('SMS');
  }
});

// ---------------------------------------------------------------- eventos de la cita

test('confirmar, reprogramar y cancelar crean sus mensajes con la plantilla de cada evento', async () => {
  await drain();
  const { code } = await authorizedRequest();
  const id = await appointmentId(code);
  expect(await api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: recepcion }), 200);
  expect(await api(`/staff/appointments/${id}/reschedule`, { method: 'POST', cookie: recepcion, body: { date: day(5), time: '09:30', confirm: true } }), 200);
  expect(await api(`/staff/appointments/${id}/cancel`, { method: 'POST', cookie: recepcion, body: { reason: 'Prueba de comunicaciones' } }), 200);
  const events = (await commsOf(code)).map((c) => c.event_type);
  assert.deepEqual(events, ['SOLICITUD_RECIBIDA', 'CITA_CONFIRMADA', 'CITA_REPROGRAMADA', 'CITA_CONFIRMADA', 'CITA_CANCELADA']);
  const reprogramada = (await commsOf(code)).find((c) => c.event_type === 'CITA_REPROGRAMADA');
  assert.match(reprogramada.body, /9:30 a\. m\./);
  const detail = expect(await api(`/staff/appointments/${id}`, { cookie: recepcion }), 200);
  assert.equal(detail.notifications.length, 5);
  assert.ok(detail.notifications.every((n) => n.channel === 'SMS' && n.status === 'PENDIENTE'));
});

// ---------------------------------------------------------------- webhooks

const post = (path, body, headers) => fetch(`${apiBaseUrl()}/api/webhooks/${path}`, { method: 'POST', headers, body });
const metaSig = (body) => `sha256=${crypto.createHmac('sha256', config.whatsapp.appSecret).update(body).digest('hex')}`;
const metaPost = (payload, sig) => {
  const body = JSON.stringify(payload);
  return post('meta', body, { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig ?? metaSig(body) });
};
const metaStatus = (id, status, timestamp = '1760000000', errors) => ({ entry: [{ changes: [{ field: 'messages', value: { statuses: [{ id, status, timestamp, ...(errors ? { errors } : {}) }] } }] }] });
const eventsCount = async (provider) => (await pool.query('SELECT count(*)::int AS n FROM communication_events WHERE provider = $1', [provider])).rows[0].n;

async function sentComm(channelList = ['WHATSAPP']) {
  await channels(...channelList);
  await pool.query(`UPDATE message_templates SET provider_template_name = 'plantilla_v1', provider_approved = TRUE WHERE channel = 'WHATSAPP'`);
  const r = await authorizedRequest();
  await processQueue();
  const [c] = await commsOf(r.code);
  await channels('SMS');
  return c;
}

test('webhook de Meta: verificación de la suscripción y rechazo de firmas inválidas', async () => {
  const url = (token, challenge = 'reto-123') => `${apiBaseUrl()}/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=${challenge}`;
  const ok = await fetch(url('verif-token-123'));
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), 'reto-123');
  assert.equal((await fetch(url('otro-token'))).status, 403);
  assert.equal((await fetch(`${apiBaseUrl()}/api/webhooks/meta?hub.mode=subscribe&hub.challenge=x`)).status, 403);

  const before = await eventsCount('meta-whatsapp');
  const payload = metaStatus('wamid.NOEXISTE', 'delivered');
  assert.equal((await metaPost(payload, 'sha256=' + 'a'.repeat(64))).status, 401);
  assert.equal((await metaPost(payload, 'sha256=mala')).status, 401);
  assert.equal((await post('meta', JSON.stringify(payload), { 'Content-Type': 'application/json' })).status, 401, 'sin cabecera de firma');
  const signedOther = metaSig(JSON.stringify(metaStatus('wamid.OTRO', 'delivered')));
  assert.equal((await metaPost(payload, signedOther)).status, 401, 'firma de otro cuerpo');
  assert.equal(await eventsCount('meta-whatsapp'), before, 'sin firma válida no se guarda nada');
});

test('webhook de Meta: entregado, leído y fallido se reflejan; un evento repetido o tardío no retrocede nada', async () => {
  await drain();
  const c = await sentComm();
  assert.equal(c.status, 'ENVIADO');

  assert.equal((await metaPost(metaStatus(c.provider_message_id, 'delivered', '1760000100'))).status, 200);
  let [row] = await commsOf((await pool.query('SELECT code FROM appointments WHERE id = $1', [c.appointment_id])).rows[0].code);
  assert.equal(row.status, 'ENTREGADO');
  assert.ok(row.delivered_at);

  const n = await eventsCount('meta-whatsapp');
  await metaPost(metaStatus(c.provider_message_id, 'delivered', '1760000100')); // el mismo evento otra vez
  assert.equal(await eventsCount('meta-whatsapp'), n, 'no se procesa dos veces');

  await metaPost(metaStatus(c.provider_message_id, 'sent', '1760000050')); // «enviado» llegó tarde
  [row] = (await pool.query('SELECT status, read_at FROM communications WHERE id = $1', [c.id])).rows;
  assert.equal(row.status, 'ENTREGADO', 'no retrocede');

  await metaPost(metaStatus(c.provider_message_id, 'read', '1760000200'));
  [row] = (await pool.query('SELECT status, read_at FROM communications WHERE id = $1', [c.id])).rows;
  assert.ok(row.read_at);

  // Fallido: otro mensaje.
  const f = await sentComm();
  await metaPost(metaStatus(f.provider_message_id, 'failed', '1760000300', [{ code: 131026, title: 'Mensaje no entregable' }]));
  const { rows: [failed] } = await pool.query('SELECT status, last_error, failed_at FROM communications WHERE id = $1', [f.id]);
  assert.deepEqual([failed.status, failed.last_error], ['FALLIDO', '131026: Mensaje no entregable']);
  assert.ok(failed.failed_at);
});

test('un estado de entrega que llega antes de que el mensaje se guarde se aplica al guardarse', async () => {
  const id = `wamid.TEMPRANO${rnd()}`;
  assert.equal((await metaPost(metaStatus(id, 'delivered', '1760000400'))).status, 200);
  const { rows: [ev] } = await pool.query('SELECT applied, communication_id FROM communication_events WHERE provider_message_id = $1', [id]);
  assert.deepEqual([ev.applied, ev.communication_id], [false, null], 'queda pendiente');

  const { rows: [base] } = await pool.query('SELECT id FROM communications LIMIT 1');
  const { rows: [clone] } = await pool.query(
    `INSERT INTO communications (channel, kind, patient_id, appointment_id, recipient, body, status, max_attempts, provider, provider_message_id, idempotency_key)
     SELECT channel, kind, patient_id, appointment_id, recipient, body, 'ENVIADO', max_attempts, 'meta-whatsapp', $2, $3 FROM communications WHERE id = $1 RETURNING id`,
    [base.id, id, `prueba:temprano:${id}`],
  );
  await withTransaction((db) => reconcile(db, 'meta-whatsapp', id));
  const { rows: [after] } = await pool.query('SELECT status FROM communications WHERE id = $1', [clone.id]);
  assert.equal(after.status, 'ENTREGADO');
});

test('webhook de Meta: un mensaje entrante se guarda una sola vez para la atención humana', async () => {
  const messageId = `wamid.ENTRANTE${rnd()}`;
  const payload = { entry: [{ changes: [{ field: 'messages', value: { messages: [{ id: messageId, from: '573001112233', timestamp: '1760000500', type: 'text', text: { body: 'Hola, quiero una cita' } }] } }] }] };
  assert.equal((await metaPost(payload)).status, 200);
  assert.equal((await metaPost(payload)).status, 200);
  const { rows } = await pool.query("SELECT event_type, applied, payload FROM communication_events WHERE event_id = $1", [messageId]);
  assert.equal(rows.length, 1);
  // Desde la fase 5 el mensaje se atiende al llegar: queda aplicado y guardado en su conversación (una sola vez).
  assert.deepEqual([rows[0].event_type, rows[0].applied, rows[0].payload.text], ['ENTRANTE', true, 'Hola, quiero una cita']);
  const { rows: msgs } = await pool.query("SELECT body FROM conversation_messages WHERE provider_message_id = $1", [messageId]);
  assert.deepEqual(msgs.map((m) => m.body), ['Hola, quiero una cita']);
  assert.equal((await metaPost({ object: 'otro' })).status, 200, 'estructura inesperada con firma válida: se ignora');
  const bad = '{no-json';
  assert.equal((await post('meta', bad, { 'Content-Type': 'application/json', 'X-Hub-Signature-256': metaSig(bad) })).status, 400);
});

test('webhook de Twilio: acepta formularios firmados, rechaza los alterados; el resto de la API sigue exigiendo JSON', async () => {
  await drain();
  const { code } = await authorizedRequest();
  await processQueue();
  const [c] = await commsOf(code);
  const url = `${config.publicBaseUrl}/api/webhooks/twilio`;
  const send = (params, sig) => post('twilio', new URLSearchParams(params).toString(), {
    'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig ?? twilioSignature(url, params, config.twilio.authToken),
  });

  const delivered = { MessageSid: c.provider_message_id, MessageStatus: 'delivered', AccountSid: 'ACprueba', To: c.recipient };
  assert.equal((await send({ ...delivered, MessageStatus: 'delivered' }, 'firma-incorrecta')).status, 401);
  assert.equal((await pool.query('SELECT status FROM communications WHERE id = $1', [c.id])).rows[0].status, 'ENVIADO');
  assert.equal((await send(delivered)).status, 200);
  assert.equal((await pool.query('SELECT status FROM communications WHERE id = $1', [c.id])).rows[0].status, 'ENTREGADO');
  // Firma válida de OTROS parámetros aplicada a un cuerpo alterado.
  const tampered = { ...delivered, MessageStatus: 'failed' };
  assert.equal((await send(tampered, twilioSignature(url, delivered, config.twilio.authToken))).status, 401);

  const g = await authorizedRequest();
  await processQueue();
  const [cg] = await commsOf(g.code);
  assert.equal((await send({ MessageSid: cg.provider_message_id, MessageStatus: 'undelivered', ErrorCode: '30003' })).status, 200);
  const { rows: [bad] } = await pool.query('SELECT status, last_error FROM communications WHERE id = $1', [cg.id]);
  assert.deepEqual([bad.status, bad.last_error], ['FALLIDO', 'Código 30003']);

  // La excepción es solo de /api/webhooks: un formulario a cualquier otra ruta sigue siendo rechazado.
  const form = await fetch(`${apiBaseUrl()}/api/staff/appointments`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'a=1' });
  assert.equal(form.status, 415);
});

test('webhook de Resend (Svix): firma, vigencia, entrega y queja que da de baja al destinatario', async () => {
  await drain();
  await channels('EMAIL');
  let sent;
  try {
    sent = await authorizedRequest();
    await processQueue();
  } finally {
    await channels('SMS');
  }
  const [c] = await commsOf(sent.code);
  const send = ({ type, id = `msg_${rnd()}`, ageSeconds = 0, signatureOverride }) => {
    const body = JSON.stringify({ type, created_at: '2026-11-17T10:00:00Z', data: { email_id: c.provider_message_id } });
    const timestamp = String(Math.floor(Date.now() / 1000) - ageSeconds);
    return post('resend', body, {
      'Content-Type': 'application/json', 'svix-id': id, 'svix-timestamp': timestamp,
      'svix-signature': signatureOverride ?? svixSign({ id, timestamp, rawBody: body, secret: SVIX_SECRET }),
    });
  };

  assert.equal((await send({ type: 'email.delivered', signatureOverride: 'v1,AAAA' })).status, 401);
  assert.equal((await send({ type: 'email.delivered', ageSeconds: 600 })).status, 401, 'evento viejo (repetición)');
  assert.equal((await pool.query('SELECT status FROM communications WHERE id = $1', [c.id])).rows[0].status, 'ENVIADO');
  const dup = `msg_${rnd()}`;
  assert.equal((await send({ type: 'email.delivered', id: dup })).status, 200);
  assert.equal((await send({ type: 'email.delivered', id: dup })).status, 200);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM communication_events WHERE event_id = $1", [dup])).rows[0].n, 1);
  assert.equal((await pool.query('SELECT status FROM communications WHERE id = $1', [c.id])).rows[0].status, 'ENTREGADO');

  // Queja: el destinatario queda dado de baja y no se le vuelve a escribir.
  assert.equal((await send({ type: 'email.complained' })).status, 200);
  const { rows: optouts } = await pool.query("SELECT 1 FROM communication_optouts WHERE channel = 'EMAIL' AND recipient = $1", [c.recipient]);
  assert.equal(optouts.length, 1);
  await channels('EMAIL');
  try {
    const again = expect(await verifiedRequest(fx, day(3), '10:00', patient({ contactConsent: true, email: c.recipient })), 201);
    assert.equal((await commsOf(again.code))[0].status, 'OMITIDO');
  } finally {
    await channels('SMS');
  }
});

// ---------------------------------------------------------------- recordatorios y ajustes

test('recordatorios: una vez por cita y horario, solo citas confirmadas, no atrasados y sin las horas de silencio', async () => {
  await drain();
  await updateSettings({ reminder_hours: [24, 2], quiet_hours: { start: '21:00', end: '07:00' } }, null);
  const date = day(4);
  const { code } = await authorizedRequest({}, { date, time: '09:00' });
  const id = await appointmentId(code);
  const startMs = new Date((await pool.query('SELECT start_at FROM appointments WHERE id = $1', [id])).rows[0].start_at).getTime();
  const at = (minutesBefore) => new Date(startMs - minutesBefore * 60_000);
  const reminders = async () => (await commsOf(code)).filter((c) => c.kind === 'RECORDATORIO');

  // El barrido recorre TODAS las citas de la base: cada paso se mide sobre los recordatorios de ESTA cita.
  const step = async (now) => { await scheduleReminders({ now }); return (await reminders()).length; };

  // Pendiente: no hay recordatorio, aunque llegue la hora.
  assert.equal(await step(at(23 * 60 + 50)), 0);

  expect(await api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: recepcion }), 200);
  assert.equal(await step(at(25 * 60)), 0, 'todavía no es la hora');
  assert.equal(await step(at(23 * 60 + 50)), 1, '24 h antes');
  assert.equal(await step(at(23 * 60 + 40)), 1, 'ya se creó: no se repite (idempotente)');
  assert.match((await reminders())[0].body, /le recordamos su cita/);
  assert.equal((await reminders())[0].idempotency_key, `REM:RECORDATORIO:${id}:SMS:24h:${startMs}`);

  // 2 h antes: se crea el de 2 h (el de 24 h ya existe y no se duplica).
  assert.equal(await step(at(110)), 2);
  // Demasiado cerca (menos de la mitad de la anticipación): no se manda.
  assert.equal(await step(at(50)), 2);

  // Horas de silencio: 22:30 hora de Colombia.
  assert.deepEqual(await scheduleReminders({ now: new Date(`${date}T22:30:00-05:00`) }), { scheduled: 0, quiet: true });

  // Una cita confirmada DESPUÉS del momento del recordatorio no recibe «24 horas antes» (no tiene sentido avisarle
  // «mañana» de una cita que acaba de confirmar). Se aísla esta regla: sin horas de silencio y con la cita a 20 h.
  await updateSettings({ quiet_hours: { start: '00:00', end: '00:00' } }, null);
  try {
    const late = await authorizedRequest({}, { date: day(2), time: '07:00' });
    const lid = await appointmentId(late.code);
    expect(await api(`/staff/appointments/${lid}/confirm`, { method: 'POST', cookie: recepcion }), 200);
    await pool.query("UPDATE appointments SET start_at = now() + interval '20 hours', end_at = now() + interval '20 hours 30 minutes' WHERE id = $1", [lid]);
    const lateReminders = async () => (await commsOf(late.code)).filter((c) => c.kind === 'RECORDATORIO').length;
    await scheduleReminders({ now: new Date() });
    assert.equal(await lateReminders(), 0, 'confirmada hace un instante: el de 24 h no aplica');
    // Cita a 5 h y reloj simulado a 1 h 50 min de ella: el de 2 h sí corresponde (se confirmó antes de ese momento).
    await pool.query("UPDATE appointments SET start_at = now() + interval '5 hours', end_at = now() + interval '5 hours 30 minutes' WHERE id = $1", [lid]);
    const lateStart = new Date((await pool.query('SELECT start_at FROM appointments WHERE id = $1', [lid])).rows[0].start_at).getTime();
    await scheduleReminders({ now: new Date(lateStart - 110 * 60_000) });
    assert.equal(await lateReminders(), 1, 'el de 2 h sí');
  } finally {
    await updateSettings({ quiet_hours: { start: '21:00', end: '07:00' } }, null);
  }

  // Cancelada: ya no se recuerda.
  const other = await authorizedRequest({}, { date, time: '09:30' });
  const oid = await appointmentId(other.code);
  expect(await api(`/staff/appointments/${oid}/confirm`, { method: 'POST', cookie: recepcion }), 200);
  expect(await api(`/staff/appointments/${oid}/cancel`, { method: 'POST', cookie: recepcion, body: { reason: 'Prueba' } }), 200);
  const otherStart = new Date((await pool.query('SELECT start_at FROM appointments WHERE id = $1', [oid])).rows[0].start_at).getTime();
  await scheduleReminders({ now: new Date(otherStart - 23 * 3600_000) });
  assert.equal((await commsOf(other.code)).filter((c) => c.kind === 'RECORDATORIO').length, 0);
});

test('prueba de conexión: consulta las cuentas en modo lectura y no envía ningún mensaje', async () => {
  await drain();
  const results = await probeAll();
  assert.deepEqual(results.map((r) => [r.provider, r.configured, r.ok]), [
    ['WhatsApp (Meta)', true, true], ['SMS (Twilio)', true, true], ['Correo (Resend)', true, true],
  ]);
  assert.match(results[0].detail, /\+57 300 000 0000/);
  assert.deepEqual(results[0].pending, ['WHATSAPP_OTP_TEMPLATE (plantilla de autenticación aprobada)']);
  assert.ok(fake.calls.length === 3 && fake.calls.every((c) => c.method === 'GET'), 'solo lecturas');
  assert.equal(fake.calls.find((c) => c.url.startsWith('/domains')).headers.authorization, 'Bearer re_clave_prueba');

  // Credenciales incorrectas o proveedor caído: se informa, no se oculta.
  const saved = config.twilio.apiBase;
  config.twilio.apiBase = 'http://127.0.0.1:1';
  try {
    const twilio = (await probeAll())[1];
    assert.equal(twilio.ok, false);
    assert.match(twilio.detail, /no se pudo conectar/);
  } finally {
    config.twilio.apiBase = saved;
  }
});

test('ajustes: se validan al guardar y los permisos de comunicaciones quedan por rol', async () => {
  await assert.rejects(updateSettings({ reminder_hours: [0] }, null), (e) => e.status === 400);
  await assert.rejects(updateSettings({ reminder_hours: [1, 2, 3, 4, 5] }, null), (e) => e.status === 400);
  await assert.rejects(updateSettings({ auto_channels: ['PALOMA'] }, null), (e) => e.status === 400);
  await assert.rejects(updateSettings({ quiet_hours: { start: '25:00', end: '07:00' } }, null), (e) => e.status === 400);
  await assert.rejects(updateSettings({ desconocido: 1 }, null), (e) => e.status === 400);
  const saved = await updateSettings({ reminder_hours: [2, 24, 24] }, null);
  assert.deepEqual(saved.reminder_hours, [24, 2], 'ordenado y sin repetidos');

  const roles = expect(await api('/admin/roles', { cookie: admin }), 200);
  const perms = (code) => roles.find((r) => r.code === code).permissions.filter((p) => p.startsWith('communications:')).sort();
  assert.deepEqual(perms('ADMINISTRADOR'), ['communications:manage']); // administra plantillas y ajustes; no lee mensajes a pacientes
  assert.deepEqual(perms('COORDINADOR'), ['communications:manage', 'communications:manual_notice', 'communications:read', 'communications:send']);
  assert.deepEqual(perms('ADMISIONISTA'), ['communications:manual_notice', 'communications:read', 'communications:send']);
  for (const r of ['PROFESIONAL', 'CONSULTA']) assert.deepEqual(perms(r), []);
});
