import test from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'secreto-exclusivo-de-pruebas-0123456789abcdef';
process.env.DATABASE_URL ||= 'postgresql://sin-uso@127.0.0.1:1/sin-uso';

const { CONTACT_MANDATORY_FROM, declaresContactAuthorization, whatsappDigits } = await import('../../src/modules/appointments/manual-notice.js');
const { config } = await import('../../src/config.js');

test('teléfono para WhatsApp: celular colombiano de 10 dígitos → 57…; internacionales con «+»; inválidos → null', () => {
  assert.equal(whatsappDigits('3001234567'), '573001234567');
  assert.equal(whatsappDigits('300 123 4567'), '573001234567');
  assert.equal(whatsappDigits('+57 300 123 4567'), '573001234567');
  assert.equal(whatsappDigits('+1 305 555 0123'), '13055550123');
  assert.equal(whatsappDigits('0034 612 345 678'), '34612345678');
  assert.equal(whatsappDigits('573001234567'), '573001234567');
  assert.equal(whatsappDigits('601 234 5678'), '576012345678');
  for (const bad of ['123', '', null, undefined, 'abc', '+0 300 123 4567', '2001234567', '13055550123', '30012345678901234']) assert.equal(whatsappDigits(bad), null, String(bad));
});

test('versión del texto: desde «borrador-2026-11b» el contacto es obligatorio; las anteriores no lo declaran', () => {
  assert.equal(declaresContactAuthorization('borrador-2026-11'), false);
  assert.equal(declaresContactAuthorization(null), false);
  assert.equal(declaresContactAuthorization(undefined), false);
  assert.equal(declaresContactAuthorization(CONTACT_MANDATORY_FROM), true);
  assert.equal(declaresContactAuthorization('borrador-2026-12'), true);
  assert.equal(declaresContactAuthorization('v1.0'), true);
});

test('la versión vigente del texto ya exige el contacto y cabe en el registro de consentimiento (≤ 20 caracteres)', () => {
  assert.equal(declaresContactAuthorization(config.consentVersion), true);
  assert.ok(config.consentVersion.length <= 20);
});
