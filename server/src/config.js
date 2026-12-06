import crypto from 'node:crypto';
import fs from 'node:fs';
import { TIMEZONE, TZ_OFFSET } from './lib/time.js';

function required(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`Falta la variable de entorno ${name}. Copie server/.env.example como server/.env.`);
    process.exit(1);
  }
  return value;
}

const jwtSecret = required('JWT_SECRET');
if (jwtSecret.length < 32 || jwtSecret.startsWith('cambiar')) {
  console.error('JWT_SECRET debe ser un valor aleatorio de al menos 32 caracteres.');
  process.exit(1);
}

// APP_ENV (opcional) tiene prioridad sobre NODE_ENV: Vercel fuerza NODE_ENV=production en sus funciones, y un staging con datos
// ficticios necesita declararse «staging» (ver docs/DESPLIEGUE.md). Producción real: APP_ENV sin definir y NODE_ENV=production.
const env = process.env.APP_ENV || process.env.NODE_ENV || 'development';

function sslConfig() {
  if (process.env.DB_SSL === 'disable') return false;
  if (process.env.DB_SSL_CA) return { ca: fs.readFileSync(process.env.DB_SSL_CA, 'utf8') };
  if (env === 'production') {
    console.error('En producción se exige DB_SSL_CA para validar el certificado de la base de datos.');
    process.exit(1);
  }
  // Sin CA: cifrado pero sin validar el certificado del servidor. Solo desarrollo.
  return { rejectUnauthorized: false };
}

