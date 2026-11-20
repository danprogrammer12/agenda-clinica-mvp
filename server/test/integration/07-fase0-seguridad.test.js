// Fase 0: CAPTCHA en el servidor, límites persistentes, «No asistió», autorización verbal,
// doble factor (TOTP) y bloqueo de cuentas del personal, registros con identificador de petición.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { config } from '../../src/config.js';
import { limiter } from '../../src/lib/rate-limit.js';
import { codeAt, currentStep } from '../../src/lib/totp.js';
import {
  api, appointmentId, day, expect, fixture, login, patient, PASSWORD, pool, request, start, stop, testCaptcha,
} from './helpers.js';

let admin;
let recepcion;
let fx;

before(async () => {
  await start();
  admin = await login('admin');
  recepcion = await login('recepcion');
  fx = await fixture(admin);
});
after(stop);

const cookieOf = (res) => res.headers.get('set-cookie')?.split(';')[0];

/** Usuario propio de esta prueba (para no afectar a los demás archivos). */
async function newUser(role = 'ADMISIONISTA') {
  const username = `qa_f0_${Math.random().toString(36).slice(2, 9)}`;
  expect(await api('/admin/users', { method: 'POST', cookie: admin, body: { username, fullName: 'Usuario Fase Cero', role, password: PASSWORD } }), 201);
  const { rows: [u] } = await pool.query('SELECT id FROM users WHERE username = $1', [username]);
  return { username, id: u.id };
}
const loginRaw = (username, password = PASSWORD) => api('/auth/login', { method: 'POST', body: { username, password } });

// ---------------------------------------------------------------- CAPTCHA

test('CAPTCHA: el servidor exige una ficha válida y de un solo uso', async () => {
  const body = { ...patient(), specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(3), time: '08:00' };
  const missing = await api('/public/requests', { method: 'POST', body: { ...body, captchaToken: null } });
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /No soy un robot/);
  assert.equal((await api('/public/requests', { method: 'POST', body: { ...body, captchaToken: 'inventada' } })).status, 400);

  const token = testCaptcha.issue();
  expect(await api('/public/requests', { method: 'POST', body: { ...body, captchaToken: token } }), 201);
  const reused = await api('/public/requests', { method: 'POST', body: { ...body, time: '08:30', captchaToken: token } });
  assert.equal(reused.status, 400, 'la misma ficha no sirve dos veces');

  const otp = await api('/public/verifications', { method: 'POST', body: { ...patient(), channel: 'WHATSAPP', captchaToken: null } });
  assert.equal(otp.status, 400, 'pedir un código también exige CAPTCHA');
  const cfg = expect(await api('/public/config'), 200);
  assert.equal(cfg.captcha.mode, 'required');
});

// ---------------------------------------------------------------- límites persistentes

test('los límites por IP se guardan en la BD y se comparten entre instancias', async () => {
  const name = `prueba-${Date.now()}`;
  const makeInstance = () => {
    const app = express();
    app.get('/x', limiter(name, { limit: 2, force: true }), (_req, res) => res.json({ ok: true }));
    return app.listen(0);
  };
  const a = makeInstance();
  const b = makeInstance(); // otra "instancia" de la API con su propio proceso de memoria
  const hit = (srv) => fetch(`http://127.0.0.1:${srv.address().port}/x`).then((r) => r.status);
  try {
    assert.equal(await hit(a), 200);
    assert.equal(await hit(b), 200);
    assert.equal(await hit(a), 429, 'la segunda instancia sumó al mismo contador');
    assert.equal(await hit(b), 429);
    const { rows } = await pool.query('SELECT hits FROM rate_limits WHERE key LIKE $1', [`${name}:%`]);
    assert.equal(rows.length, 1);
    assert.ok(rows[0].hits >= 4);
  } finally {
    a.close();
    b.close();
  }
});

// ---------------------------------------------------------------- No asistió

test('«No asistió»: solo una cita confirmada que ya ocurrió, con permiso y en el historial', async () => {
  const sent = expect(await request(fx, day(5), '09:00'), 201);
  const id = await appointmentId(sent.code);
  expect(await api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: recepcion }), 200);
  assert.equal((await api(`/staff/appointments/${id}/no-show`, { method: 'POST', cookie: recepcion })).status, 409, 'aún no ocurre');

  await pool.query("UPDATE appointments SET start_at = now() - interval '2 hours', end_at = now() - interval '90 minutes' WHERE id = $1", [id]);
  assert.equal((await api(`/staff/appointments/${id}/no-show`, { method: 'POST', cookie: await login('consulta') })).status, 403);
  const done = expect(await api(`/staff/appointments/${id}/no-show`, { method: 'POST', cookie: recepcion, body: { note: 'No se presentó' } }), 200);
  assert.equal(done.status, 'NO_ASISTIO');
  assert.deepEqual(done.allowedActions, [], 'estado final');
  assert.ok(done.history.some((h) => h.action === 'MARCAR_NO_ASISTIO' && h.username === 'qa_recepcion'));
  const lookup = expect(await api('/public/requests/lookup', { method: 'POST', body: { code: sent.code, documentNumber: (await pool.query('SELECT p.document_number FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.id = $1', [id])).rows[0].document_number } }), 200);
  assert.equal(lookup.status, 'NO_ASISTIO');
});

