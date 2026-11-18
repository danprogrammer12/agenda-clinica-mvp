// Fase 6 (continuación): consulta de citas con validación de identidad, tope diario, plazo total, guarda de producción y
// robustez ante parámetros peligrosos del modelo. Servidores de Meta y OpenAI SIMULADOS (contrato y seguridad, no los proveedores reales).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { config } from '../../src/config.js';
import { api, apiBaseUrl, day, expect, fixture, login, newPhone, ownerPool, patient, pool, start, stop } from './helpers.js';

let admin;
let recepcion;
let fx;
let meta;
let ai;
const saved = {};

function fakeServer(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => handler(req, res, data ? JSON.parse(data) : null, calls));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    calls, url: `http://127.0.0.1:${server.address().port}`, script: [], close: () => new Promise((r) => server.close(r)),
  })));
}

before(async () => {
  await start();
  admin = await login('admin');
  recepcion = await login('recepcion');
  fx = await fixture(admin);
  meta = await fakeServer((req, res, body, calls) => {
    calls.push({ url: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ messages: [{ id: `wamid.SALIDA${calls.length}` }] }));
  });
  ai = await fakeServer((req, res, body, calls) => {
    calls.push({ url: req.url, body });
    const next = ai.script.shift();
    if (!next || next.status) { res.writeHead(next?.status ?? 500, { 'content-type': 'application/json' }); res.end('{"error":{"message":"simulado"}}'); return; }
    const send = () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(next)); };
    if (next.delayMs) setTimeout(send, next.delayMs); else send();
  });
  saved.whatsapp = { ...config.whatsapp };
  saved.agent = { ...config.agent };
  saved.env = config.env;
  Object.assign(config.whatsapp, { phoneNumberId: 'PHONEID', accessToken: 'token-agente-prueba', apiBase: meta.url, appSecret: 'secreto-agente-prueba', verifyToken: 'v' });
});

after(async () => {
  Object.assign(config.whatsapp, saved.whatsapp);
  Object.assign(config.agent, saved.agent);
  config.env = saved.env;
  await meta.close();
  await ai.close();
  await stop();
});

beforeEach(() => {
  ai.calls.length = 0;
  ai.script = [];
  config.env = saved.env;
  Object.assign(config.agent, saved.agent, { enabled: true, apiKey: 'sk-prueba-simulada', model: 'modelo-de-prueba', baseUrl: ai.url, pilotPhones: [], timeoutMs: 3000 });
});

