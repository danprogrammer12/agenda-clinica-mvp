// Canal público de atención por WhatsApp: configuración institucional, botón en la consulta y la gestión, y vinculación de conversaciones.
// Abrir WhatsApp NO modifica ninguna cita: estas pruebas lo verifican junto con la privacidad del mensaje y los permisos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, appointmentId, day, expect, fixture, login, newPhone, patient, pool, request, start, stop } from './helpers.js';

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

after(async () => {
  await api('/staff/communications/settings', { method: 'PUT', cookie: admin, body: { whatsapp_contact: { enabled: false, phone: '' } } });
  await stop();
});

const put = (cookie, whatsapp_contact) => api('/staff/communications/settings', { method: 'PUT', cookie, body: { whatsapp_contact } });
const getSettings = async () => expect(await api('/staff/communications/settings', { cookie: admin }), 200).settings.whatsapp_contact;
const lookup = async (code, documentNumber) => expect(await api('/public/requests/lookup', { method: 'POST', body: { code, documentNumber } }), 200);
const statusOf = async (code) => (await pool.query('SELECT status FROM appointments WHERE code = $1', [code])).rows[0].status;
const setStatus = (code, status) => pool.query('UPDATE appointments SET status = $2 WHERE code = $1', [code, status]);

async function newRequest(dayOffset, time = '08:00') {
  const person = patient();
  const sent = expect(await request(fx, day(dayOffset), time, person), 201);
  return { person, code: sent.code, token: sent.managePath.split('/').pop() };
}

test('permisos: solo quien administra comunicaciones cambia la configuración; quien no ve el módulo no la lee', async () => {
  assert.equal((await put(recepcion, { enabled: false })).status, 403);
  assert.equal((await put(consulta, { enabled: false })).status, 403);
  assert.equal((await put(profesional, { enabled: false })).status, 403);
  assert.equal((await api('/staff/communications/settings', { cookie: consulta })).status, 403);
  assert.equal((await api('/staff/communications/settings', { cookie: recepcion })).status, 200);
  assert.equal((await put(coord, { enabled: false })).status, 200);
  assert.equal((await put(admin, { enabled: false })).status, 200);
  assert.equal((await api('/staff/communications/settings')).status, 401);
});

test('validación: número, mensajes y campos desconocidos; lo inválido nunca se guarda', async () => {
  const before = await getSettings();
  const bad = [
    { enabled: true, phone: '' },
    { enabled: true, phone: '12345' },
    { enabled: true, phone: '573001234567' },
    { enabled: true, phone: '+57 300 123 456' },
    { enabled: true, phone: '300 123 4567', messages: { consulta: 'Hola, mi solicitud de cita, sin el marcador del código.' } },
    { enabled: true, phone: '300 123 4567', messages: { consulta: 'Mi código {codigo}. Entre a https://salutis.test/cita/abc para ver todo.' } },
    { enabled: true, phone: '300 123 4567', messages: { gestion: 'Mi código {codigo} y mi documento 1234567890 para reprogramar.' } },
    { enabled: true, phone: '300 123 4567', messages: { nueva_cita: 'Hola {codigo}, soy {nombre} y quiero una cita.' } },
    { enabled: true, phone: '300 123 4567', url: 'https://wa.me/573000000000' }, // enlaces escritos a mano: no existen
    { phone: '300 123 4567' },
  ];
  for (const body of bad) assert.equal((await put(admin, body)).status, 400, JSON.stringify(body));
  assert.deepEqual(await getSettings(), before);
});

test('guardar: normaliza el número (+57), conserva las plantillas y queda auditado', async () => {
  const res = expect(await put(admin, { enabled: true, phone: '(300) 123-4567' }), 200);
  assert.equal(res.settings.whatsapp_contact.phone, '+573001234567');
  assert.equal(res.settings.whatsapp_contact.enabled, true);
  assert.match(res.settings.whatsapp_contact.messages.consulta, /Mi código es \{codigo\}\.$/);
  assert.match(res.settings.whatsapp_contact.messages.gestion, /reprogramación o cancelación\.$/);
  const { rows: [log] } = await pool.query(
    "SELECT username, detail FROM audit_logs WHERE action = 'CAMBIAR_AJUSTES_COMUNICACIONES' ORDER BY id DESC LIMIT 1",
  );
  assert.equal(log.username, 'qa_admin');
  assert.equal(log.detail.whatsapp_contact.phone, '+573001234567');

  // Un número internacional válido y plantillas propias.
  const intl = expect(await put(coord, {
    enabled: true, phone: '+1 305 555 0123',
    messages: { consulta: 'Hola, consulto mi solicitud {codigo}, gracias.' },
  }), 200);
  assert.equal(intl.settings.whatsapp_contact.phone, '+13055550123');
  assert.equal(intl.settings.whatsapp_contact.messages.consulta, 'Hola, consulto mi solicitud {codigo}, gracias.');
  expect(await put(admin, { enabled: true, phone: '300 123 4567', messages: { consulta: 'Hola, quiero consultar el estado de mi solicitud de cita en Salutis. Mi código es {codigo}.' } }), 200);
});