// ---------------------------------------------------------------- autorización verbal

test('autorización verbal: con responsable, finalidad y evidencia declarada; sin inventar verificación', async () => {
  const sent = expect(await request(fx, day(6), '09:00'), 201); // solicitud sin verificar: sin autorización
  const id = await appointmentId(sent.code);
  const { rows: [{ patient_id: patientId }] } = await pool.query('SELECT patient_id FROM appointments WHERE id = $1', [id]);
  const url = `/staff/patients/${patientId}/consents`;
  const valid = {
    consentType: 'TRATAMIENTO_DATOS', granted: true, purpose: 'Gestión de citas odontológicas',
    evidenceType: 'LLAMADA', evidenceNote: 'Llamada al teléfono registrado; el paciente confirmó sus datos y autorizó.', appointmentId: id,
  };
  assert.equal((await api(url, { method: 'POST', cookie: recepcion, body: { ...valid, evidenceNote: 'corta' } })).status, 400);
  assert.equal((await api(url, { method: 'POST', cookie: await login('consulta'), body: valid })).status, 403);
  assert.equal((await api(url, { method: 'POST', cookie: await login('profesional'), body: valid })).status, 403);

  expect(await api(url, { method: 'POST', cookie: recepcion, body: valid }), 201);
  const { rows: [c] } = await pool.query(
    `SELECT channel, granted, recorded_by IS NOT NULL AS responsable, phone_verification_id, purpose, evidence_type
       FROM consent_records WHERE appointment_id = $1`, [id],
  );
  assert.deepEqual(c, { channel: 'VERBAL', granted: true, responsable: true, phone_verification_id: null, purpose: valid.purpose, evidence_type: 'LLAMADA' });
  assert.ok((await pool.query('SELECT data_consent_at FROM patients WHERE id = $1', [patientId])).rows[0].data_consent_at);

  const record = expect(await api(`/staff/patients/${patientId}`, { cookie: recepcion }), 200);
  const shown = record.consents.find((x) => x.channel === 'VERBAL');
  assert.equal(shown.recordedBy, 'qa_recepcion');
  assert.equal(shown.phoneVerified, false, 'una autorización verbal nunca figura como verificada por código');

  // Revocación: también verbal y con evidencia; la fecha vigente se retira.
  expect(await api(url, { method: 'POST', cookie: recepcion, body: { ...valid, granted: false, evidenceNote: 'El paciente pidió por teléfono retirar su autorización.' } }), 201);
  assert.equal((await pool.query('SELECT data_consent_at FROM patients WHERE id = $1', [patientId])).rows[0].data_consent_at, null);

  // La BD rechaza un registro verbal sin responsable ni evidencia, y la solicitud debe ser del paciente.
  await assert.rejects(
    pool.query(`INSERT INTO consent_records (patient_id, consent_type, granted, text_version, channel) VALUES ($1,'TRATAMIENTO_DATOS',TRUE,'v','VERBAL')`, [patientId]),
    (err) => err.code === '23514',
  );
  const other = expect(await request(fx, day(7), '09:00'), 201);
  assert.equal((await api(url, { method: 'POST', cookie: recepcion, body: { ...valid, appointmentId: await appointmentId(other.code) } })).status, 400);
});

// ---------------------------------------------------------------- doble factor

test('doble factor: activación, inicio de sesión en dos pasos, códigos de un solo uso y recuperación', async () => {
  const u = await newUser();
  const cookie = cookieOf(expect2(await loginRaw(u.username), 200));
  const setup = expect(await api('/auth/mfa/setup', { method: 'POST', cookie }), 200);
  assert.match(setup.secret, /^[A-Z2-7]{32}$/);
  assert.equal((await api('/auth/mfa/enable', { method: 'POST', cookie, body: { code: '000000' } })).status, 400);
  const enableStep = currentStep();
  const enabled = await api('/auth/mfa/enable', { method: 'POST', cookie, body: { code: codeAt(setup.secret, enableStep) } });
  expect(enabled, 200);
  assert.equal(enabled.body.recoveryCodes.length, 8);
  const { rows: [stored] } = await pool.query('SELECT mfa_secret_enc FROM users WHERE id = $1', [u.id]);
  assert.ok(!stored.mfa_secret_enc.includes(setup.secret), 'la clave se guarda cifrada');
  assert.equal((await api('/auth/me', { cookie })).status, 401, 'activar el doble factor cierra las sesiones anteriores');

  // Inicio de sesión: la contraseña sola no abre sesión.
  const step1 = await loginRaw(u.username);
  assert.deepEqual(step1.body, { mfaRequired: true });
  assert.ok(!step1.headers.get('set-cookie').includes('agenda_session='), 'no hay sesión tras el primer paso');
  const challenge = cookieOf(step1);
  const verify = (body, c = challenge) => api('/auth/mfa/verify', { method: 'POST', cookie: c, body });
  assert.equal((await verify({ code: '123456' })).status, 401);
  assert.equal((await verify({ code: codeAt(setup.secret, enableStep) })).status, 401, 'el código usado al activar no se reutiliza');
  const ok = await verify({ code: codeAt(setup.secret, enableStep + 1) });
  expect(ok, 200);
  const session = cookieOf(ok);
  expect(await api('/staff/dashboard', { cookie: session }), 200);
  assert.equal((await verify({ code: codeAt(setup.secret, enableStep + 1) }, cookieOf(await loginRaw(u.username)))).status, 401, 'mismo código, segunda vez');

  // Código de recuperación: sirve una sola vez.
  const recovery = enabled.body.recoveryCodes[0];
  expect(await verify({ recoveryCode: recovery }, cookieOf(await loginRaw(u.username))), 200);
  assert.equal((await verify({ recoveryCode: recovery }, cookieOf(await loginRaw(u.username)))).status, 401);
  assert.equal((await verify({ code: '111111' }, 'agenda_mfa=falsa')).status, 401, 'sin el primer paso no hay segundo');

  // El administrador puede reiniciarlo (teléfono perdido): se cierra la sesión de la persona.
  expect(await api(`/admin/users/${u.id}`, { method: 'PATCH', cookie: admin, body: { resetMfa: true } }), 200);
  assert.equal((await api('/staff/dashboard', { cookie: session })).status, 401);
  assert.ok(expect(await loginRaw(u.username), 200).user, 'sin doble factor vuelve a entrar con contraseña');
});

