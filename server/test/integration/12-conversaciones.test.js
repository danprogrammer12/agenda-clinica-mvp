// Fase 5: conversaciones de WhatsApp con atención humana (sin IA).
// Entrada: el webhook de Meta con firma válida. Salida: un servidor de Meta SIMULADO (pruebas de contrato, no de Meta real).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { config } from '../../src/config.js';
import { processQueue } from '../../src/modules/communications/queue.service.js';
import { api, apiBaseUrl, day, expect, fixture, login, newPhone, patient, pool, start, stop, verifiedRequest } from './helpers.js';

let admin;
let recepcion;
let fx;
let fake;
const saved = {};

function startFakeMeta() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      calls.push({ url: req.url, body: data ? JSON.parse(data) : null });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ messages: [{ id: `wamid.SALIDA${calls.length}` }] }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    calls, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)),
  })));
}

before(async () => {
  await start();
  admin = await login('admin');
  recepcion = await login('recepcion');
  fx = await fixture(admin);
  fake = await startFakeMeta();
  saved.whatsapp = { ...config.whatsapp };
  Object.assign(config.whatsapp, { phoneNumberId: 'PHONEID', accessToken: 'token-conv-prueba', apiBase: fake.url, appSecret: 'secreto-conv-prueba', verifyToken: 'v' });
});

after(async () => {
  Object.assign(config.whatsapp, saved.whatsapp);
  await fake.close();
  await stop();
});

const rnd = () => Math.random().toString(36).slice(2, 10);
const digits = () => `57${newPhone()}`;

/** Un mensaje del paciente, como lo envía Meta (firmado). */
async function inbound(from, text, { id = `wamid.ENTRA${rnd()}`, type = 'text', timestamp = String(Math.floor(Date.now() / 1000)) } = {}) {
  const message = { id, from, timestamp, type, ...(type === 'text' ? { text: { body: text } } : {}) };
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: [message] } }] }] });
  const sig = `sha256=${crypto.createHmac('sha256', config.whatsapp.appSecret).update(body).digest('hex')}`;
  const res = await fetch(`${apiBaseUrl()}/api/webhooks/meta`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body });
  assert.equal(res.status, 200);
  return id;
}
const convOf = async (from) => (await pool.query("SELECT * FROM conversations WHERE contact = $1 ORDER BY id DESC LIMIT 1", [`+${from}`])).rows[0];
const thread = async (convId) => (await pool.query('SELECT direction, sender, body FROM conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id', [convId])).rows;
const lastBot = async (convId) => (await thread(convId)).filter((m) => m.sender === 'BOT').at(-1)?.body;

test('primer mensaje: abre la conversación, responde el menú por la cola y lo envía como texto dentro de la ventana', async () => {
  const from = digits();
  await inbound(from, 'Hola');
  const c = await convOf(from);
  assert.equal(c.status, 'BOT');
  assert.ok(new Date(c.window_expires_at) > new Date(Date.now() + 23 * 3600_000), 'ventana de 24 h');
  assert.match(await lastBot(c.id), /Responde con un número/);

  fake.calls.length = 0;
  await processQueue({ limit: 1000 });
  const call = fake.calls.find((x) => x.body?.to === from);
  assert.ok(call, 'el menú salió por Meta');
  assert.equal(call.body.type, 'text');
  assert.match(call.body.text.body, /1\. Servicios/);
  const { rows: [m] } = await pool.query(
    "SELECT cm.status FROM conversation_messages m JOIN communications cm ON cm.id = m.communication_id WHERE m.conversation_id = $1 AND m.sender = 'BOT'", [c.id],
  );
  assert.equal(m.status, 'ENVIADO');
});

