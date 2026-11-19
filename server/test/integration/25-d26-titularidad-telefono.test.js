// D26 · La autorización de contacto registrada a nombre del paciente NO demuestra la titularidad del teléfono. Un envío automático exige
// tres requisitos independientes: autorización vigente + teléfono verificado + destino idéntico (formato internacional, sin parciales).
// «Elegible» aquí = el mensaje queda SIN_CANAL (pasó todas las reglas; no hay proveedor conectado y nada se envía ni se simula).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, appointmentId, day, expect, fixture, login, newPhone, patient, pool, request, start, stop, verifiedRequest } from './helpers.js';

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

const TIMES = ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30'];
let cursor = 0;
// Cada llamada cae en un día distinto (el portal no admite dos solicitudes del mismo documento y servicio el mismo día).
const nextSlot = () => { const n = cursor++; return { date: day(41 + (n % 18)), time: TIMES[Math.floor(n / 18) % TIMES.length] }; };

async function portal(person, { verificada = false } = {}) {
  const { date, time } = nextSlot();
  const sent = expect(verificada ? await verifiedRequest(fx, date, time, person) : await request(fx, date, time, person), 201);
  return { person, code: sent.code, id: await appointmentId(sent.code), token: sent.managePath.split('/').pop() };
}
const reprogramarPersonal = async (a) => { const { date, time } = nextSlot(); return expect(await api(`/staff/appointments/${a.id}/reschedule`, { method: 'POST', cookie: recepcion, body: { date, time } }), 200); };
const reprogramarPaciente = async (a) => {
  const { date, time } = nextSlot();
  return expect(await api('/public/manage/reschedule', { method: 'POST', body: { token: a.token, documentNumber: a.person.documentNumber, professionalId: fx.professional.id, date, time } }), 200);
};
const mensajes = async (code, event = 'CITA_REPROGRAMADA') => (await pool.query(
  `SELECT c.channel, c.status, c.last_error, c.recipient FROM communications c
    WHERE c.appointment_id = (SELECT id FROM appointments WHERE code = $1) AND c.event_type = $2 ORDER BY c.id`, [code, event],
)).rows;
const todosLosMensajes = async (code) => (await pool.query(
  'SELECT status, last_error, recipient FROM communications WHERE appointment_id = (SELECT id FROM appointments WHERE code = $1)', [code],
)).rows;
const patientId = async (doc) => (await pool.query('SELECT id FROM patients WHERE document_number = $1', [doc])).rows[0].id;
const consentRows = async (pid) => (await pool.query('SELECT consent_type, granted FROM consent_records WHERE patient_id = $1 ORDER BY id', [pid])).rows;
const consent = (pid, granted) => api(`/staff/patients/${pid}/consents`, {
  method: 'POST', cookie: admin,
  body: { consentType: 'CONTACTO_NOTIFICACIONES', granted, purpose: 'Avisos de la solicitud', evidenceType: 'LLAMADA', evidenceNote: 'Confirmado por llamada al paciente (prueba)' },
});
const elegible = (rows) => rows.length >= 1 && rows.every((r) => r.status === 'SIN_CANAL');
const omitido = (rows, motivo) => rows.length >= 1 && rows.every((r) => r.status === 'OMITIDO' && motivo.test(r.last_error));
const detalle = async (a) => expect(await api(`/staff/appointments/${a.id}`, { cookie: recepcion }), 200);

test('1. autorización + teléfono verificado coincidente: el envío es elegible (reprograme el personal o el paciente)', async () => {
  const titular = await portal(patient(), { verificada: true });
  await reprogramarPersonal(titular);
  assert.ok(elegible(await mensajes(titular.code)), 'reprogramación por el personal');
  await reprogramarPaciente(titular);
  const rows = await mensajes(titular.code);
  assert.equal(rows.length, 2, 'cada reprogramación crea su aviso');
  assert.ok(elegible(rows), 'reprogramación por el paciente');
});