test('doble factor obligatorio por política: sin activarlo solo se puede configurar la cuenta', async () => {
  const u = await newUser('COORDINADOR');
  const previous = config.mfaEnforce;
  config.mfaEnforce = 'admins'; // la API corre en este mismo proceso
  try {
    const res = await loginRaw(u.username);
    const cookie = cookieOf(expect(res, 200) && res);
    assert.equal(res.body.user.mfaSetupRequired, true);
    const blocked = await api('/staff/dashboard', { cookie });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'MFA_SETUP_REQUIRED');
    expect(await api('/auth/me', { cookie }), 200);
    const setup = expect(await api('/auth/mfa/setup', { method: 'POST', cookie }), 200);
    const step = currentStep();
    const enabledRes = await api('/auth/mfa/enable', { method: 'POST', cookie, body: { code: codeAt(setup.secret, step) } });
    assert.equal(expect(enabledRes, 200).user.mfaSetupRequired, false);
    const session = cookieOf(enabledRes); // la sesión se renueva ya con el segundo factor
    expect(await api('/staff/dashboard', { cookie: session }), 200);
    // No puede desactivarlo mientras sea obligatorio para su rol.
    const disable = await api('/auth/mfa/disable', { method: 'POST', cookie: session, body: { password: PASSWORD, code: codeAt(setup.secret, step + 1) } });
    assert.equal(disable.status, 400);
    assert.match(disable.body.error, /obligatoria/);
  } finally {
    config.mfaEnforce = previous;
  }
});

// ---------------------------------------------------------------- bloqueo de cuenta

test('tras varios intentos fallidos la cuenta se bloquea, incluso con la contraseña correcta, hasta desbloquearla', async () => {
  const u = await newUser();
  for (let i = 0; i < config.loginMaxFailures; i++) assert.equal((await loginRaw(u.username, 'Incorrecta*123')).status, 401);
  const locked = await loginRaw(u.username);
  assert.equal(locked.status, 401, 'bloqueada');
  assert.match(locked.body.error, /bloquea temporalmente/);
  const listed = expect(await api('/admin/users', { cookie: admin }), 200).find((x) => x.username === u.username);
  assert.ok(listed.lockedUntil);
  const { rows } = await pool.query("SELECT detail FROM audit_logs WHERE action = 'LOGIN' AND result = 'FALLO' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [String(u.id)]);
  assert.equal(rows[0].detail.motivo, 'cuenta bloqueada');

  expect(await api(`/admin/users/${u.id}`, { method: 'PATCH', cookie: admin, body: { unlock: true } }), 200);
  expect(await loginRaw(u.username), 200);
});

// ---------------------------------------------------------------- registros y salud

test('cada respuesta lleva un identificador de petición y la API informa si alcanza la base de datos', async () => {
  const res = await api('/health/ready');
  // Además de la base de datos, informa si el esquema está al nivel del código (detalle en 28-salud-esquema.test.js).
  assert.equal(res.body.ok, true);
  assert.equal(res.body.db, 'ok');
  assert.equal(res.body.schema.ok, true);
  assert.match(res.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  const echoed = await api('/health', { headers: { 'X-Request-Id': 'soporte-12345678' } });
  assert.equal(echoed.headers.get('x-request-id'), 'soporte-12345678');
  const unsafe = await api('/health', { headers: { 'X-Request-Id': 'mal<script>' } });
  assert.notEqual(unsafe.headers.get('x-request-id'), 'mal<script>');
});

function expect2(res, status) {
  expect(res, status);
  return res;
}