const positiveInt = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const config = {
  env,
  secureCookies: env === 'production' || env === 'staging', // cookies solo por HTTPS fuera de desarrollo y pruebas
  port: Number(process.env.PORT || 4000),
  webOrigin: process.env.WEB_ORIGIN || 'http://localhost:5173',
  databaseUrl: required('DATABASE_URL'),
  dbSsl: sslConfig(),
  jwtSecret,
  sessionHours: 8,
  timezone: TIMEZONE,
  tzOffset: TZ_OFFSET,

  // true = ambiente con datos ficticios: el portal muestra un aviso visible. Nunca en producción.
  demoMode: env !== 'production' && process.env.DEMO_MODE === 'true',

  // ---- Reglas operativas provisionales (PENDIENTES de validación institucional; ver docs/PENDIENTES.md) ----
  // 365: un año completo; las citas se ofrecen desde la fecha mínima (settings.booking_window), que hoy queda a ~5 meses.
  bookingWindowDays: positiveInt('BOOKING_WINDOW_DAYS', 365),
  // Días de citas de SaludSystem12 que se copian para el calendario del personal (nunca menos que la ventana de agendar).
  calendarWindowDays: Math.max(positiveInt('CALENDAR_WINDOW_DAYS', 180), positiveInt('BOOKING_WINDOW_DAYS', 365)),
  maxActiveRequestsPerPatient: positiveInt('MAX_ACTIVE_REQUESTS_PER_PATIENT', 3),
  patientChangeMinHours: positiveInt('PATIENT_CHANGE_MIN_HOURS', 2),
  staleRequestHours: positiveInt('STALE_REQUEST_HOURS', 24), // el asistente señala solicitudes sin gestionar

  // Versión de los textos de autorización que acepta el paciente (queda en consent_records).
  // Versión del texto de autorización. 'borrador-2026-11b' = la autorización de CONTACTO pasó a ser obligatoria en el portal
  // (ver appointments/manual-notice.js). Cambiarla exige revisar esa comparación.
  consentVersion: process.env.CONSENT_VERSION || 'borrador-2026-11b',

  // Canal de notificaciones. 'none' = no hay integración: los eventos se registran y NO se envían.

  // ---- Verificación del teléfono por código de un solo uso (OTP) ----
  // optional = el portal ofrece verificar; sin código la solicitud queda SIN_VERIFICAR (no consume el cupo
  //            del paciente ni registra autorización a su nombre). required = sin código no se recibe la solicitud.
  portalVerification: process.env.PORTAL_VERIFICATION === 'required' ? 'required' : 'optional',
  // Solicitudes activas sin verificar (o verificadas en otro teléfono) permitidas por documento.
  maxUnverifiedRequestsPerDocument: positiveInt('MAX_UNVERIFIED_REQUESTS_PER_DOCUMENT', 2),
  otp: {
    ttlMinutes: positiveInt('OTP_TTL_MINUTES', 10),
    maxAttempts: positiveInt('OTP_MAX_ATTEMPTS', 5),
    resendSeconds: positiveInt('OTP_RESEND_SECONDS', 60),
    maxPerDocumentHour: positiveInt('OTP_MAX_PER_DOCUMENT_HOUR', 5),
    maxPerDocumentDay: positiveInt('OTP_MAX_PER_DOCUMENT_DAY', 10),
    maxPerPhoneHour: positiveInt('OTP_MAX_PER_PHONE_HOUR', 5),
    tokenMinutes: positiveInt('OTP_TOKEN_MINUTES', 30), // vigencia del comprobante para enviar la solicitud
  },
  // WhatsApp Business Platform (Cloud API de Meta): plantilla de autenticación aprobada.
  whatsapp: {
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '', // WABA: administra plantillas y números (no se usa para enviar)
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN || '',
    otpTemplate: process.env.WHATSAPP_OTP_TEMPLATE || '',
    templateLang: process.env.WHATSAPP_TEMPLATE_LANG || 'es',
    apiVersion: process.env.WHATSAPP_API_VERSION || 'v21.0',
    templateHasButton: process.env.WHATSAPP_OTP_TEMPLATE_BUTTON !== 'false',
    // Webhooks de Meta: secreto de la app (firma X-Hub-Signature-256) y token de suscripción (verificación GET).
    appSecret: process.env.WHATSAPP_APP_SECRET || '',
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
    apiBase: process.env.META_GRAPH_BASE || 'https://graph.facebook.com',
  },
  // Agente de WhatsApp (fase 6). APAGADO por defecto: sin AGENT_ENABLED=true, clave y modelo, el chat usa solo el menú controlado.
  // El modelo NO tiene valor por defecto: se elige y se aprueba en la cuenta de OpenAI de la Clínica.
  agent: {
    enabled: process.env.AGENT_ENABLED === "true",
    apiKey: process.env.OPENAI_API_KEY || "",
    baseUrl: (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, ''),
    model: process.env.OPENAI_MODEL || "",
    // Piloto: si hay teléfonos aquí (E.164, separados por coma), el agente solo atiende esos números.
    pilotPhones: (process.env.AGENT_PILOT_PHONES || "").split(",").map((p) => p.trim()).filter(Boolean),
    maxTurns: positiveInt("AGENT_MAX_TURNS", 12),          // respuestas del agente por conversación
    maxTokens: positiveInt("AGENT_MAX_TOKENS", 20000),     // tokens totales por conversación
    timeoutMs: positiveInt("AGENT_TIMEOUT_MS", 15000),
    maxOutputTokens: positiveInt("AGENT_MAX_OUTPUT_TOKENS", 500),
    maxMessagesPerMinute: positiveInt("AGENT_MAX_MESSAGES_PER_MINUTE", 6),   // mensajes por teléfono que pueden llegar al agente
    maxMessagesPerHour: positiveInt("AGENT_MAX_MESSAGES_PER_HOUR", 40),
    maxToolCalls: positiveInt("AGENT_MAX_TOOL_CALLS", 6),                    // herramientas por mensaje (las repetidas idénticas no se vuelven a ejecutar)
    maxConcurrency: positiveInt("AGENT_MAX_CONCURRENCY", 4),                 // llamadas simultáneas a OpenAI por proceso
    queueWaitMs: positiveInt("AGENT_QUEUE_WAIT_MS", 3000),                   // espera máxima por un cupo; luego «asistente no disponible»
    allowAll: process.env.AGENT_ALLOW_ALL === "true",                        // sin lista de piloto solo se atiende a todos con esta bandera explícita (nunca en test/desarrollo implícito)
    maxTokensPerDay: positiveInt("AGENT_MAX_TOKENS_PER_DAY", 200000), // tope diario de TODAS las conversaciones; al superarlo el agente se apaga solo hasta el día siguiente
    totalTimeoutMs: positiveInt("AGENT_TOTAL_TIMEOUT_MS", 25000),     // plazo total por mensaje (todas las rondas); cada llamada usa el tiempo que queda
    temperature: process.env.AGENT_TEMPERATURE ? Number(process.env.AGENT_TEMPERATURE) : null, // vacío = no se envía
    historyMessages: positiveInt("AGENT_HISTORY_MESSAGES", 10),
    proposalMinutes: positiveInt("AGENT_PROPOSAL_MINUTES", 15), // vigencia del resumen que espera «CONFIRMO»
  },
  // Twilio (SMS). Requiere validar costos y entrega en Colombia antes de activarlo.
  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID || '',
    authToken: process.env.TWILIO_AUTH_TOKEN || '',
    from: process.env.TWILIO_FROM || '',
    messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID || '',
    apiBase: process.env.TWILIO_API_BASE || 'https://api.twilio.com',
  },
  // Resend (correo). El dominio del remitente debe estar verificado (SPF, DKIM, DMARC).
  resend: {
    apiKey: process.env.RESEND_API_KEY || '',
    from: process.env.RESEND_FROM || '', // p. ej. «Clínica Salud Divina <citas@su-dominio.co>»
    webhookSecret: process.env.RESEND_WEBHOOK_SECRET || '', // whsec_… (firma Svix)
    apiBase: process.env.RESEND_API_BASE || 'https://api.resend.com',
  },
  // URL pública de la API (sin barra final): Twilio firma sus webhooks con la URL exacta que se le configuró.
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, ''),

  // ---- Cola de comunicaciones ----
  // Retención de conversaciones de WhatsApp (y de la memoria del agente). 0 = sin depuración: la Clínica aún no definió el plazo.
  // La depuración se ejecuta con `npm run db:purge-conversations` (credenciales del propietario; la API no puede borrar).
  retention: {
    conversationDays: Number.isInteger(Number(process.env.CONVERSATION_RETENTION_DAYS)) && Number(process.env.CONVERSATION_RETENTION_DAYS) > 0 ? Number(process.env.CONVERSATION_RETENTION_DAYS) : 0,
  },
  comms: {
    maxAttempts: positiveInt('COMMS_MAX_ATTEMPTS', 5),
    retryBaseSeconds: positiveInt('COMMS_RETRY_BASE_SECONDS', 60), // espera 60 s, 120 s, 240 s… (máx. 6 h)
    batchSize: positiveInt('COMMS_BATCH_SIZE', 20),
    pollSeconds: positiveInt('COMMS_POLL_SECONDS', 15),
    sendOnWebhook: process.env.SEND_ON_WEBHOOK === 'true', // enviar las respuestas al recibir el mensaje (sin procesador)
    workerInProcess: process.env.WORKER_INPROCESS === 'true', // false = proceso aparte: npm run worker
  },
  // Solo pruebas automatizadas: canal en memoria que nunca sale del proceso. Prohibido fuera de NODE_ENV=test.
  otpTestProvider: process.env.OTP_TEST_PROVIDER === 'true',

  // ---- Personal: doble factor (TOTP) y bloqueo de cuenta ----
  // off = opcional para todos · admins = obligatorio para Administrador y Coordinador · all = obligatorio para todos.
  mfaEnforce: ['off', 'admins', 'all'].includes(process.env.MFA_ENFORCE) ? process.env.MFA_ENFORCE : (env === 'production' ? 'all' : 'off'),
  loginMaxFailures: positiveInt('LOGIN_MAX_FAILURES', 5),
  loginLockMinutes: positiveInt('LOGIN_LOCK_MINUTES', 15),
  // loginMaxFailures bloquea la combinación usuario + IP. La cuenta entera solo se bloquea con muchos fallos en la misma
  // ventana (varias IP): así una sola persona ajena no puede dejar sin acceso al titular.
  loginAccountMaxFailures: positiveInt('LOGIN_ACCOUNT_MAX_FAILURES', 50),
  // Clave para cifrar secretos guardados en la BD (32 bytes en base64). Obligatoria en producción.
  dataEncryptionKey: dataKey(),

  // ---- CAPTCHA (validación SIEMPRE en el servidor) ----
  // off = no se exige · required = las solicitudes y los envíos de código del portal exigen un token válido.
  captchaMode: process.env.CAPTCHA_MODE === 'required' ? 'required' : 'off',
  captchaProvider: process.env.CAPTCHA_PROVIDER || 'turnstile',
  turnstile: {
    siteKey: process.env.TURNSTILE_SITE_KEY || '', // pública: la usa el navegador
    secretKey: process.env.TURNSTILE_SECRET_KEY || '',
  },
  // Solo pruebas automatizadas: validador en memoria (fichas de un solo uso). Prohibido fuera de NODE_ENV=test.
  captchaTestProvider: process.env.CAPTCHA_TEST_PROVIDER === 'true',
};