test('consulta pública: sin configurar no hay botón; el número no sale por /public/config', async () => {
  expect(await put(admin, { enabled: false }), 200);
  const a = await newRequest(40);
  assert.equal((await lookup(a.code, a.person.documentNumber)).whatsappContact, null);
  const cfg = expect(await api('/public/config'), 200);
  assert.equal(JSON.stringify(cfg).includes('573001234567'), false);
  assert.equal('whatsappContact' in cfg || 'whatsapp' in cfg, false);
});

test('consulta pública: botón con el código precargado y SIN datos personales; no cambia el estado', async () => {
  expect(await put(admin, { enabled: true, phone: '300 123 4567' }), 200);
  const a = await newRequest(41);
  const before = await statusOf(a.code);
  const r = await lookup(a.code, a.person.documentNumber);
  assert.equal(r.whatsappContact.intent, 'consulta');
  assert.equal(r.whatsappContact.number, '+57 300 123 4567');
  const url = new URL(r.whatsappContact.url);
  assert.equal(`${url.origin}${url.pathname}`, 'https://wa.me/573001234567');
  const text = url.searchParams.get('text');
  assert.equal(text, `Hola, quiero consultar el estado de mi solicitud de cita en Salutis. Mi código es ${a.code}.`);
  for (const secret of [a.person.documentNumber, a.person.phone, a.person.email, a.person.firstNames, a.person.lastNames, a.token, '/cita/']) {
    assert.equal(r.whatsappContact.url.includes(encodeURIComponent(secret)) || text.includes(secret), false, `no debe llevar ${secret}`);
  }
  // Ver la consulta y abrir el enlace no cambia nada: el estado sigue igual.
  assert.equal(await statusOf(a.code), before);
});

test('estados: mensaje de consulta, mensaje de nueva cita y ningún botón en Atendida', async () => {
  expect(await put(admin, { enabled: true, phone: '300 123 4567' }), 200);
  const a = await newRequest(42);
  const expected = {
    PENDIENTE: 'consulta', EN_GESTION: 'consulta', INFO_SOLICITADA: 'consulta', CONFIRMADA: 'consulta',
    REGISTRADA_EN_SALUDSYSTEM12: 'consulta', REPROGRAMADA: 'consulta',
    RECHAZADA: 'nueva_cita', CANCELADA: 'nueva_cita', NO_ASISTIO: 'nueva_cita', ATENDIDA: null,
  };
  for (const [status, intent] of Object.entries(expected)) {
    await setStatus(a.code, status);
    const r = await lookup(a.code, a.person.documentNumber);
    assert.equal(r.status, status);
    assert.equal(r.whatsappContact?.intent ?? null, intent, status);
    if (intent === 'nueva_cita') {
      const text = new URL(r.whatsappContact.url).searchParams.get('text');
      assert.match(text, /nueva cita/);
      assert.doesNotMatch(text, /reprogramaci|cancelaci/);
    }
  }
});

test('gestión con el enlace privado: mensaje de gestión; cancelar sigue siendo la operación autorizada del portal', async () => {
  expect(await put(admin, { enabled: true, phone: '300 123 4567' }), 200);
  const a = await newRequest(43);
  const auth = { token: a.token, documentNumber: a.person.documentNumber };
  const view = expect(await api('/public/manage/view', { method: 'POST', body: auth }), 200);
  assert.equal(view.whatsappContact.intent, 'gestion');
  const text = new URL(view.whatsappContact.url).searchParams.get('text');
  assert.equal(text, `Hola, necesito ayuda con mi solicitud de cita en Salutis. Mi código es ${a.code}. Quisiera consultar sobre una reprogramación o cancelación.`);
  assert.equal(text.includes(a.token), false);
  assert.equal(await statusOf(a.code), 'PENDIENTE', 'ver la gestión o abrir WhatsApp no cancela ni reprograma');

  // La cancelación se registra solo por la operación de Salutis (con auditoría), y después el mensaje cambia a «nueva cita».
  const cancelled = expect(await api('/public/manage/cancel', { method: 'POST', body: { ...auth, reason: 'Ya no puedo asistir' } }), 200);
  assert.equal(cancelled.status, 'CANCELADA');
  assert.equal(cancelled.whatsappContact.intent, 'nueva_cita');
  const { rows } = await pool.query("SELECT 1 FROM audit_logs WHERE action = 'CANCELAR' AND entity_id = $1", [a.code]);
  assert.ok(rows.length >= 1);
});