test('2 y 6. un tercero con el documento del titular y OTRO teléfono no aprovecha su autorización (sin verificar o verificando el suyo)', async () => {
  const titular = await portal(patient(), { verificada: true });
  const pid = await patientId(titular.person.documentNumber);
  const antes = { consentimientos: await consentRows(pid), registro: (await pool.query('SELECT phone, email, phone_verified_at FROM patients WHERE id = $1', [pid])).rows[0] };

  const sinVerificar = await portal({ ...patient(), documentNumber: titular.person.documentNumber, phone: newPhone() });
  const conSuCodigo = await portal({ ...patient(), documentNumber: titular.person.documentNumber, phone: newPhone() }, { verificada: true });
  for (const [i, a] of [sinVerificar, conSuCodigo].entries()) {
    await (i === 0 ? reprogramarPaciente(a) : reprogramarPersonal(a));
    assert.ok(omitido(await mensajes(a.code), /no coincide con el teléfono verificado/), `solicitud ${i + 1}: aviso de reprogramación omitido`);
    assert.ok((await todosLosMensajes(a.code)).every((m) => m.status === 'OMITIDO'), `solicitud ${i + 1}: ningún mensaje queda en cola hacia el teléfono ajeno`);
  }
  // El titular conserva su registro y sus autorizaciones: nada se heredó ni se reescribió.
  assert.deepEqual(await consentRows(pid), antes.consentimientos);
  const despues = (await pool.query('SELECT phone, email, phone_verified_at FROM patients WHERE id = $1', [pid])).rows[0];
  assert.deepEqual(despues, antes.registro);
});

test('3. autorización registrada + teléfono SIN verificar: el envío se omite (la autorización no demuestra la titularidad)', async () => {
  const a = await portal(patient());
  const pid = await patientId(a.person.documentNumber);
  expect((await consent(pid, true)), 201);
  assert.deepEqual((await consentRows(pid)).map((r) => [r.consent_type, r.granted]), [['CONTACTO_NOTIFICACIONES', true]], 'la autorización consta');
  assert.equal((await pool.query('SELECT phone_verified_at FROM patients WHERE id = $1', [pid])).rows[0].phone_verified_at, null);
  await reprogramarPersonal(a);
  assert.ok(omitido(await mensajes(a.code), /teléfono del paciente no está verificado/));
  assert.match((await mensajes(a.code))[0].last_error, /no demuestra la titularidad/);
});

test('4. autorización solo DECLARADA en la solicitud (sin verificación): el envío se omite y no cuenta como consentimiento del paciente', async () => {
  const a = await portal(patient());
  await reprogramarPaciente(a);
  assert.ok(omitido(await mensajes(a.code), /autorización de contacto registrada/));
  assert.deepEqual(await consentRows(await patientId(a.person.documentNumber)), []);
});

test('5. una revocación impide nuevos envíos y la última decisión es la que vale', async () => {
  const a = await portal(patient(), { verificada: true });
  const pid = await patientId(a.person.documentNumber);
  await reprogramarPersonal(a);
  assert.ok(elegible(await mensajes(a.code)));
  expect(await consent(pid, false), 201);
  await reprogramarPersonal(a);
  const rows = await mensajes(a.code);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, 'SIN_CANAL', 'lo anterior a la revocación queda como estaba');
  assert.equal(rows[1].status, 'OMITIDO');
  assert.match(rows[1].last_error, /autorización de contacto registrada/);
  expect(await consent(pid, true), 201);
  await reprogramarPersonal(a);
  assert.equal((await mensajes(a.code))[2].status, 'SIN_CANAL', 'una nueva autorización posterior vuelve a habilitar');
});

