// Hallazgo de seguridad del 2026-11-17 (docs/SEGUIMIENTO.md): quien solo conoce el documento de un
// paciente podía agotar su cupo de solicitudes, y quedaban autorizaciones registradas a su nombre.
// Estas pruebas demuestran que ya no ocurre y cubren la verificación del teléfono por código (OTP).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../src/config.js';
import {
  api, appointmentId, day, expect, fixture, login, newPhone, patient, pool, request, sendCode, start, stop,
  testOtpInbox, verifiedRequest, verify,
} from './helpers.js';

let admin;
let recepcion;
let fx;

before(async () => {
  await start();
  admin = await login('admin');
  recepcion = await login('recepcion');
  fx = await fixture(admin, { start: '07:00', end: '13:00' });
});
after(stop);

const check = (verificationId, code) => api('/public/verifications/check', { method: 'POST', body: { verificationId, code } });
const wrong = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

async function patientRow(person) {
  const { rows } = await pool.query(
    `SELECT id, full_name, phone, email, phone_verified_at, phone_verification_method, data_consent_at
       FROM patients WHERE document_type = $1 AND document_number = $2`,
    [person.documentType, person.documentNumber],
  );
  return rows[0];
}
async function consentsFor(code) {
  const { rows } = await pool.query(
    'SELECT consent_type, granted FROM consent_records WHERE appointment_id = $1', [await appointmentId(code)],
  );
  return rows;
}
async function verificationOf(code) {
  const { rows } = await pool.query('SELECT verification, declared_consent_version FROM appointments WHERE code = $1', [code]);
  return rows[0];
}

/** Paciente registrado por el personal (teléfono confirmado por el personal), como un paciente real que ya llamó. */
async function registeredPatient(date) {
  const titular = patient({ phone: newPhone() });
  expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...titular, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time: '07:00' },
  }), 201);
  return titular;
}

test('un tercero con el documento de otra persona no agota su cupo, no altera su registro ni le atribuye autorizaciones', async () => {
  const titular = await registeredPatient(day(2));
  const before = await patientRow(titular);
  const tercero = { ...titular, firstNames: 'Tercero', lastNames: 'Ajeno', phone: newPhone(), email: 'tercero.qa@ejemplo.test' };

  // El tercero intenta tres solicitudes con el documento del titular, sin verificar.
  const r1 = expect(await request(fx, day(3), '08:00', tercero), 201);
  const r2 = expect(await request(fx, day(4), '08:00', tercero), 201);
  const r3 = await request(fx, day(5), '08:00', tercero);
  assert.equal(r3.status, 409, 'la tercera solicitud sin verificar del mismo documento se rechaza');
  assert.match(r3.body.error, /máximo de solicitudes sin verificar/);

  // Quedan con estado diferenciado y sin autorización atribuida al titular.
  for (const r of [r1, r2]) {
    assert.equal(r.verification, 'SIN_VERIFICAR');
    assert.deepEqual(await verificationOf(r.code), { verification: 'SIN_VERIFICAR', declared_consent_version: config.consentVersion });
    assert.deepEqual(await consentsFor(r.code), [], 'no se registra autorización a nombre del titular');
  }
  // El registro del titular no cambió (teléfono, nombre, correo, fecha de autorización).
  assert.deepEqual(await patientRow(titular), before);

  // El panel muestra el estado de verificación.
  const detail = expect(await api(`/staff/appointments/${await appointmentId(r1.code)}`, { cookie: recepcion }), 200);
  assert.equal(detail.verification, 'SIN_VERIFICAR');
  assert.equal(detail.contactDiffers, true);

  // El titular legítimo verifica su teléfono registrado: su cupo completo (3) sigue disponible,
  // aunque el tercero haya pedido el mismo servicio el mismo día.
  const own = [];
  own.push(expect(await verifiedRequest(fx, day(3), '09:00', titular), 201));
  own.push(expect(await verifiedRequest(fx, day(6), '09:00', titular), 201));
  assert.ok(own.every((r) => r.verification === 'OTP_TITULAR'));
  assert.equal((await consentsFor(own[0].code)).length, 2, 'la solicitud verificada sí registra la autorización');
  // Cupo del titular: la cita creada por el personal + 2 verificadas = 3 → la siguiente se rechaza por SU cupo.
  const fourth = await verifiedRequest(fx, day(7), '09:00', titular);
  assert.equal(fourth.status, 409);
  assert.match(fourth.body.error, /máximo de solicitudes activas/);
});

