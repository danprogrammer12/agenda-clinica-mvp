import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'secreto-exclusivo-de-pruebas-0123456789abcdef';
process.env.DATABASE_URL ||= 'postgresql://sin-uso@127.0.0.1:1/sin-uso';

const {
  buildWhatsappContact, DEFAULT_MESSAGES, displayWhatsappPhone, messageKeyFor, normalizeWhatsappPhone, validateMessageTemplate, validateWhatsappContact,
} = await import('../../src/modules/communications/whatsapp-contact.js');

const fails = (fn, re) => assert.throws(fn, (e) => e.status === 400 && (!re || re.test(e.message)));

test('número: celular y fijo colombianos de 10 dígitos se normalizan con +57', () => {
  assert.equal(normalizeWhatsappPhone('300 123 4567'), '+573001234567');
  assert.equal(normalizeWhatsappPhone('(300) 123-4567'), '+573001234567');
  assert.equal(normalizeWhatsappPhone('3001234567'), '+573001234567');
  assert.equal(normalizeWhatsappPhone('601 234 5678'), '+576012345678');
  assert.equal(normalizeWhatsappPhone('+57 300 123 4567'), '+573001234567');
  assert.equal(displayWhatsappPhone('+573001234567'), '+57 300 123 4567');
});

test('número: acepta internacionales con «+» o «00» y rechaza los inválidos', () => {
  assert.equal(normalizeWhatsappPhone('+1 305 555 0123'), '+13055550123');
  assert.equal(normalizeWhatsappPhone('00 34 612 345 678'), '+34612345678');
  fails(() => normalizeWhatsappPhone(''));
  fails(() => normalizeWhatsappPhone('12345'));
  fails(() => normalizeWhatsappPhone('573001234567'), /10 dígitos|indicativo/); // sin «+»: ambiguo, se pide el formato claro
  fails(() => normalizeWhatsappPhone('+57 300 123 456'), /colombiano/);
  fails(() => normalizeWhatsappPhone('+0 305 555 0123'));
  fails(() => normalizeWhatsappPhone('+1 305 555 0123 4567 89'));
  fails(() => normalizeWhatsappPhone('abc 300 123 4567'));
  fails(() => normalizeWhatsappPhone('200 123 4567')); // 10 dígitos que no son celular ni fijo colombiano
});

test('mensajes: solo {codigo}; sin enlaces, correos, documentos ni teléfonos', () => {
  for (const [key, text] of Object.entries(DEFAULT_MESSAGES)) assert.equal(validateMessageTemplate(key, text), text);
  fails(() => validateMessageTemplate('m', 'Hola, necesito ayuda con mi solicitud.'), /\{codigo\}/);
  fails(() => validateMessageTemplate('m', 'Hola {codigo} y {nombre}'), /único marcador/);
  fails(() => validateMessageTemplate('m', 'Hola {codigo} {'), /único marcador/);
  fails(() => validateMessageTemplate('m', 'Mi código {codigo}, ver https://salutis.test/cita/abc'), /enlaces/);
  fails(() => validateMessageTemplate('m', 'Mi código {codigo}. Escriba a persona@correo.com'), /enlaces|correos/);
  fails(() => validateMessageTemplate('m', 'Mi código {codigo}. Mi documento 1234567890'), /documentos|teléfonos/);
  fails(() => validateMessageTemplate('m', 'Mi código {codigo}. Llámeme al 300 123 4567'), /documentos|teléfonos/);
  fails(() => validateMessageTemplate('m', '{codigo}'), /entre 10 y 300/);
  fails(() => validateMessageTemplate('m', `${'a'.repeat(300)} {codigo}`));
});

test('ajuste completo: activado exige número; desactivado puede ir vacío; completa los mensajes que falten', () => {
  fails(() => validateWhatsappContact({ enabled: true, phone: '' }), /número/);
  fails(() => validateWhatsappContact({ phone: '3001234567' }));
  const off = validateWhatsappContact({ enabled: false, phone: '' });
  assert.deepEqual(off, { enabled: false, phone: '', messages: { ...DEFAULT_MESSAGES } });
  const on = validateWhatsappContact({ enabled: true, phone: '300 123 4567', messages: { consulta: 'Hola, mi código de solicitud es {codigo} y quiero consultarla.' } });
  assert.equal(on.phone, '+573001234567');
  assert.equal(on.messages.gestion, DEFAULT_MESSAGES.gestion);
});

test('estados: el mensaje correcto para cada estado y ninguno para Atendida', () => {
  for (const s of ['PENDIENTE', 'EN_GESTION', 'INFO_SOLICITADA', 'CONFIRMADA', 'REGISTRADA_EN_SALUDSYSTEM12', 'REPROGRAMADA']) {
    assert.equal(messageKeyFor(s, 'consulta'), 'consulta', s);
    assert.equal(messageKeyFor(s, 'gestion'), 'gestion', s);
  }
  for (const s of ['RECHAZADA', 'CANCELADA', 'NO_ASISTIO']) {
    assert.equal(messageKeyFor(s, 'consulta'), 'nueva_cita', s);
    assert.equal(messageKeyFor(s, 'gestion'), 'nueva_cita', s);
  }
  assert.equal(messageKeyFor('ATENDIDA', 'consulta'), null);
  assert.equal(messageKeyFor('INVENTADO', 'consulta'), null);
});

test('enlace: se genera desde el número validado, con el código y sin otros datos', () => {
  const settings = { whatsapp_contact: validateWhatsappContact({ enabled: true, phone: '3001234567', messages: {} }) };
  const c = buildWhatsappContact(settings, { code: 'SOL-000123', status: 'PENDIENTE', context: 'consulta' });
  assert.equal(c.number, '+57 300 123 4567');
  assert.equal(c.intent, 'consulta');
  const url = new URL(c.url);
  assert.equal(url.origin + url.pathname, 'https://wa.me/573001234567');
  const text = url.searchParams.get('text');
  assert.equal(text, DEFAULT_MESSAGES.consulta.replace('{codigo}', 'SOL-000123'));
  assert.doesNotMatch(c.url, /cita%2F|token|documento/i);
  assert.equal(buildWhatsappContact(settings, { code: 'SOL-000123', status: 'CANCELADA', context: 'gestion' }).intent, 'nueva_cita');
  assert.equal(buildWhatsappContact(settings, { code: 'SOL-000123', status: 'ATENDIDA', context: 'consulta' }), null);
});

test('enlace: desactivado, sin número, datos corruptos o código inválido = sin botón', () => {
  const ok = validateWhatsappContact({ enabled: true, phone: '3001234567', messages: {} });
  const ask = (cfg, over = {}) => buildWhatsappContact({ whatsapp_contact: cfg }, { code: 'SOL-000123', status: 'PENDIENTE', context: 'consulta', ...over });
  assert.ok(ask(ok));
  assert.equal(ask({ ...ok, enabled: false }), null);
  assert.equal(ask({ ...ok, phone: '' }), null);
  assert.equal(ask({ ...ok, phone: '12345' }), null);
  assert.equal(ask({ ...ok, messages: { ...ok.messages, consulta: 'sin marcador' } }), null);
  assert.equal(ask({ ...ok, messages: { ...ok.messages, consulta: 'Mi documento 1234567890 {codigo}' } }), null);
  assert.equal(ask(undefined), null);
  assert.equal(ask(ok, { code: "SOL-1'; DROP" }), null);
  assert.equal(ask(ok, { code: 'XYZ-000123' }), null);
});
