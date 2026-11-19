// Verificación final del canal de WhatsApp: permisos al vincular solicitudes desde Conversaciones, el código como NO autenticación,
// enlaces con números colombianos e internacionales y desactivación en todas las respuestas públicas.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { config } from '../../src/config.js';
import { api, apiBaseUrl, appointmentId, day, expect, fixture, login, newPhone, ownerPool, patient, pool, request, start, stop } from './helpers.js';

let admin;
let recepcion;
let consulta;
let profesional;
let fx;
let fx2;
const saved = {};

before(async () => {
  await start();
  [admin, recepcion, consulta, profesional] = await Promise.all(['admin', 'recepcion', 'consulta', 'profesional'].map((r) => login(r)));
  fx = await fixture(admin);
  fx2 = await fixture(admin, { site: fx.site, service: fx.service }); // otro profesional del mismo servicio y sede
  saved.whatsapp = { ...config.whatsapp };
  Object.assign(config.whatsapp, { phoneNumberId: 'PHONEID', accessToken: 'token-prueba-verif', apiBase: 'http://127.0.0.1:1', appSecret: 'secreto-verif-prueba', verifyToken: 'v' });
});

after(async () => {
  Object.assign(config.whatsapp, saved.whatsapp);
  await api('/staff/communications/settings', { method: 'PUT', cookie: admin, body: { whatsapp_contact: { enabled: false, phone: '' } } });
  await stop();
});

const put = (whatsapp_contact) => api('/staff/communications/settings', { method: 'PUT', cookie: admin, body: { whatsapp_contact } });
const lookup = async (a) => expect(await api('/public/requests/lookup', { method: 'POST', body: { code: a.code, documentNumber: a.person.documentNumber } }), 200);
const manage = (action, body) => api(`/public/manage/${action}`, { method: 'POST', body });

async function newRequest(dayOffset, time = '08:00', over = {}) {
  const person = patient();
  const sent = expect(await request(fx, day(dayOffset), time, { ...person, ...over }), 201);
  return { person, code: sent.code, token: sent.managePath.split('/').pop(), id: await appointmentId(sent.code) };
}
const auth = (a) => ({ token: a.token, documentNumber: a.person.documentNumber });

async function conversationMentioning(codes) {
  const { rows: [c] } = await pool.query("INSERT INTO conversations (contact, status, unread_count) VALUES ($1, 'ESPERA_ASESOR', 1) RETURNING id", [`+57${newPhone()}`]);
  await pool.query(
    "INSERT INTO conversation_messages (conversation_id, direction, sender, body) VALUES ($1, 'ENTRANTE', 'PACIENTE', $2)",
    [c.id, `Hola, necesito ayuda con ${codes.join(' y ')}`],
  );
  return c.id;
}

// ---------------------------------------------------------------- 2. sin appointments:read

test('sin appointments:read: la conversación se abre pero no hay solicitud vinculada ni acceso a ella', async () => {
  const a = await newRequest(20);
  const convId = await conversationMentioning([a.code]);

  // Con permiso: aparece la referencia.
  const withPerm = expect(await api(`/staff/conversations/${convId}`, { cookie: recepcion }), 200);
  assert.deepEqual(withPerm.requests.map((r) => r.code), [a.code]);

  // Un rol que puede leer conversaciones pero NO solicitudes (se asigna temporalmente al usuario de consulta).
  const { rows: [{ id: roleId }] } = await ownerPool().query("INSERT INTO roles (code, name, institution_id, is_system) VALUES ('QA_SOLO_CONVERSACIONES', 'QA solo conversaciones', (SELECT id FROM institutions WHERE key = 'principal'), FALSE) RETURNING id");
  await ownerPool().query("INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE code = 'conversations:read'", [roleId]);
  const { rows: [{ role_id: originalRole }] } = await ownerPool().query("SELECT role_id FROM users WHERE username = 'qa_consulta'");
  await ownerPool().query("UPDATE users SET role_id = $1 WHERE username = 'qa_consulta'", [roleId]);
  try {
    const detail = expect(await api(`/staff/conversations/${convId}`, { cookie: consulta }), 200);
    assert.deepEqual(detail.requests, [], 'sin appointments:read no se devuelve ninguna solicitud vinculada');
    assert.equal((await api(`/staff/appointments/${a.id}`, { cookie: consulta })).status, 403);
    assert.equal((await api('/staff/appointments', { cookie: consulta })).status, 403);
  } finally {
    await ownerPool().query('UPDATE users SET role_id = $1 WHERE username = $2', [originalRole, 'qa_consulta']);
    await ownerPool().query('DELETE FROM roles WHERE id = $1', [roleId]);
  }
  assert.equal((await api(`/staff/conversations/${convId}`, { cookie: consulta })).status, 403, 'restaurado: consulta vuelve a no ver conversaciones');
});

// ---------------------------------------------------------------- 3. rol Profesional