test('el mismo documento con diferentes teléfonos: el tope es por documento y verificar otro teléfono no suplanta al titular', async () => {
  const titular = await registeredPatient(day(8));
  const before = await patientRow(titular);
  const variant = (n) => ({ ...titular, firstNames: `Variante${'x'.repeat(n)}`, phone: newPhone() });

  // Teléfonos distintos sin verificar: el tope (2) es por documento, no por teléfono.
  expect(await request(fx, day(9), '08:00', variant(1)), 201);
  const otherPhone = variant(2);
  const viaOther = await request(fx, day(10), '08:00', otherPhone);
  expect(viaOther, 201);
  assert.equal((await request(fx, day(11), '08:00', variant(3))).status, 409);

  // Verificar un teléfono que NO es el registrado del titular demuestra control de ese teléfono, no identidad:
  // queda OTP_OTRO_TELEFONO, cuenta en el mismo tope de lo no atribuible y no registra autorización.
  await pool.query("UPDATE appointments SET status = 'CANCELADA', cancel_reason = 'prueba' WHERE code = $1", [viaOther.body.code]);
  const verifiedOther = expect(await verifiedRequest(fx, day(12), '08:00', otherPhone), 201);
  assert.equal(verifiedOther.verification, 'OTP_OTRO_TELEFONO');
  assert.deepEqual(await consentsFor(verifiedOther.code), []);
  assert.equal((await verifiedRequest(fx, day(13), '08:00', variant(4))).status, 409, 'el tope por documento aplica también a otros teléfonos verificados');

  // Ningún intento cambió el teléfono registrado del paciente.
  assert.deepEqual(await patientRow(titular), before);
});

test('D22: un registro creado primero por un tercero NO se reescribe al verificar otro teléfono; el personal lo resuelve', async () => {
  // Documento sin registro previo: el tercero crea el paciente con datos no verificados.
  const titular = patient({ phone: newPhone() });
  const tercero = { ...titular, firstNames: 'Suplantador', lastNames: 'Falso', phone: newPhone() };
  expect(await request(fx, day(3), '10:00', tercero), 201);
  expect(await request(fx, day(4), '10:00', tercero), 201);
  const created = await patientRow(titular);
  assert.equal(created.phone_verified_at, null, 'un registro creado sin verificar no tiene teléfono confirmado');
  assert.equal(created.data_consent_at, null, 'ni autorización registrada');

  // El titular verifica SU teléfono, pero el sistema no puede saber quién escribió primero con ese documento: no se reescribe el
  // registro (si se pudiera, el ataque inverso —tomar el registro de la víctima— funcionaría igual). Comparte el tope de lo no atribuible.
  const blocked = await verifiedRequest(fx, day(3), '10:30', titular);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'MAX_SIN_VERIFICAR');
  const same = await patientRow(titular);
  assert.equal(same.phone, tercero.phone, 'el registro conserva el teléfono con el que se creó');
  assert.equal(same.phone_verified_at, null);

  // Salida: el personal registra al titular (identidad verificada por el personal) y el registro queda a su nombre y confirmado.
  expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...titular, specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date: day(5), time: '11:00' },
  }), 201);
  const fixed = await patientRow(titular);
  assert.equal(fixed.phone, titular.phone);
  assert.equal(fixed.full_name, 'Paciente De Prueba');
  assert.equal(fixed.phone_verification_method, 'PERSONAL');
  // Desde entonces su verificación por código sí le atribuye las solicitudes.
  const mine = expect(await verifiedRequest(fx, day(6), '10:30', titular), 201);
  assert.equal(mine.verification, 'OTP_TITULAR');
});

