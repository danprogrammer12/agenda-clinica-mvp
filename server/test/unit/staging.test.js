// Verificador de staging: función pura, sin base de datos ni proveedores. Debe señalar lo que falta y NUNCA exponer valores.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'secreto-exclusivo-de-pruebas-0123456789abcdef';
process.env.DATABASE_URL ||= 'postgresql://sin-uso@127.0.0.1:1/sin-uso';

const { stagingChecks } = await import('../../src/readiness-staging.js');

const baseConfig = (over = {}) => ({
  env: 'staging', databaseUrl: 'postgresql://salutis_app:CLAVE-SECRETA@staging-db.ejemplo.test:5432/postgres', demoMode: true,
  publicBaseUrl: 'https://staging.ejemplo.test', webOrigin: 'https://staging.ejemplo.test', dbSsl: { rejectUnauthorized: true },
  otpTestProvider: false, captchaTestProvider: false, mfaEnforce: 'all',
  agent: { pilotPhones: ['+573000000001'], allowAll: false, enabled: false }, retention: { conversationDays: 0 }, ...over,
});
const fullEnv = {
  PRODUCTION_DB_HOST: 'prod-db.ejemplo.test', TRUST_PROXY: '1', DB_SSL_CA: 'x', WHATSAPP_ACCESS_TOKEN: 'TOKEN-SECRETO-META', WHATSAPP_PHONE_NUMBER_ID: '1',
  WHATSAPP_BUSINESS_ACCOUNT_ID: '2', WHATSAPP_APP_SECRET: 'SECRETO-APP', WHATSAPP_VERIFY_TOKEN: 'v', OPENAI_API_KEY: 'sk-SECRETA', OPENAI_MODEL: 'm',
};
const failing = (checks) => checks.filter((c) => !c.ok && c.bloqueante).map((c) => c.texto);

test('staging: sin variables, señala los requisitos bloqueantes que faltan', () => {
  const missing = failing(stagingChecks(baseConfig({ env: 'development', demoMode: false, publicBaseUrl: 'http://localhost', agent: { pilotPhones: [], allowAll: true, enabled: false } }), {}));
  for (const piece of ['NODE_ENV=staging', 'DEMO_MODE=true', 'PUBLIC_BASE_URL', 'TRUST_PROXY', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_APP_SECRET', 'OPENAI_API_KEY', 'AGENT_PILOT_PHONES', 'AGENT_ALLOW_ALL', 'DISTINTA de la de producción']) {
    assert.ok(missing.some((t) => t.includes(piece)), piece);
  }
});

test('staging: ningún texto del informe contiene valores de variables (claves, tokens, contraseñas ni teléfonos)', () => {
  const all = JSON.stringify(stagingChecks(baseConfig(), fullEnv));
  for (const secret of ['TOKEN-SECRETO-META', 'SECRETO-APP', 'sk-SECRETA', 'CLAVE-SECRETA', '+573000000001', 'staging-db.ejemplo.test', 'prod-db.ejemplo.test']) {
    assert.ok(!all.includes(secret), `no debe aparecer: ${secret}`);
  }
});

test('staging: la base de datos no puede ser la de producción', () => {
  const same = stagingChecks(baseConfig(), { ...fullEnv, PRODUCTION_DB_HOST: 'staging-db.ejemplo.test' });
  assert.ok(failing(same).some((t) => t.includes('DISTINTA')));
  const noHint = stagingChecks(baseConfig(), { ...fullEnv, PRODUCTION_DB_HOST: '' });
  assert.ok(failing(noHint).some((t) => t.includes('DISTINTA')), 'sin PRODUCTION_DB_HOST no se puede comprobar: es bloqueante');
});

test('staging: los teléfonos del piloto deben estar en formato internacional', () => {
  const bad = stagingChecks(baseConfig({ agent: { pilotPhones: ['3001234567'], allowAll: false, enabled: false } }), fullEnv);
  assert.ok(failing(bad).some((t) => t.includes('AGENT_PILOT_PHONES')));
});
