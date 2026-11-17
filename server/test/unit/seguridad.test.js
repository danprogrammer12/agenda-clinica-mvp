// Fase 0: piezas de seguridad sin base de datos.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'secreto-exclusivo-de-pruebas-0123456789abcdef';
process.env.DATABASE_URL ||= 'postgresql://sin-uso@127.0.0.1:1/sin-uso';

const { base32Decode, base32Encode, codeAt, currentStep, verifyCode, otpauthUri, generateSecret } = await import('../../src/lib/totp.js');
const { seal, open } = await import('../../src/lib/secret-box.js');
const { trustProxyValue } = await import('../../src/app.js');

// RFC 6238, apéndice B: clave ASCII "12345678901234567890" (SHA-1). Los vectores son de 8 dígitos;
// los 6 últimos son el código de 6 dígitos.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

test('TOTP cumple los vectores del RFC 6238', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(codeAt(RFC_SECRET, Math.floor(59 / 30)), '287082');
  assert.equal(codeAt(RFC_SECRET, Math.floor(1111111109 / 30)), '081804');
  assert.equal(codeAt(RFC_SECRET, Math.floor(1234567890 / 30)), '005924');
  assert.equal(codeAt(RFC_SECRET, Math.floor(2000000000 / 30)), '279037');
});

test('TOTP: tolera ±1 intervalo, rechaza códigos viejos y no reutiliza el mismo intervalo', () => {
  const secret = generateSecret();
  const now = Date.now();
  const step = currentStep(now);
  assert.equal(verifyCode(secret, codeAt(secret, step), { now }), step);
  assert.equal(verifyCode(secret, codeAt(secret, step - 1), { now }), step - 1);
  assert.equal(verifyCode(secret, codeAt(secret, step - 3), { now }), null, 'un código de hace 90 s ya no sirve');
  assert.equal(verifyCode(secret, codeAt(secret, step), { now, lastStep: step }), null, 'no se acepta dos veces');
  assert.equal(verifyCode(secret, 'abc123', { now }), null);
  assert.deepEqual(base32Decode(base32Encode(Buffer.from([1, 2, 3, 250]))), Buffer.from([1, 2, 3, 250]));
  assert.match(otpauthUri({ secret, account: 'qa_admin' }), /^otpauth:\/\/totp\/SALUTIS%3Aqa_admin\?secret=[A-Z2-7]+&issuer=SALUTIS/);
});

test('secretos cifrados: ida y vuelta, y un texto alterado se rechaza', () => {
  const sealed = seal('CLAVE-TOTP');
  assert.notEqual(sealed, 'CLAVE-TOTP');
  assert.equal(open(sealed), 'CLAVE-TOTP');
  assert.notEqual(seal('CLAVE-TOTP'), sealed, 'cada cifrado usa un vector distinto');
  const parts = sealed.split('.');
  parts[3] = Buffer.from('otro texto').toString('base64url');
  assert.throws(() => open(parts.join('.')));
});

test('TRUST_PROXY: número de saltos, booleanos o lista de redes', () => {
  assert.equal(trustProxyValue('1'), 1);
  assert.equal(trustProxyValue('true'), true);
  assert.equal(trustProxyValue('false'), false);
  assert.equal(trustProxyValue('loopback, 10.0.0.0/8'), 'loopback, 10.0.0.0/8');
});

test('el registro estructurado omite datos sensibles', async () => {
  const { log } = await import('../../src/lib/logger.js');
  const lines = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => { lines.push(String(chunk)); return true; };
  try {
    log.error('prueba', { requestId: 'abc12345', password: 'x', documentNumber: '123', phone: '300', ok: 1 });
  } finally {
    process.stderr.write = original;
  }
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.requestId, 'abc12345');
  assert.equal(entry.password, '[omitido]');
  assert.equal(entry.documentNumber, '[omitido]');
  assert.equal(entry.phone, '[omitido]');
  assert.equal(entry.ok, 1);
});