test('menú: servicios y sedes salen de la base de datos; cita da el enlace al portal; un mensaje repetido no se procesa dos veces', async () => {
  const from = digits();
  await inbound(from, 'hola');
  const c = await convOf(from);
  await inbound(from, '1');
  // Cada servicio que menciona existe y está activo en el catálogo (no inventa nada).
  const listed = (await lastBot(c.id)).split('\n').filter((l) => l.startsWith('• ')).map((l) => l.slice(2).replace(/ \(\d+ min\)$/, ''));
  assert.ok(listed.length > 0);
  const { rows: active } = await pool.query('SELECT name FROM specialties WHERE active');
  for (const name of listed) assert.ok(active.some((r) => r.name === name), name);
  await inbound(from, 'Sedes');
  // El bot lista como máximo 10 sedes (por nombre); la base de pruebas acumula sedes de otras pruebas,
  // así que se comprueba que cada sede listada exista y esté activa (no inventa nada), no una en particular.
  const sedes = (await lastBot(c.id)).split('\n').filter((l) => l.startsWith('• ')).map((l) => l.slice(2).split(' · ')[0]);
  assert.ok(sedes.length > 0 && sedes.length <= 10);
  const { rows: activeSites } = await pool.query('SELECT name FROM sites WHERE active');
  for (const name of sedes) assert.ok(activeSites.some((r) => r.name === name), name);
  await inbound(from, '3');
  assert.ok((await lastBot(c.id)).includes(`${config.webOrigin}/agendar`));
  assert.match(await lastBot(c.id), /pendiente de revisión/);

  const id = await inbound(from, '0');
  const before = (await thread(c.id)).length;
  await inbound(from, '0', { id }); // Meta reintenta el mismo mensaje
  assert.equal((await thread(c.id)).length, before, 'ni otro mensaje ni otra respuesta');
});

test('lo que no entiende: una vez muestra el menú; a la segunda pasa a un asesor. Lo que no es texto se explica', async () => {
  const from = digits();
  await inbound(from, 'quiero saber si me pueden ver mañana por un dolor');
  const c = await convOf(from);
  assert.match(await lastBot(c.id), /No entendí tu mensaje/);
  await inbound(from, 'imagen', { type: 'image' });
  assert.equal((await convOf(from)).status, 'ESPERA_ASESOR');
  assert.match(await lastBot(c.id), /un asesor revisará tu mensaje/);
  assert.ok((await thread(c.id)).some((m) => m.body === '[image]'));

  // Con la conversación en manos de la Clínica, el asistente automático ya no responde.
  const n = (await thread(c.id)).filter((m) => m.sender === 'BOT').length;
  await inbound(from, '1');
  assert.equal((await thread(c.id)).filter((m) => m.sender === 'BOT').length, n);

  const other = digits();
  await inbound(other, '4');
  assert.equal((await convOf(other)).status, 'ESPERA_ASESOR', 'pedir un asesor lo transfiere de inmediato');
});

test('BAJA y ALTA: dejan y quitan el bloqueo de avisos automáticos, y se registran', async () => {
  const from = digits();
  await inbound(from, 'BAJA');
  const c = await convOf(from);
  assert.match(await lastBot(c.id), /no recibirás más avisos/);
  const opt = async () => (await pool.query("SELECT 1 FROM communication_optouts WHERE channel = 'WHATSAPP' AND recipient = $1", [`+${from}`])).rows.length;
  assert.equal(await opt(), 1);
  await inbound(from, 'Alta');
  assert.equal(await opt(), 0);
  const { rows } = await pool.query("SELECT action FROM audit_logs WHERE module = 'whatsapp' AND entity_id = $1 ORDER BY id", [String(c.id)]);
  assert.deepEqual(rows.map((r) => r.action), ['BAJA_WHATSAPP', 'ALTA_WHATSAPP']);
});

test('paciente: se asocia solo si el teléfono confirmado coincide con UN paciente; el asistente no revela sus datos', async () => {
  const person = patient({ contactConsent: true });
  expect(await verifiedRequest(fx, day(3), '09:00', person), 201); // teléfono confirmado por código
  const from = `57${person.phone}`;
  await inbound(from, 'hola');
  const c = await convOf(from);
  const { rows: [{ id: patientId }] } = await pool.query('SELECT id FROM patients WHERE document_number = $1', [person.documentNumber]);
  assert.equal(c.patient_id, patientId);
  for (const m of await thread(c.id)) assert.ok(!m.body.includes(person.documentNumber) && !m.body.includes('De Prueba'), 'sin datos del paciente');

  // Dos pacientes con el mismo teléfono confirmado: no se adivina.
  const shared = newPhone();
  for (const doc of [`77${rnd().replace(/\D/g, '').padEnd(6, '1').slice(0, 6)}1`, `77${rnd().replace(/\D/g, '').padEnd(6, '2').slice(0, 6)}2`]) {
    await pool.query(
      `INSERT INTO patients (document_type, document_number, full_name, first_names, last_names, phone, phone_verified_at, phone_verification_method)
       VALUES ('CC', $1, 'Familia Prueba', 'Familia', 'Prueba', $2, now(), 'PERSONAL') ON CONFLICT DO NOTHING`, [doc, shared],
    );
  }
  await inbound(`57${shared}`, 'hola');
  assert.equal((await convOf(`57${shared}`)).patient_id, null);
});

