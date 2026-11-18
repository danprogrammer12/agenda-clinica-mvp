// Verificación de la configuración de STAGING (entorno separado de producción para las primeras pruebas con proveedores reales).
// Uso: npm run check:staging   (con las variables de staging cargadas)
// Solo informa QUÉ falta: NUNCA imprime valores de variables (claves, tokens, teléfonos ni URL con credenciales).
// Sale con código 1 si falta algún requisito BLOQUEANTE. No se conecta a ningún proveedor.
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { otpChannels } from './modules/integrations/otp-channels.js';

const E164 = /^\+[1-9]\d{7,14}$/;
const has = (env, name) => Boolean(String(env[name] ?? '').trim());

function dbParts(url) {
  try {
    const u = new URL(url);
    return { user: decodeURIComponent(u.username), host: u.hostname };
  } catch {
    return { user: '', host: '' };
  }
}

/** Cada comprobación: { ok, bloqueante, texto }. Función pura: recibe la configuración y el entorno. */
export function stagingChecks(cfg = config, env = process.env) {
  const db = dbParts(cfg.databaseUrl);
  const prodHost = String(env.PRODUCTION_DB_HOST ?? '').trim();
  const pilot = cfg.agent.pilotPhones;
  const otp = otpChannels();
  return [
    { ok: cfg.env === 'staging', bloqueante: true, texto: 'NODE_ENV=staging (separado de producción; el agente exige lista de piloto en este entorno)' },
    { ok: db.user.startsWith('salutis_app'), bloqueante: true, texto: 'DATABASE_URL con el rol salutis_app (no el dueño de las tablas)' },
    { ok: Boolean(prodHost) && db.host !== prodHost, bloqueante: true, texto: 'Base de datos DISTINTA de la de producción: defina PRODUCTION_DB_HOST (solo el host) y debe diferir del host de DATABASE_URL' },
    { ok: cfg.demoMode, bloqueante: true, texto: 'DEMO_MODE=true (aviso visible de datos ficticios: no se usan datos reales de pacientes sin autorización institucional)' },
    { ok: /^https:\/\//.test(cfg.publicBaseUrl), bloqueante: true, texto: 'PUBLIC_BASE_URL con https:// (Meta solo entrega webhooks a una URL HTTPS pública)' },
    { ok: /^https:\/\//.test(cfg.webOrigin), bloqueante: true, texto: 'WEB_ORIGIN con https://' },
    { ok: has(env, 'TRUST_PROXY'), bloqueante: true, texto: 'TRUST_PROXY fijado al número de saltos de proxy (si no, los límites por IP ven la IP del proxy)' },
    { ok: has(env, 'DB_SSL_CA') || cfg.dbSsl === false, bloqueante: false, texto: 'DB_SSL_CA (certificado de la base de datos)' },
    { ok: has(env, 'WHATSAPP_ACCESS_TOKEN'), bloqueante: true, texto: 'WHATSAPP_ACCESS_TOKEN (Meta)' },
    { ok: has(env, 'WHATSAPP_PHONE_NUMBER_ID'), bloqueante: true, texto: 'WHATSAPP_PHONE_NUMBER_ID (Meta)' },
    { ok: has(env, 'WHATSAPP_BUSINESS_ACCOUNT_ID'), bloqueante: false, texto: 'WHATSAPP_BUSINESS_ACCOUNT_ID (WABA: administrar plantillas)' },
    { ok: has(env, 'WHATSAPP_APP_SECRET'), bloqueante: true, texto: 'WHATSAPP_APP_SECRET (firma de los webhooks de Meta)' },
    { ok: has(env, 'WHATSAPP_VERIFY_TOKEN'), bloqueante: true, texto: 'WHATSAPP_VERIFY_TOKEN (verificación de la suscripción del webhook)' },
    { ok: otp.length > 0, bloqueante: true, texto: 'Un canal de códigos (OTP) configurado: plantilla de autenticación aprobada de WhatsApp o SMS (el paso de verificación del agente lo necesita)' },
    { ok: has(env, 'OPENAI_API_KEY'), bloqueante: true, texto: 'OPENAI_API_KEY (cuenta con límite de gasto)' },
    { ok: has(env, 'OPENAI_MODEL'), bloqueante: true, texto: 'OPENAI_MODEL (lo elige la Clínica; sin valor por defecto)' },
    { ok: pilot.length > 0 && pilot.every((p) => E164.test(p)), bloqueante: true, texto: `AGENT_PILOT_PHONES con teléfonos del equipo en formato +57… (hay ${pilot.length}; en staging el agente no atiende sin esta lista)` },
    { ok: !cfg.agent.allowAll, bloqueante: true, texto: 'AGENT_ALLOW_ALL ausente o false' },
    { ok: !cfg.otpTestProvider && !cfg.captchaTestProvider, bloqueante: true, texto: 'Sin proveedores de prueba (OTP_TEST_PROVIDER / CAPTCHA_TEST_PROVIDER)' },
    { ok: cfg.mfaEnforce !== 'off', bloqueante: false, texto: 'MFA_ENFORCE distinto de off (doble factor del personal)' },
    { ok: cfg.retention.conversationDays === 0, bloqueante: false, texto: 'CONVERSATION_RETENTION_DAYS=0 hasta que la Clínica apruebe un plazo (hoy: ' + (cfg.retention.conversationDays === 0 ? 'sin purga' : 'purga activa') + ')' },
    { ok: !cfg.agent.enabled, bloqueante: false, texto: 'AGENT_ENABLED=false al desplegar: se activa solo en el paso de activación documentado, después de probar el webhook y la bandeja' },
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const checks = stagingChecks();
  for (const c of checks) console.log(`${c.ok ? '✔' : c.bloqueante ? '✖' : '!'} ${c.texto}`);
  const failed = checks.filter((c) => !c.ok && c.bloqueante);
  console.log(failed.length ? `\n${failed.length} requisito(s) bloqueante(s) pendiente(s) para staging.` : '\nConfiguración lista para las pruebas en staging (no incluye probar a los proveedores).');
  process.exitCode = failed.length ? 1 : 0;
}