test('un código OTP vencido se rechaza', async () => {
  const person = patient({ phone: newPhone() });
  const { verificationId, code } = await sendCode(person);
  await pool.query("UPDATE phone_verifications SET expires_at = now() - interval '1 second' WHERE public_id = $1", [verificationId]);
  const res = await check(verificationId, code);
  assert.equal(res.status, 410);
  assert.match(res.body.error, /venció/);
  const { rows: [v] } = await pool.query('SELECT status, verified_at, token_hash FROM phone_verifications WHERE public_id = $1', [verificationId]);
  assert.deepEqual(v, { status: 'ENVIADA', verified_at: null, token_hash: null });
});

test('un código OTP reutilizado se rechaza, y su comprobante solo sirve para una solicitud', async () => {
  const person = patient({ phone: newPhone() });
  const { verificationId, code } = await sendCode(person);
  const ok = expect(await check(verificationId, code), 200);
  const again = await check(verificationId, code);
  assert.equal(again.status, 409);
  assert.match(again.body.error, /ya fue utilizado/);

  expect(await request(fx, day(14), '08:00', { ...person, verificationToken: ok.verificationToken }), 201);
  const reuse = await request(fx, day(15), '08:00', { ...person, verificationToken: ok.verificationToken });
  assert.equal(reuse.status, 409);
  assert.match(reuse.body.error, /ya se usó/);
});

test('se supera el máximo de intentos: el código queda bloqueado aunque después se escriba bien', async () => {
  const person = patient({ phone: newPhone() });
  const { verificationId, code, body } = await sendCode(person);
  assert.equal(body.maxAttempts, 5);
  for (let i = 1; i <= 4; i++) {
    const res = await check(verificationId, wrong(code));
    assert.equal(res.status, 400);
    assert.match(res.body.error, new RegExp(`Le quedan ${5 - i} intentos`));
  }
  assert.equal((await check(verificationId, wrong(code))).status, 429);
  const late = await check(verificationId, code);
  assert.equal(late.status, 429, 'bloqueado: el código correcto ya no sirve');
  const { rows: [v] } = await pool.query('SELECT status, attempts FROM phone_verifications WHERE public_id = $1', [verificationId]);
  assert.deepEqual(v, { status: 'BLOQUEADA', attempts: 5 });
});

test('reenvíos excesivos: espera mínima, el código anterior se reemplaza y hay tope por documento', async () => {
  const person = patient({ phone: newPhone() });
  const first = await sendCode(person);
  const soon = await api('/public/verifications', { method: 'POST', body: { ...person, channel: 'WHATSAPP' } });
  assert.equal(soon.status, 429, 'no se puede pedir otro código antes de la espera mínima');
  assert.match(soon.body.error, /Espere \d+ segundos/);

  // Pasada la espera, el nuevo código reemplaza al anterior.
  await pool.query("UPDATE phone_verifications SET created_at = now() - interval '2 minutes' WHERE public_id = $1", [first.verificationId]);
  const second = await sendCode(person);
  assert.equal((await check(first.verificationId, first.code)).status, 410, 'el código anterior deja de servir');
  expect(await check(second.verificationId, second.code), 200);

  // Tope por documento (5 por hora), aunque se usen teléfonos distintos.
  for (let i = 0; i < 3; i++) await sendCode({ ...person, phone: newPhone() });
  const over = await api('/public/verifications', { method: 'POST', body: { ...person, phone: newPhone(), channel: 'WHATSAPP' } });
  assert.equal(over.status, 429);
  assert.match(over.body.error, /número máximo de códigos/);
});