test('configuración dañada o desactivada: la API no devuelve botón (revalida cada vez)', async () => {
  expect(await put(admin, { enabled: true, phone: '300 123 4567' }), 200);
  const a = await newRequest(44);
  assert.ok((await lookup(a.code, a.person.documentNumber)).whatsappContact);
  const original = (await pool.query("SELECT value FROM settings WHERE key = 'whatsapp_contact'")).rows[0].value;
  try {
    for (const broken of [
      { ...original, phone: '12345' },
      { ...original, phone: '' },
      { ...original, messages: { ...original.messages, consulta: 'Sin marcador de código' } },
      { ...original, messages: { ...original.messages, consulta: 'Documento 1234567890 y {codigo}' } },
      { enabled: 'si', phone: '+573001234567', messages: original.messages },
      { ...original, enabled: false },
    ]) {
      await pool.query("UPDATE settings SET value = $1 WHERE key = 'whatsapp_contact'", [JSON.stringify(broken)]);
      assert.equal((await lookup(a.code, a.person.documentNumber)).whatsappContact, null, JSON.stringify(broken).slice(0, 80));
    }
  } finally {
    await pool.query("UPDATE settings SET value = $1 WHERE key = 'whatsapp_contact'", [JSON.stringify(original)]);
  }
  assert.ok((await lookup(a.code, a.person.documentNumber)).whatsappContact);
});

test('el número público no depende de las credenciales de Meta ni las expone', async () => {
  const res = await api('/staff/communications/settings', { cookie: admin });
  const text = JSON.stringify(res.body);
  assert.equal(res.status, 200);
  assert.equal(/phoneNumberId|accessToken|appSecret|verifyToken|businessAccountId/i.test(text), false);
});

test('conversaciones: el código SOL-… escrito por el paciente se vincula en solo lectura y respeta los permisos', async () => {
  const a = await newRequest(45);
  const b = await newRequest(46, '08:30');
  const phone = `+57${newPhone()}`;
  const { rows: [conv] } = await pool.query('INSERT INTO conversations (contact, status, unread_count) VALUES ($1, $2, 1) RETURNING id', [phone, 'ESPERA_ASESOR']);
  const add = (direction, sender, body) => pool.query('INSERT INTO conversation_messages (conversation_id, direction, sender, body) VALUES ($1,$2,$3,$4)', [conv.id, direction, sender, body]);
  await add('ENTRANTE', 'PACIENTE', `Hola, mi código es ${a.code.toLowerCase()} y también ${b.code}. Código falso SOL-999999 y SOL-12 y XSOL-000001`);
  await add('SALIENTE', 'BOT', `Mensaje del sistema que menciona SOL-000002 y no cuenta`);

  const detail = expect(await api(`/staff/conversations/${conv.id}`, { cookie: recepcion }), 200);
  assert.deepEqual(detail.requests.map((r) => r.code).sort(), [a.code, b.code].sort());
  for (const r of detail.requests) {
    assert.deepEqual(Object.keys(r).sort(), ['code', 'id', 'status'], 'solo código, identificador y estado');
    assert.equal(r.id, await appointmentId(r.code));
  }
  // Mencionar un código no asocia al paciente ni verifica su identidad.
  const { rows: [after] } = await pool.query('SELECT patient_id FROM conversations WHERE id = $1', [conv.id]);
  assert.equal(after.patient_id, null);
  assert.equal(JSON.stringify(detail.requests).includes(a.person.documentNumber), false);

  // Sin permiso para la bandeja no hay acceso; el código no sustituye ninguna autenticación.
  assert.equal((await api(`/staff/conversations/${conv.id}`, { cookie: consulta })).status, 403);
  assert.equal((await api(`/staff/conversations/${conv.id}`, { cookie: profesional })).status, 403);
  assert.equal((await api(`/staff/conversations/${conv.id}`)).status, 401);
  assert.equal((await api('/public/requests/lookup', { method: 'POST', body: { code: a.code, documentNumber: '00000000' } })).status, 404);
});