function dataKey() {
  const raw = process.env.DATA_ENCRYPTION_KEY;
  if (raw) {
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) {
      console.error('DATA_ENCRYPTION_KEY debe ser de 32 bytes en base64.');
      process.exit(1);
    }
    return key;
  }
  if (env === 'production') {
    console.error('En producción se exige DATA_ENCRYPTION_KEY (32 bytes aleatorios en base64).');
    process.exit(1);
  }
  return Buffer.from(crypto.hkdfSync('sha256', jwtSecret, 'salutis', 'datos-v1', 32));
}

// Las direcciones base de los proveedores solo se cambian en desarrollo y pruebas (contra servidores simulados):
// en producción un cambio desviaría las credenciales hacia otro servidor.
if (env === 'production' && (process.env.META_GRAPH_BASE || process.env.TWILIO_API_BASE || process.env.RESEND_API_BASE)) {
  console.error('META_GRAPH_BASE, TWILIO_API_BASE y RESEND_API_BASE no se permiten en producción.');
  process.exit(1);
}

if (config.captchaTestProvider && env !== 'test') {
  console.error('CAPTCHA_TEST_PROVIDER solo se permite con NODE_ENV=test.');
  process.exit(1);
}
if (config.captchaMode === 'required' && !config.captchaTestProvider
    && !(config.turnstile.siteKey && config.turnstile.secretKey)) {
  console.error('CAPTCHA_MODE=required exige TURNSTILE_SITE_KEY y TURNSTILE_SECRET_KEY.');
  process.exit(1);
}

if (config.otpTestProvider && env !== 'test') {
  console.error('OTP_TEST_PROVIDER solo se permite con NODE_ENV=test.');
  process.exit(1);
}