test('sin canal configurado o si el proveedor rechaza el envío, no se simula ningún envío ni verificación', async () => {
  const person = patient({ phone: newPhone() });
  const sms = await api('/public/verifications', { method: 'POST', body: { ...person, channel: 'SMS' } });
  assert.equal(sms.status, 503, 'SMS no está configurado en las pruebas');

  testOtpInbox.failNext = true;
  const rejected = await api('/public/verifications', { method: 'POST', body: { ...person, channel: 'WHATSAPP' } });
  assert.equal(rejected.status, 502);
  assert.equal(rejected.body.verificationId, undefined, 'no se entrega identificador de un código que no se envió');
  const { rows } = await pool.query(
    'SELECT status, send_error FROM phone_verifications WHERE document_number = $1', [person.documentNumber],
  );
  assert.deepEqual(rows.map((r) => r.status), ['NO_ENVIADA']);
  assert.ok(rows[0].send_error);

  const cfg = expect(await api('/public/config'), 200);
  assert.deepEqual(cfg.verification, { mode: 'optional', channels: ['WHATSAPP'] });
});

test('no se registra una autorización sin completar la verificación requerida', async () => {
  const person = patient({ phone: newPhone() });

  // Comprobante inventado, de otro documento o de otro teléfono: se rechaza, no se degrada a "sin verificar".
  const fake = await request(fx, day(16), '08:00', { ...person, verificationToken: 'A'.repeat(43) });
  assert.equal(fake.status, 400);
  const token = await verify(person);
  const otherDoc = await request(fx, day(16), '08:00', { ...patient({ phone: person.phone }), verificationToken: token });
  assert.equal(otherDoc.status, 400);
  assert.match(otherDoc.body.error, /no corresponde/);
  const otherPhone = await request(fx, day(16), '08:00', { ...person, phone: newPhone(), verificationToken: token });
  assert.equal(otherPhone.status, 400);

  // Código pedido pero sin verificar: tampoco hay autorización.
  const pending = patient({ phone: newPhone() });
  await sendCode(pending);
  const unverified = expect(await request(fx, day(16), '08:30', pending), 201);
  assert.deepEqual(await consentsFor(unverified.code), []);
  assert.equal((await patientRow(pending)).data_consent_at, null);

  // La base de datos tampoco acepta una autorización del portal sin evidencia de verificación.
  const { id: patientId } = await patientRow(pending);
  await assert.rejects(
    pool.query(
      `INSERT INTO consent_records (patient_id, appointment_id, consent_type, granted, text_version, channel)
       VALUES ($1, $2, 'TRATAMIENTO_DATOS', TRUE, 'v', 'PORTAL')`,
      [patientId, await appointmentId(unverified.code)],
    ),
    (err) => err.code === '23514' && /consent_records_portal_requiere_verificacion/.test(err.message),
  );

  // Con modo "required" (configurable) la solicitud sin verificar ni siquiera se recibe: ver PORTAL_VERIFICATION.
});

test('el teléfono de un paciente existente no se modifica sin autorización', async () => {
  const titular = await registeredPatient(day(17));
  const { id } = await patientRow(titular);

  // Desde el portal (con o sin verificar otro teléfono) no cambia.
  expect(await request(fx, day(18), '08:00', { ...titular, phone: newPhone() }), 201);
  await verifiedRequest(fx, day(19), '08:00', { ...titular, phone: newPhone() });
  assert.equal((await patientRow(titular)).phone, titular.phone);

  // En el panel: sin sesión → 401; roles sin patients:manage → 403; ningún intento cambia el dato.
  assert.equal((await api(`/staff/patients/${id}`, { method: 'PATCH', body: { phone: '3110000000' } })).status, 401);
  for (const role of ['consulta', 'profesional']) {
    const res = await api(`/staff/patients/${id}`, { method: 'PATCH', cookie: await login(role), body: { phone: '3110000000' } });
    assert.equal(res.status, 403, role);
  }
  assert.equal((await patientRow(titular)).phone, titular.phone);

  // El personal autorizado sí puede, y queda como teléfono confirmado por el personal.
  expect(await api(`/staff/patients/${id}`, { method: 'PATCH', cookie: recepcion, body: { phone: '3110000000' } }), 200);
  const after = await patientRow(titular);
  assert.equal(after.phone, '3110000000');
  assert.equal(after.phone_verification_method, 'PERSONAL');
});