test('Profesional: por defecto no entra a conversaciones; con el permiso solo ve solicitudes de SU agenda', async () => {
  const mine = await newRequest(21);
  const other = await newRequest(21, '09:00', { professionalId: fx2.professional.id });
  assert.notEqual(mine.id, other.id);
  const convId = await conversationMentioning([mine.code, other.code]);

  assert.equal((await api(`/staff/conversations/${convId}`, { cookie: profesional })).status, 403, 'el rol Profesional no tiene conversations:read');

  const { rows: [prev] } = await ownerPool().query("SELECT id, professional_id FROM users WHERE username = 'qa_profesional'");
  const { rows: [{ id: roleId }] } = await ownerPool().query("SELECT id FROM roles WHERE code = 'PROFESIONAL'");
  await ownerPool().query("INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE code = 'conversations:read' ON CONFLICT DO NOTHING", [roleId]);
  try {
    await ownerPool().query("UPDATE users SET professional_id = $1 WHERE id = $2", [fx.professional.id, prev.id]);
    // Alcance RBAC: la conversación no está vinculada a un paciente de su agenda ni asignada a él, así que para el Profesional
    // (alcance limitado a su agenda) no existe. Con la conversación asignada sí la abre, y las solicitudes siguen limitadas a su agenda.
    assert.equal((await api(`/staff/conversations/${convId}`, { cookie: profesional })).status, 404, 'fuera de su alcance: 404');
    await ownerPool().query('UPDATE conversations SET assigned_to = $1 WHERE id = $2', [prev.id, convId]);
    const detail = expect(await api(`/staff/conversations/${convId}`, { cookie: profesional }), 200);
    assert.deepEqual(detail.requests.map((r) => r.code), [mine.code], 'solo la solicitud de su agenda');
    assert.equal((await api(`/staff/appointments/${mine.id}`, { cookie: profesional })).status, 200);
    assert.equal((await api(`/staff/appointments/${other.id}`, { cookie: profesional })).status, 404, 'la de otro profesional no se puede abrir');

    // Profesional sin agenda asignada: no ve ninguna.
    await ownerPool().query('UPDATE users SET professional_id = NULL WHERE id = $1', [prev.id]);
    assert.deepEqual(expect(await api(`/staff/conversations/${convId}`, { cookie: profesional }), 200).requests, []);
  } finally {
    await ownerPool().query('UPDATE users SET professional_id = $1 WHERE id = $2', [prev.professional_id, prev.id]);
    await ownerPool().query('UPDATE conversations SET assigned_to = NULL WHERE id = $1', [convId]);
    await ownerPool().query("DELETE FROM role_permissions WHERE role_id = $1 AND permission_id = (SELECT id FROM permissions WHERE code = 'conversations:read')", [roleId]);
  }
  assert.equal((await api(`/staff/conversations/${convId}`, { cookie: profesional })).status, 403);
});

// ---------------------------------------------------------------- 4. el código no autentica

async function inbound(from, text) {
  const message = { id: `wamid.AUTH${crypto.randomUUID()}`, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } };
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { messages: [message] } }] }] });
  const sig = `sha256=${crypto.createHmac('sha256', config.whatsapp.appSecret).update(body).digest('hex')}`;
  const res = await fetch(`${apiBaseUrl()}/api/webhooks/meta`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig }, body });
  assert.equal(res.status, 200);
}

test('el código de la solicitud no autentica a nadie: ni en la consulta, ni en la gestión, ni por WhatsApp', async () => {
  const a = await newRequest(22);
  const doc = a.person.documentNumber;

  // Consulta pública: el código solo, o con otro documento, no devuelve nada.
  assert.equal((await api('/public/requests/lookup', { method: 'POST', body: { code: a.code } })).status, 400);
  assert.equal((await api('/public/requests/lookup', { method: 'POST', body: { code: a.code, documentNumber: '00000000' } })).status, 404);
  assert.equal((await api('/public/requests/lookup', { method: 'POST', body: { code: '', documentNumber: doc } })).status, 400);
  const miss = await api('/public/requests/lookup', { method: 'POST', body: { code: 'SOL-999999', documentNumber: doc } });
  const wrongDoc = await api('/public/requests/lookup', { method: 'POST', body: { code: a.code, documentNumber: '00000000' } });
  assert.deepEqual(miss.body, wrongDoc.body, 'mismo mensaje si el código no existe o el documento no coincide');
  assert.equal((await lookup(a)).code, a.code);

  // Gestión: el código no sirve como token del enlace privado.
  for (const status of [(await manage('view', { token: a.code.padEnd(43, 'x'), documentNumber: doc })).status, (await manage('cancel', { token: a.code.padEnd(43, 'x'), documentNumber: doc, reason: 'no' })).status]) {
    assert.ok([400, 404].includes(status), `el código no abre la gestión (llegó ${status})`);
  }

  // WhatsApp: escribir el código desde un teléfono NO confirmado no identifica al paciente ni revela su solicitud.
  const from = `57${newPhone()}`;
  await inbound(from, `Hola, mi código es ${a.code}. ¿Cuál es el estado de mi solicitud y a qué hora es?`);
  const { rows: [conv] } = await pool.query('SELECT id, patient_id FROM conversations WHERE contact = $1', [`+${from}`]);
  assert.equal(conv.patient_id, null, 'el código no asocia la conversación al paciente');
  const { rows: bot } = await pool.query("SELECT body FROM conversation_messages WHERE conversation_id = $1 AND sender = 'BOT'", [conv.id]);
  const botText = bot.map((m) => m.body).join('\n');
  assert.ok(botText.length > 0, 'el asistente respondió con el menú');
  for (const secret of [fx.service.name, fx.site.name, fx.professional.fullName, 'PENDIENTE', 'Pendiente de revisión', a.person.firstNames, a.person.documentNumber]) {
    assert.equal(botText.includes(secret), false, `la respuesta automática no debe revelar «${secret}»`);
  }
});

