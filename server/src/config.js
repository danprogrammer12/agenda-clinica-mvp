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

const env = process.env.NODE_ENV || 'development';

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
  bookingWindowDays: positiveInt('BOOKING_WINDOW_DAYS', 60),
  maxActiveRequestsPerPatient: positiveInt('MAX_ACTIVE_REQUESTS_PER_PATIENT', 3),
  patientChangeMinHours: positiveInt('PATIENT_CHANGE_MIN_HOURS', 2),
  staleRequestHours: positiveInt('STALE_REQUEST_HOURS', 24), // el asistente señala solicitudes sin gestionar

  // Versión de los textos de autorización que acepta el paciente (queda en consent_records).
  consentVersion: process.env.CONSENT_VERSION || 'borrador-2026-11',

  // Canal de notificaciones. 'none' = no hay integración: los eventos se registran y NO se envían.
  notificationProvider: process.env.NOTIFICATION_PROVIDER || 'none',
};