test('7. normalización internacional: la titularidad se compara en formato E.164, exacta y sin números parecidos', async () => {
  // Colombia: el mismo número escrito de varias formas es el mismo teléfono verificado; uno que difiere en un dígito, no.
  // (Un titular nuevo por caso: el portal admite pocas solicitudes sin verificar por documento.)
  const caso = async (escribir) => {
    const base = newPhone();
    const titular = await portal({ ...patient(), phone: base }, { verificada: true });
    const otra = await portal({ ...patient(), documentNumber: titular.person.documentNumber, phone: escribir(base) });
    await reprogramarPaciente(otra);
    return mensajes(otra.code);
  };
  assert.ok(elegible(await caso((n) => `+57${n}`)), '+57… es el mismo teléfono');
  assert.ok(elegible(await caso((n) => `57${n}`)), '57… es el mismo teléfono');
  assert.ok(omitido(await caso((n) => `${n.slice(0, -1)}${(Number(n.slice(-1)) + 1) % 10}`), /no coincide/), 'un dígito distinto es otro teléfono');
  assert.ok(omitido(await caso((n) => `+1${n}`), /no coincide/), 'otro indicativo es otro teléfono');

  // Internacional: titular confirmado por el personal con +1…; solo el mismo número en E.164 cuenta.
  const intl = '+13055550123';
  const { date, time } = nextSlot();
  const creada = expect(await api('/staff/appointments', {
    method: 'POST', cookie: recepcion,
    body: { ...patient({ phone: intl, contactConsent: true }), specialtyId: fx.service.id, siteId: fx.site.id, professionalId: fx.professional.id, date, time },
  }), 201);
  const doc = (await pool.query('SELECT p.document_number AS d FROM appointments a JOIN patients p ON p.id = a.patient_id WHERE a.id = $1', [creada.id])).rows[0].d;
  await reprogramarPersonal({ id: creada.id });
  assert.ok(elegible(await mensajes(creada.code, 'CITA_REPROGRAMADA')), '+13055550123 es el verificado');
  const otro = await portal({ ...patient(), documentNumber: doc, phone: '+13055550124' });
  const ambiguo = await portal({ ...patient(), documentNumber: doc, phone: '13055550123' }); // sin «+»: no se adivina el indicativo
  await reprogramarPaciente(otro);
  await reprogramarPaciente(ambiguo);
  assert.ok(omitido(await mensajes(otro.code), /no coincide/));
  assert.ok(omitido(await mensajes(ambiguo.code), /teléfono válido/), 'un número sin indicativo claro no se normaliza ni se adivina');
});

test('8. reprogramar por el personal y por el paciente aplican la misma regla (con teléfono coincidente y con otro)', async () => {
  const titular = await portal(patient(), { verificada: true });
  const ajeno = await portal({ ...patient(), documentNumber: titular.person.documentNumber, phone: newPhone() });
  for (const reprogramar of [reprogramarPersonal, reprogramarPaciente]) {
    await reprogramar(titular);
    await reprogramar(ajeno);
  }
  assert.ok(elegible(await mensajes(titular.code)) && (await mensajes(titular.code)).length === 2);
  assert.ok(omitido(await mensajes(ajeno.code), /no coincide/) && (await mensajes(ajeno.code)).length === 2);
});

