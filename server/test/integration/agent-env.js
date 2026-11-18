// Apoyo para las pruebas del agente: servidores de Meta y OpenAI SIMULADOS (pruebas de contrato y de seguridad, no de los proveedores
// reales), mensajes entrantes firmados como los envía Meta y respuestas guionadas del «modelo», incluidas las maliciosas.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { config } from '../../src/config.js';
import { apiBaseUrl, newPhone, pool } from './helpers.js';

export const rnd = () => Math.random().toString(36).slice(2, 10);
export const digits = () => `57${newPhone()}`;

export function fakeServer(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => Promise.resolve(handler(req, res, data ? JSON.parse(data) : null, calls)).catch(() => { res.writeHead(500); res.end('{}'); }));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    calls, url: `http://127.0.0.1:${server.address().port}`, script: [], close: () => new Promise((r) => server.close(r)),
  })));
}

/**
 * Levanta Meta y OpenAI simulados y los conecta a `config`. El guion de OpenAI es una lista de respuestas; un elemento puede ser
 * `{ status }` (error HTTP), una respuesta con `delayMs`, o una función `(body) => respuesta` (para actuar durante la espera).
 */
export async function startFakes() {
  const saved = { whatsapp: { ...config.whatsapp }, agent: { ...config.agent }, env: config.env };
  const fakes = { saved };
  fakes.meta = await fakeServer((req, res, body, calls) => {
    calls.push({ url: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ messages: [{ id: `wamid.SALIDA${calls.length}` }] }));
  });
  fakes.ai = await fakeServer(async (req, res, body, calls) => {
    calls.push({ url: req.url, auth: req.headers.authorization, body });
    let next = fakes.ai.script.shift();
    if (typeof next === 'function') next = await next(body);
    if (!next || next.status) { res.writeHead(next?.status ?? 500, { 'content-type': 'application/json' }); res.end('{"error":{"message":"simulado"}}'); return; }
    const send = () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(next)); };
    if (next.delayMs) setTimeout(send, next.delayMs); else send();
  });
  Object.assign(config.whatsapp, { phoneNumberId: 'PHONEID', accessToken: 'token-agente-prueba', apiBase: fakes.meta.url, appSecret: 'secreto-agente-prueba', verifyToken: 'v' });
  return fakes;
}

export async function stopFakes(fakes) {
  Object.assign(config.whatsapp, fakes.saved.whatsapp);
  Object.assign(config.agent, fakes.saved.agent);
  config.env = fakes.saved.env;
  await fakes.meta.close();
  await fakes.ai.close();
}

/** Configuración del agente para cada prueba (OpenAI simulado, sin piloto, tiempos cortos). */
export function resetAgent(fakes, over = {}) {
  fakes.ai.calls.length = 0;
  fakes.ai.script = [];
  config.env = fakes.saved.env;
  Object.assign(config.agent, fakes.saved.agent, {
    enabled: true, apiKey: 'sk-prueba-simulada', model: 'modelo-de-prueba', baseUrl: fakes.ai.url, pilotPhones: [], timeoutMs: 3000,
    maxMessagesPerMinute: 1000, maxMessagesPerHour: 10000, ...over,
  });
}

// ---- respuestas del «modelo» (formato Chat Completions)
const usage = { total_tokens: 40 };
export const say = (content) => ({ choices: [{ message: { role: 'assistant', content } }], usage });
export const callTool = (name, args, extra = {}) => ({
  choices: [{ message: { role: 'assistant', content: extra.content ?? null, tool_calls: [{ id: `call_${rnd()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage, ...extra.top,
});
/** Atajo: la acción terminal `responder` con una plantilla. */
export const respond = (mensaje, args = {}, extra = {}) => callTool('responder', { mensaje, ...args }, extra);

/** Un mensaje del paciente, como lo envía Meta (firmado). Devuelve el id del mensaje. */
export async function inbound(from, text, { id = `wamid.ENTRA${rnd()}${rnd()}`, timestamp = String(Math.floor(Date.now() / 1000)) } = {}) {
  const message = { id, from, timestamp, type: 'text', text: { body: text } };
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: [message] } }] }] });
  const sig = `sha256=${crypto.createHmac('sha256', config.whatsapp.appSecret).update(body).digest('hex')}`;
  const res = await fetch(`${apiBaseUrl()}/api/webhooks/meta`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body });
  assert.equal(res.status, 200);
  return id;
}

export const convOf = async (from) => (await pool.query('SELECT * FROM conversations WHERE contact = $1 ORDER BY id DESC LIMIT 1', [`+${from}`])).rows[0];
export const botMessages = async (from) => (await pool.query(
  "SELECT m.body FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.contact = $1 AND m.sender = 'BOT' ORDER BY m.created_at, m.id", [`+${from}`],
)).rows.map((r) => r.body);
export const lastBot = async (from) => (await botMessages(from)).at(-1);
export const auditOf = async (action, from) => (await pool.query(
  'SELECT detail FROM audit_logs WHERE action = $1 AND entity_id = (SELECT id::text FROM conversations WHERE contact = $2 ORDER BY id DESC LIMIT 1)', [action, `+${from}`],
)).rows;
export const appointmentsOf = async (person) => (await pool.query(
  `SELECT a.status, a.channel, a.code, a.verification, a.confirmation_evidence FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE p.document_number = $1`, [person.documentNumber],
)).rows;
