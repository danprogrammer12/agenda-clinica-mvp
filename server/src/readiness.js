// Verificación de la configuración para producción.
// Uso: npm run check:prod   (con las variables del entorno de producción cargadas)
// Sale con código 1 si falta algún requisito BLOQUEANTE. No se conecta a ningún proveedor.
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import { channelConfigured, configuredChannels } from './modules/communications/providers.js';
import { otpChannels } from './modules/integrations/otp-channels.js';

/** Cada comprobación: { ok, bloqueante, texto }. */
export function readinessChecks() {
  const prod = config.env === 'production';
  return [
    { ok: prod, bloqueante: true, texto: 'NODE_ENV=production' },
    { ok: Boolean(process.env.TRUST_PROXY), bloqueante: true, texto: 'TRUST_PROXY fijado al número de saltos de proxy del hosting (ver docs/DESPLIEGUE.md)' },
    { ok: /^https:\/\//.test(config.webOrigin), bloqueante: true, texto: 'WEB_ORIGIN con https://' },
    { ok: Boolean(process.env.DB_SSL_CA), bloqueante: true, texto: 'DB_SSL_CA (certificado de la base de datos)' },
    { ok: dbUser().startsWith('salutis_app'), bloqueante: true, texto: 'DATABASE_URL con el rol salutis_app (no el dueño de las tablas)' },
    { ok: Boolean(process.env.DATA_ENCRYPTION_KEY), bloqueante: true, texto: 'DATA_ENCRYPTION_KEY propia (no derivada de JWT_SECRET)' },
    { ok: !config.demoMode && process.env.DEMO_MODE !== 'true', bloqueante: true, texto: 'DEMO_MODE desactivado' },
    { ok: config.mfaEnforce !== 'off', bloqueante: true, texto: 'MFA_ENFORCE=all (o admins) — doble factor del personal' },
    { ok: config.captchaMode === 'required', bloqueante: true, texto: 'CAPTCHA_MODE=required con claves de Turnstile' },
    { ok: /^https:\/\//.test(config.publicBaseUrl), bloqueante: true, texto: 'PUBLIC_BASE_URL con https:// (webhooks de los proveedores)' },
    { ok: !channelConfigured('WHATSAPP') || Boolean(config.whatsapp.appSecret && config.whatsapp.verifyToken), bloqueante: true, texto: 'WhatsApp: WHATSAPP_APP_SECRET y WHATSAPP_VERIFY_TOKEN (webhook)' },
    { ok: !channelConfigured('EMAIL') || Boolean(config.resend.webhookSecret), bloqueante: true, texto: 'Correo: RESEND_WEBHOOK_SECRET (webhook)' },
    { ok: configuredChannels().length > 0, bloqueante: true, texto: 'Al menos un canal de comunicaciones configurado y PROBADO (npm run probe:providers)' },
    { ok: otpChannels().length > 0, bloqueante: true, texto: 'Al menos un canal OTP configurado y PROBADO (WhatsApp o SMS)' },
    { ok: config.portalVerification === 'required', bloqueante: true, texto: 'PORTAL_VERIFICATION=required (exige el canal OTP probado)' },
    { ok: !config.otpTestProvider && !config.captchaTestProvider, bloqueante: true, texto: 'Sin proveedores de prueba (OTP_TEST_PROVIDER / CAPTCHA_TEST_PROVIDER)' },
    { ok: (process.env.LOG_LEVEL ?? 'info') !== 'debug', bloqueante: false, texto: 'LOG_LEVEL distinto de debug' },
  ];
}

function dbUser() {
  try {
    return decodeURIComponent(new URL(config.databaseUrl).username);
  } catch {
    return '';
  }
}

/** Avisos que se registran al arrancar en producción (no detienen el servidor). */
export function readinessWarnings() {
  if (config.env !== 'production') return [];
  return readinessChecks().filter((c) => !c.ok).map((c) => `Falta para producción: ${c.texto}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const checks = readinessChecks();
  for (const c of checks) console.log(`${c.ok ? '✔' : c.bloqueante ? '✖' : '!'} ${c.texto}`);
  const failed = checks.filter((c) => !c.ok && c.bloqueante);
  console.log(failed.length ? `\n${failed.length} requisito(s) bloqueante(s) pendiente(s).` : '\nConfiguración lista para producción.');
  process.exitCode = failed.length ? 1 : 0;
}