test('bandeja: permisos, tomar, responder dentro de la ventana, devolver, cerrar y reabrir; todo auditado', async () => {
  const from = digits();
  await inbound(from, '4');
  const c = await convOf(from);

  for (const role of ['consulta', 'profesional']) assert.equal((await api('/staff/conversations', { cookie: await login(role) })).status, 403);
  assert.equal((await api('/staff/conversations')).status, 401);

  const list = expect(await api('/staff/conversations?status=ESPERA_ASESOR', { cookie: recepcion }), 200);
  const item = list.items.find((i) => String(i.id) === String(c.id));
  assert.ok(item);
  assert.match(item.contact, /•••/, 'teléfono enmascarado en la lista');
  assert.ok(list.open.ESPERA_ASESOR >= 1);

  const detail = expect(await api(`/staff/conversations/${c.id}`, { cookie: recepcion }), 200);
  assert.equal(detail.contact, `+${from}`);
  assert.equal(detail.unread, 0);
  assert.ok(detail.messages.length >= 2);

  // Sin tomarla no se responde.
  const url = (a) => `/staff/conversations/${c.id}/${a}`;
  assert.equal((await api(url('reply'), { method: 'POST', cookie: recepcion, body: { text: 'Hola' } })).status, 409);
  expect(await api(url('take'), { method: 'POST', cookie: recepcion }), 200);
  assert.equal((await api(url('take'), { method: 'POST', cookie: admin })).status, 409, 'otra persona ya la atiende');
  assert.equal((await api(url('reply'), { method: 'POST', cookie: recepcion, body: { text: '' } })).status, 400);
  assert.equal((await api(url('reply'), { method: 'POST', cookie: recepcion, body: { text: 'x'.repeat(1001) } })).status, 400);

  fake.calls.length = 0;
  expect(await api(url('reply'), { method: 'POST', cookie: recepcion, body: { text: 'Buenos días, ¿en qué podemos ayudarle?' } }), 201);
  await processQueue({ limit: 1000 });
  assert.ok(fake.calls.some((x) => x.body?.to === from && x.body.text.body === 'Buenos días, ¿en qué podemos ayudarle?'));
  const after = expect(await api(`/staff/conversations/${c.id}`, { cookie: recepcion }), 200);
  const sent = after.messages.find((m) => m.sender === 'ASESOR');
  assert.deepEqual([sent.user, sent.deliveryStatus], ['qa_recepcion', 'ENVIADO']);

  // Ventana vencida: no se puede escribir texto libre (y lo que quedó en cola se omite al enviar).
  expect(await api(url('reply'), { method: 'POST', cookie: recepcion, body: { text: 'Mensaje que queda en cola' } }), 201);
  await pool.query("UPDATE conversations SET window_expires_at = now() - interval '1 minute' WHERE id = $1", [c.id]);
  assert.equal((await api(url('reply'), { method: 'POST', cookie: recepcion, body: { text: 'Tarde' } })).status, 409);
  await processQueue({ limit: 1000 });
  const late = expect(await api(`/staff/conversations/${c.id}`, { cookie: recepcion }), 200).messages.find((m) => m.body === 'Mensaje que queda en cola');
  assert.equal(late.deliveryStatus, 'OMITIDO');
  assert.match(late.deliveryError, /24 horas/);

  // Devolver al asistente y cerrar.
  expect(await api(url('release'), { method: 'POST', cookie: recepcion }), 200);
  assert.equal((await convOf(from)).status, 'BOT');
  expect(await api(url('close'), { method: 'POST', cookie: recepcion }), 200);
  assert.equal((await api(url('close'), { method: 'POST', cookie: recepcion })).status, 400);
  // Un nuevo mensaje abre una conversación nueva; la anterior queda cerrada con su historial.
  await inbound(from, 'hola de nuevo');
  const reopened = await convOf(from);
  assert.notEqual(reopened.id, c.id);
  assert.equal(reopened.status, 'BOT');

  const { rows } = await pool.query("SELECT action FROM audit_logs WHERE module = 'whatsapp' AND entity_id = $1 ORDER BY id", [String(c.id)]);
  const actions = rows.map((r) => r.action);
  for (const a of ['CONVERSACION_A_ASESOR', 'VER_CONVERSACION', 'TOMAR_CONVERSACION', 'RESPONDER_CONVERSACION', 'DEVOLVER_CONVERSACION', 'CERRAR_CONVERSACION']) {
    assert.ok(actions.includes(a), `falta ${a}`);
  }
});
