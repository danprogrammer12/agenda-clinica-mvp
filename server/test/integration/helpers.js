// Utilidades de las pruebas de integración: levantan la API real contra la base de datos de pruebas.
// Cada archivo crea su propio catálogo (sede, servicio, profesional, horarios) con nombres únicos,
// usando la misma API de administración que usa el panel: no dependen de datos precargados.
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { createApp } from '../../src/app.js';
import { pool } from '../../src/db/pool.js';
import { addDays, localDate } from '../../src/lib/time.js';
import { testOtpInbox, toE164 } from '../../src/modules/integrations/otp-channels.js';
import { testCaptcha } from '../../src/modules/security/captcha.js';

export { pool, addDays, localDate, testOtpInbox, testCaptcha };

// Rutas del portal protegidas con CAPTCHA (CAPTCHA_MODE=required en las pruebas, como en producción).
const CAPTCHA_PATHS = ['/public/requests', '/public/verifications'];
export const PASSWORD = 'Prueba*12345';

let server;
let base;

export async function start() {
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  await ensureUsers();
}

/** Dirección base del servidor de pruebas (sin /api), p. ej. para firmar webhooks con la URL exacta. */
export const apiBaseUrl = () => base.replace(/\/api$/, '');

export async function stop() {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
  if (owner) await owner.end();
}

// Conexión del DUEÑO de las tablas (solo para pruebas que deben demostrar defensas que no dependen de
// permisos, como los triggers de solo inserción). La API de las pruebas usa el rol salutis_app.
let owner;
export function ownerPool() {
  owner ||= new pg.Pool({ connectionString: process.env.TEST_OWNER_DATABASE_URL || process.env.DATABASE_URL, max: 2 });
  return owner;
}

export async function api(path, { method = 'GET', body, cookie, headers } = {}) {
  // Agrega una ficha CAPTCHA válida salvo que la prueba la controle (captchaToken presente, incluso null).
  if (CAPTCHA_PATHS.includes(path) && body && typeof body === 'object' && !('captchaToken' in body)) {
    body = { ...body, captchaToken: testCaptcha.issue() };
  } else if (body && typeof body === 'object' && body.captchaToken === null) {
    const { captchaToken: _c, ...rest } = body;
    body = rest;
  }
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body === undefined ? (method === 'GET' ? undefined : '{}') : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers };
}