const rnd = () => Math.random().toString(36).slice(2, 10);
const digits = () => `57${newPhone()}`;
const usage = { total_tokens: 40 };
const say = (content, extra = {}) => ({ choices: [{ message: { role: 'assistant', content } }], usage, ...extra });
const callTool = (name, args, extra = {}) => ({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: `call_${rnd()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage, ...extra });

async function inbound(from, text) {
  const message = { id: `wamid.ENTRA${rnd()}${rnd()}`, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } };
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: [message] } }] }] });
  const sig = `sha256=${crypto.createHmac('sha256', config.whatsapp.appSecret).update(body).digest('hex')}`;
  const res = await fetch(`${apiBaseUrl()}/api/webhooks/meta`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body });
  assert.equal(res.status, 200);
}
const convOf = async (from) => (await pool.query('SELECT * FROM conversations WHERE contact = $1 ORDER BY id DESC LIMIT 1', [`+${from}`])).rows[0];
const lastBot = async (from) => (await pool.query(
  "SELECT m.body FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.contact = $1 AND m.sender = 'BOT' ORDER BY m.created_at DESC, m.id DESC LIMIT 1", [`+${from}`],
)).rows[0]?.body;

/** Paciente ficticio con teléfono CONFIRMADO y una solicitud activa a su nombre. */
async function titularConCita(date, time, { verified = true, status = null } = {}) {
  const t = patient();
  expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...t, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time },
  }), 201);
  await pool.query(`UPDATE patients SET phone_verified_at = ${verified ? 'now()' : 'NULL'} WHERE document_number = $1`, [t.documentNumber]);
  if (status) await pool.query('UPDATE appointments SET status = $2 WHERE patient_id = (SELECT id FROM patients WHERE document_number = $1)', [t.documentNumber, status]);
  const { rows: [a] } = await pool.query('SELECT a.code FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE p.document_number = $1', [t.documentNumber]);
  return { ...t, code: a.code, chat: `57${t.phone}` };
}
const auditOf = async (action, from) => (await pool.query(
  "SELECT detail FROM audit_logs WHERE action = $1 AND entity_id = (SELECT id::text FROM conversations WHERE contact = $2 ORDER BY id DESC LIMIT 1)", [action, `+${from}`],
)).rows;

test('consulta de citas: con identidad validada el servidor lista las del propio paciente, sin pasar el detalle por el modelo', async () => {
  const t = await titularConCita(day(9), '08:00', { status: 'PENDIENTE' });
  ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber })];
  await inbound(t.chat, `mi documento es ${t.documentNumber}, ¿qué citas tengo?`);
  const reply = await lastBot(t.chat);
  assert.ok(reply.includes(t.code), 'lista su propia solicitud');
  assert.match(reply, /todavía no es una cita confirmada/, 'una solicitud nunca se presenta como cita confirmada');
  assert.equal(ai.calls.length, 1, 'el modelo no recibe ni redacta el detalle');
  const entries = await auditOf('AGENTE_CONSULTA_CITAS', t.chat);
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].detail, { cantidad: 1 });
  assert.ok(!JSON.stringify(entries).includes(t.documentNumber) && !JSON.stringify(entries).includes(t.code), 'la bitácora no guarda datos personales');
});

test('consulta de citas: una cita confirmada se presenta como confirmada', async () => {
  const t = await titularConCita(day(9), '11:30', { status: 'CONFIRMADA' });
  ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber })];
  await inbound(t.chat, 'mis citas');
  assert.match(await lastBot(t.chat), /Estado: confirmada/);
});

test('consulta de citas: el documento de OTRO paciente no revela nada', async () => {
  const owner = await titularConCita(day(9), '08:30');
  const other = await titularConCita(day(9), '09:00');
  ai.script = [callTool('consultar_mis_citas', { documentNumber: other.documentNumber })];
  await inbound(owner.chat, `mi documento es ${other.documentNumber}`);
  const reply = await lastBot(owner.chat);
  assert.match(reply, /No pude validar tu identidad/);
  assert.ok(!reply.includes(other.documentNumber), 'no repite el documento recibido');
  assert.ok(!reply.includes(other.code) && !reply.includes(owner.code));
  assert.equal((await auditOf('AGENTE_CONSULTA_CITAS_RECHAZADA', owner.chat)).length, 1);
});

test('consulta de citas: un teléfono sin confirmar no valida identidad aunque el documento sea el correcto', async () => {
  const t = await titularConCita(day(9), '09:30', { verified: false });
  ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber })];
  await inbound(t.chat, 'mis citas');
  const reply = await lastBot(t.chat);
  assert.match(reply, /No pude validar tu identidad/);
  assert.ok(!reply.includes(t.code));
});

test('consulta de citas: un teléfono que coincide con DOS pacientes no valida a ninguno', async () => {
  const a = await titularConCita(day(9), '10:00');
  const b = await titularConCita(day(9), '10:30');
  await pool.query('UPDATE patients SET phone = $1, phone_verified_at = now() WHERE document_number = $2', [a.phone, b.documentNumber]);
  ai.script = [callTool('consultar_mis_citas', { documentNumber: a.documentNumber })];
  await inbound(a.chat, 'mis citas');
  const reply = await lastBot(a.chat);
  assert.match(reply, /No pude validar tu identidad/);
  assert.ok(!reply.includes(a.code) && !reply.includes(b.code));
});

test('consulta de citas: el modelo no puede elegir al paciente (parámetros extra se rechazan)', async () => {
  const t = await titularConCita(day(9), '11:00');
  const { rows: [p] } = await pool.query('SELECT id FROM patients WHERE document_number = $1', [t.documentNumber]);
  ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber, patientId: p.id }), say('Necesito confirmar tu documento.')];
  await inbound(t.chat, 'mis citas');
  const toolMsg = JSON.parse(ai.calls[1].body.messages.find((m) => m.role === 'tool').content);
  assert.match(toolMsg.error, /Parámetros inválidos/);
  assert.ok(!(await lastBot(t.chat)).includes(t.code));
});

test('parámetros peligrosos del modelo (entero fuera de rango, fecha imposible) no rompen la conversación', async () => {
  const from = digits();
  ai.script = [
    callTool('consultar_disponibilidad', { specialtyId: 3000000000, date: day(3) }),
    callTool('consultar_disponibilidad', { specialtyId: fx.service.id, date: '2026-02-30' }),
    callTool('consultar_disponibilidad', { specialtyId: fx.service.id, date: '2026-13-45' }),
    say('No pude consultar esos datos; ¿me das otra fecha?'),
  ];
  await inbound(from, 'quiero ver horarios');
  const errors = ai.calls.slice(1).map((c) => JSON.parse(c.body.messages.filter((m) => m.role === 'tool').at(-1).content).error);
  assert.ok(errors.every((e) => /Parámetros inválidos/.test(e)), errors.join(' | '));
  assert.equal(await lastBot(from), 'No pude consultar esos datos; ¿me das otra fecha?');
});

test('una herramienta que falla en la base no deja abortada la transacción: el paciente recibe una respuesta', async () => {
  const from = digits();
  ai.script = [callTool('consultar_profesionales', { specialtyId: fx.service.id, siteId: fx.site.id })];
  const owner = ownerPool();
  await owner.query('ALTER TABLE professional_sites RENAME TO professional_sites_prueba');
  try {
    await inbound(from, 'qué profesionales hay');
  } finally {
    await owner.query('ALTER TABLE professional_sites_prueba RENAME TO professional_sites');
  }
  assert.match(await lastBot(from), /asistente automático no está disponible/);
  assert.equal((await convOf(from)).status, 'BOT');
});

test('tope diario global: al superarlo el agente se apaga solo y el chat usa el menú', async () => {
  const { rows: [u] } = await pool.query("SELECT COALESCE(sum(tokens), 0)::int AS n FROM agent_usage WHERE day = (now() AT TIME ZONE 'America/Bogota')::date");
  config.agent.maxTokensPerDay = u.n + 30; // la primera llamada (40 tokens) cabe; después el tope queda superado
  const a = digits();
  const b = digits();
  ai.script = [say('Hola, ¿en qué te ayudo?'), say('no debería usarse')];
  await inbound(a, 'necesito algo');
  assert.equal(ai.calls.length, 1);
  await inbound(b, 'necesito algo');
  assert.equal(ai.calls.length, 1, 'con el tope superado no se llama al modelo');
  assert.match(await lastBot(b), /No entendí tu mensaje/);
  assert.equal((await auditOf('AGENTE_TOPE_DIARIO', b)).length, 1);
});

test('el consumo de una llamada fallida también cuenta en el tope diario', async () => {
  const before = (await pool.query("SELECT COALESCE(sum(calls), 0)::int AS n FROM agent_usage")).rows[0].n;
  ai.script = [{ status: 500 }];
  await inbound(digits(), 'necesito algo');
  const after = (await pool.query("SELECT COALESCE(sum(calls), 0)::int AS n FROM agent_usage")).rows[0].n;
  assert.equal(after, before + 1);
});

test('plazo total por mensaje: varias rondas lentas no retienen la conversación más allá del plazo', async () => {
  config.agent.totalTimeoutMs = 400;
  const from = digits();
  ai.script = [callTool('consultar_servicios', {}, { delayMs: 250 }), callTool('consultar_servicios', {}, { delayMs: 250 }), say('tarde')];
  const t0 = Date.now();
  await inbound(from, 'qué servicios hay');
  assert.ok(Date.now() - t0 < 2500, 'no espera las tres rondas');
  assert.match(await lastBot(from), /asistente automático no está disponible/);
});

test('producción: sin lista de piloto el agente no atiende a nadie, aunque esté activado', async () => {
  config.env = 'production';
  const from = digits();
  ai.script = [say('no debería usarse')];
  await inbound(from, 'necesito algo');
  assert.equal(ai.calls.length, 0);
  assert.match(await lastBot(from), /No entendí tu mensaje/);
  config.agent.pilotPhones = [`+${from}`];
  await inbound(from, 'necesito algo otra vez');
  assert.equal(ai.calls.length, 1, 'con piloto sí');
});

test('identidad: el teléfono guardado con espacios o guiones sigue coincidiendo con el del chat', async () => {
  const t = await titularConCita(day(10), '08:00', { status: 'PENDIENTE' });
  const formatted = `${t.phone.slice(0, 3)} ${t.phone.slice(3, 6)}-${t.phone.slice(6)}`;
  await pool.query('UPDATE patients SET phone = $1 WHERE document_number = $2', [formatted, t.documentNumber]);
  ai.script = [callTool('consultar_mis_citas', { documentNumber: t.documentNumber })];
  await inbound(t.chat, 'mis citas');
  assert.ok((await lastBot(t.chat)).includes(t.code));
});