// ---------------------------------------------------------------- 5. números colombianos e internacionales

test('enlace wa.me con celulares y fijos colombianos y con números internacionales', async () => {
  const a = await newRequest(23);
  const cases = [
    ['3001234567', '573001234567', '+57 300 123 4567'],
    ['300 123 4567', '573001234567', '+57 300 123 4567'],
    ['+57 300 123 4567', '573001234567', '+57 300 123 4567'],
    ['601 234 5678', '576012345678', '+57 601 234 5678'],
    ['+1 305 555 0123', '13055550123', '+13055550123'],
    ['+34 612 345 678', '34612345678', '+34612345678'],
    ['0044 7911 123456', '447911123456', '+447911123456'],
    ['+52 55 1234 5678', '525512345678', '+525512345678'],
  ];
  for (const [input, digits, shown] of cases) {
    expect(await put({ enabled: true, phone: input }), 200);
    const c = (await lookup(a)).whatsappContact;
    assert.ok(c, `sin botón para ${input}`);
    const url = new URL(c.url);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.hostname, 'wa.me');
    assert.equal(url.pathname, `/${digits}`, `número guardado para ${input}`);
    assert.match(url.pathname, /^\/[1-9]\d{7,14}$/);
    assert.equal(c.number, shown);
    assert.ok(url.searchParams.get('text').includes(a.code));
  }
  for (const bad of ['12345', '+0 305 555 0123', '573001234567', '+57 300 123 456', '+1 305 555 0123 4567 89', '200 123 4567']) {
    assert.equal((await put({ enabled: true, phone: bad })).status, 400, bad);
  }
  // Tras los rechazos queda guardado el último válido.
  assert.equal((await lookup(a)).whatsappContact.number, '+525512345678');
});

// ---------------------------------------------------------------- 6. desactivar elimina el botón de TODAS las respuestas públicas

test('desactivar el canal quita el botón de la consulta y de toda la gestión por enlace privado', async () => {
  expect(await put({ enabled: true, phone: '300 123 4567' }), 200);
  const on = { view: await newRequest(24), reschedule: await newRequest(25), cancel: await newRequest(26) };

  // Activado: lo llevan la consulta, ver, reprogramar y cancelar.
  assert.ok((await lookup(on.view)).whatsappContact);
  assert.ok(expect(await manage('view', auth(on.view)), 200).whatsappContact);
  assert.ok(expect(await manage('reschedule', { ...auth(on.reschedule), professionalId: fx.professional.id, date: day(27), time: '09:00' }), 200).whatsappContact);
  assert.ok(expect(await manage('cancel', { ...auth(on.cancel), reason: 'Ya no puedo asistir' }), 200).whatsappContact);

  // Desactivado: ninguna respuesta pública lo trae.
  expect(await put({ enabled: false }), 200);
  const off = { view: await newRequest(30), reschedule: await newRequest(31), cancel: await newRequest(32) };
  assert.equal((await lookup(off.view)).whatsappContact, null);
  assert.equal(expect(await manage('view', auth(off.view)), 200).whatsappContact, null);
  assert.equal(expect(await manage('reschedule', { ...auth(off.reschedule), professionalId: fx.professional.id, date: day(33), time: '09:00' }), 200).whatsappContact, null);
  assert.equal(expect(await manage('cancel', { ...auth(off.cancel), reason: 'Ya no puedo asistir' }), 200).whatsappContact, null);
  // Las solicitudes que se consultaron con el canal activado, también.
  assert.equal((await lookup(on.view)).whatsappContact, null);
  assert.equal(expect(await manage('view', auth(on.reschedule)), 200).whatsappContact, null);
  const cfg = expect(await api('/public/config'), 200);
  assert.equal(JSON.stringify(cfg).includes('573001234567'), false);

  // Y vuelve al activarlo: el botón no queda «pegado» en ninguna caché.
  expect(await put({ enabled: true, phone: '300 123 4567' }), 200);
  assert.ok((await lookup(on.view)).whatsappContact);
  assert.ok(expect(await manage('view', auth(on.reschedule)), 200).whatsappContact);
  expect(await put({ enabled: false }), 200);
  assert.equal(expect(await manage('view', auth(on.reschedule)), 200).whatsappContact, null);
});