/** Exige un estado HTTP y devuelve el cuerpo; si falla muestra la respuesta completa. */
export function expect(res, status) {
  assert.equal(res.status, status, `esperaba ${status}, llegó ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

export const ROLES = {
  admin: ['qa_admin', 'ADMINISTRADOR'],
  coordinador: ['qa_coordinador', 'COORDINADOR'],
  recepcion: ['qa_recepcion', 'ADMISIONISTA'],
  profesional: ['qa_profesional', 'PROFESIONAL'],
  consulta: ['qa_consulta', 'CONSULTA'],
};

async function ensureUsers() {
  const hash = await bcrypt.hash(PASSWORD, 4); // costo bajo: solo pruebas
  for (const [username, role] of Object.values(ROLES)) {
    await pool.query(
      `INSERT INTO users (username, full_name, password_hash, role_id)
       VALUES ($1, $2, $3, (SELECT id FROM roles WHERE code = $4))
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role_id = EXCLUDED.role_id, active = TRUE`,
      [username, `Usuario QA ${role}`, hash, role],
    );
    // RBAC: sin asignación de alcance no hay acceso operativo. El administrador de pruebas conserva además la operación
    // (perfil Coordinador adicional), como los administradores existentes tras la migración 016.
    await pool.query(
      `INSERT INTO user_scopes (user_id, scope_type) SELECT id, 'INSTITUCION' FROM users WHERE username = $1
        AND NOT EXISTS (SELECT 1 FROM user_scopes s WHERE s.user_id = users.id)`, [username]);
    if (role === 'ADMINISTRADOR') {
      await pool.query(
        `INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM users u, roles r
          WHERE u.username = $1 AND r.code = 'COORDINADOR' ON CONFLICT DO NOTHING`, [username]);
    }
  }
}

export async function login(roleKey, password = PASSWORD) {
  const [username] = ROLES[roleKey] ?? [roleKey];
  const res = await api('/auth/login', { method: 'POST', body: { username, password } });
  expect(res, 200);
  return res.headers.get('set-cookie').split(';')[0];
}

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

/** Celular ficticio único (los topes de códigos OTP son por teléfono). */
export const newPhone = () => `3${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;

/** Documento ficticio único por ejecución. */
export const newDocument = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

export function patient(over = {}) {
  return {
    documentType: 'CC', documentNumber: newDocument(), firstNames: 'Paciente', lastNames: 'De Prueba',
    // Desde la versión «borrador-2026-11b» el portal EXIGE la autorización de contacto (el servidor rechaza la solicitud sin ella).
    phone: newPhone(), email: 'paciente.qa@ejemplo.test', dataConsent: true, contactConsent: true, ...over,
  };
}

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

/** Crea sede + servicio + profesional + horario semanal usando la API de administración. */
export async function fixture(cookie, {
  slotMinutes = 30, start = '08:00', end = '12:00', days = ALL_DAYS, site: existingSite, service: existingService,
} = {}) {
  const tag = uid();
  const site = existingSite ?? { id: expect(await api('/staff/catalog/sites', { method: 'POST', cookie, body: { name: `Sede QA ${tag}` } }), 201).id, name: `Sede QA ${tag}` };
  const service = existingService ?? {
    id: expect(await api('/staff/catalog/services', { method: 'POST', cookie, body: { name: `Servicio QA ${tag}`, slotMinutes } }), 201).id,
    name: `Servicio QA ${tag}`,
  };
  const fullName = `Profesional QA ${tag}`;
  const professional = {
    id: expect(await api('/staff/catalog/professionals', {
      method: 'POST', cookie, body: { fullName, serviceIds: [service.id], siteIds: [site.id] },
    }), 201).id,
    fullName,
  };
  for (const weekday of days) {
    expect(await api(`/staff/catalog/professionals/${professional.id}/schedules`, {
      method: 'POST', cookie, body: { siteId: site.id, weekday, start, end },
    }), 201);
  }
  return { site, service, professional };
}

export async function slotsFor(fx, date, extra = '') {
  return expect(await api(`/catalog/availability?specialtyId=${fx.service.id}&date=${date}${extra}`), 200);
}

/** Envía una solicitud desde el portal público (sin sesión). */
export function request(fx, date, time, over = {}) {
  return api('/public/requests', {
    method: 'POST',
    body: { ...patient(), specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time, ...over },
  });
}

export async function appointmentId(code) {
  const { rows } = await pool.query('SELECT id FROM appointments WHERE code = $1', [code]);
  return rows[0].id;
}

/** Día futuro (n ≥ 1) dentro de la ventana de agendamiento. */
export const day = (n) => addDays(localDate(), n);

/** Pide un código OTP por el canal de pruebas y devuelve { verificationId, code } (el código leído de la bandeja en memoria). */
export async function sendCode(person, channel = 'WHATSAPP') {
  const res = await api('/public/verifications', {
    method: 'POST', body: { documentType: person.documentType, documentNumber: person.documentNumber, phone: person.phone, channel },
  });
  const body = expect(res, 201);
  return { verificationId: body.verificationId, code: testOtpInbox.last(toE164(person.phone)).code, body };
}

/** Flujo completo de verificación del teléfono: devuelve el comprobante para enviar la solicitud. */
export async function verify(person) {
  const { verificationId, code } = await sendCode(person);
  return expect(await api('/public/verifications/check', { method: 'POST', body: { verificationId, code } }), 200).verificationToken;
}

/** Solicitud del portal con el teléfono verificado por OTP. */
export async function verifiedRequest(fx, date, time, person, over = {}) {
  return request(fx, date, time, { ...person, verificationToken: await verify(person), ...over });
}

/**
 * Paciente ficticio con el teléfono CONFIRMADO por el personal: la prueba fuerte de identidad que WhatsApp exige para confirmar
 * una cita sin código (D22). Un documento nuevo o sin teléfono confirmado por WhatsApp solo genera una solicitud pendiente.
 */
export async function confirmedPerson(over = {}) {
  const p = patient(over);
  await pool.query(
    `INSERT INTO patients (document_type, document_number, full_name, first_names, last_names, phone, email, phone_verified_at, phone_verification_method)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now(), 'PERSONAL')`,
    [p.documentType, p.documentNumber, `${p.firstNames} ${p.lastNames}`, p.firstNames, p.lastNames, p.phone, p.email],
  );
  return p;
}