test('9. sin filtración: ni las respuestas públicas ni los motivos guardados ni el listado exponen teléfonos, correos o documentos de otros', async () => {
  const titular = await portal({ ...patient(), email: 'titular.privado@ejemplo.test' }, { verificada: true });
  const intruso = await portal({ ...patient(), documentNumber: titular.person.documentNumber, phone: newPhone(), email: 'intruso@ejemplo.test' });
  const respuesta = await reprogramarPaciente(intruso);
  const vista = expect(await api('/public/manage/view', { method: 'POST', body: { token: intruso.token, documentNumber: intruso.person.documentNumber } }), 200);
  const consulta = expect(await api('/public/requests/lookup', { method: 'POST', body: { code: intruso.code, documentNumber: intruso.person.documentNumber } }), 200);
  for (const [nombre, cuerpo] of [['reprogramación', respuesta], ['gestión', vista], ['consulta', consulta]]) {
    const texto = JSON.stringify(cuerpo);
    for (const secreto of [titular.person.phone, titular.person.email, intruso.person.phone, intruso.person.email, titular.person.documentNumber]) {
      assert.equal(texto.includes(secreto), false, `${nombre}: no debe incluir «${secreto}»`);
    }
  }
  // Los motivos guardados son frases genéricas: sin cifras largas ni correos.
  for (const m of await todosLosMensajes(intruso.code)) {
    assert.equal(/\d{7,}|@/.test(m.last_error ?? ''), false, `motivo con datos personales: ${m.last_error}`);
    assert.equal((m.last_error ?? '').includes(titular.person.phone), false);
  }
  // El listado del centro de comunicaciones enmascara el destinatario y el detalle de la solicitud no lo expone.
  const lista = expect(await api(`/staff/communications?appointmentId=${intruso.id}&pageSize=50`, { cookie: recepcion }), 200);
  assert.ok(lista.items.length >= 1);
  for (const item of lista.items) assert.equal(JSON.stringify(item).includes(intruso.person.phone), false, 'destinatario enmascarado');
  const det = await detalle(intruso);
  assert.equal(JSON.stringify(det.notifications).includes(titular.person.phone), false);
  assert.equal(JSON.stringify(det.notifications).includes('titular.privado'), false);
});

test('10. el aviso manual conserva sus protecciones y distingue el estado del teléfono', async () => {
  const titular = await portal(patient(), { verificada: true });
  await reprogramarPersonal(titular);
  const verificado = (await detalle(titular)).manualNotice;
  assert.equal(verificado.phoneStatus, 'VERIFICADO_DEL_PACIENTE');
  assert.equal(verificado.eligible, true);
  assert.equal(verificado.authorization, 'REGISTRADA');

  const declarado = await portal(patient());
  await reprogramarPaciente(declarado);
  const sinVerificar = (await detalle(declarado)).manualNotice;
  assert.equal(sinVerificar.phoneStatus, 'DECLARADO_SIN_VERIFICAR');
  assert.equal(sinVerificar.eligible, true, 'la autorización declarada sigue permitiendo el aviso manual (con la advertencia)');
  assert.equal(sinVerificar.authorization, 'DECLARADA_EN_SOLICITUD');

  const otro = await portal({ ...patient(), documentNumber: titular.person.documentNumber, phone: newPhone() });
  await reprogramarPaciente(otro);
  const distinto = (await detalle(otro)).manualNotice;
  assert.equal(distinto.phoneStatus, 'DISTINTO_DEL_VERIFICADO');

  // Abrir WhatsApp no verifica nada: consultar el aviso no cambia la verificación ni las autorizaciones.
  const antes = (await pool.query('SELECT phone_verified_at, phone_verification_method FROM patients WHERE id = $1', [await patientId(declarado.person.documentNumber)])).rows[0];
  for (let i = 0; i < 3; i++) await detalle(declarado);
  const despues = (await pool.query('SELECT phone_verified_at, phone_verification_method FROM patients WHERE id = $1', [await patientId(declarado.person.documentNumber)])).rows[0];
  assert.deepEqual(despues, antes);
  assert.equal(antes.phone_verified_at, null);
  assert.deepEqual(await consentRows(await patientId(declarado.person.documentNumber)), []);
});

test('sin proveedor conectado nunca hay mensajes «enviados» ni «entregados» (en los datos de esta prueba)', async () => {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM communications c JOIN appointments a ON a.id = c.appointment_id
      WHERE a.site_id = $1 AND c.status IN ('ENVIADO','ENTREGADO')`, [fx.site.id],
  );
  assert.equal(rows[0].n, 0);
  const { rows: estados } = await pool.query(
    `SELECT DISTINCT c.status FROM communications c JOIN appointments a ON a.id = c.appointment_id WHERE a.site_id = $1`, [fx.site.id],
  );
  assert.deepEqual(estados.map((r) => r.status).sort(), ['OMITIDO', 'SIN_CANAL'], 'solo estados reales: omitido por una regla o sin canal');
});
