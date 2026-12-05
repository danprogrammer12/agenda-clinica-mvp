// «Gestionar mi solicitud»: solo el ENLACE PRIVADO (y el documento) abre la gestión. El código SOL-… es público, consecutivo y no autentica.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, appointmentId, day, expect, fixture, login, ownerPool, patient, pool, request, start, stop } from './helpers.js';

let admin;
let fx;

before(async () => {
  await start();
  admin = await login('admin');
  fx = await fixture(admin);
});
after(stop);

let offset = 40;
async function solicitud() {
  const person = patient();
  const sent = expect(await request(fx, day(offset++), '08:00', person), 201);
  return { person, code: sent.code, token: sent.managePath.split('/').pop(), managePath: sent.managePath, id: await appointmentId(sent.code) };
}
const manage = (action, body) => api(`/public/manage/${action}`, { method: 'POST', body });
const lookup = (body) => api('/public/requests/lookup', { method: 'POST', body });
const status = async (a) => (await pool.query('SELECT status, start_at FROM appointments WHERE id = $1', [a.id])).rows[0];

test('11. con el enlace privado completo y el documento se accede a la gestión, con datos mínimos', async () => {
  const a = await solicitud();
  assert.match(a.managePath, /^\/cita\/[A-Za-z0-9_-]{43}$/);
  const view = expect(await manage('view', { token: a.token, documentNumber: a.person.documentNumber }), 200);
  assert.equal(view.code, a.code);
  assert.equal(view.status, 'PENDIENTE');
  assert.equal(view.canCancel, true);
  const text = JSON.stringify(view);
  for (const secret of [a.person.documentNumber, a.person.phone, a.person.email, 'Paciente De Prueba', a.token]) {
    assert.equal(text.includes(secret), false, `la gestión no devuelve «${secret}»`);
  }
  assert.match(view.patientName, /^Paciente D\. P\.$/, 'nombre enmascarado');
});

test('el enlace privado no revela nada antes de validar el documento: el mismo 404 para enlace inexistente o documento distinto', async () => {
  const a = await solicitud();
  const wrongDocument = await manage('view', { token: a.token, documentNumber: '00000000' });
  const unknownToken = await manage('view', { token: 'x'.repeat(43), documentNumber: a.person.documentNumber });
  assert.equal(wrongDocument.status, 404);
  assert.deepEqual(wrongDocument.body, unknownToken.body, 'no se distingue cuál de los dos datos falló');
  assert.equal(JSON.stringify(wrongDocument.body).includes(a.code), false);
  assert.equal((await manage('view', { token: a.token })).status, 400, 'sin documento no hay consulta');
  assert.equal((await manage('view', { documentNumber: a.person.documentNumber })).status, 400, 'sin enlace tampoco');
});

test('12. el código SOL-… no sirve como llave: ni como enlace privado, ni solo, ni con un documento equivocado', async () => {
  const a = await solicitud();
  const doc = a.person.documentNumber;
  const antes = await status(a);

  // Como «enlace privado» (con relleno a la longitud de una clave, sin relleno o con el código de otra solicitud).
  for (const token of [a.code, a.code.padEnd(43, 'x'), a.code.padEnd(43, '0'), a.code.toLowerCase().padEnd(43, 'a'), `SOL-${'0'.repeat(39)}`]) {
    for (const action of ['view', 'cancel', 'reschedule']) {
      const body = { token, documentNumber: doc, ...(action === 'cancel' ? { reason: 'Intento con el código' } : {}),
        ...(action === 'reschedule' ? { professionalId: fx.professional.id, date: day(60), time: '09:00' } : {}) };
      const res = await manage(action, body);
      assert.ok([400, 404].includes(res.status), `${action} con ${token.slice(0, 12)}… respondió ${res.status}`);
    }
  }
  // La consulta pública es de solo lectura y exige código Y documento; nunca entrega el enlace privado.
  assert.equal((await lookup({ code: a.code })).status, 400);
  assert.equal((await lookup({ code: a.code, documentNumber: '00000000' })).status, 404);
  const ok = expect(await lookup({ code: a.code, documentNumber: doc }), 200);
  const text = JSON.stringify(ok);
  assert.equal(text.includes(a.token) || text.includes('managePath') || text.includes('/cita/'), false, 'la consulta no entrega el enlace privado');
  assert.equal(ok.canCancel, undefined);
  assert.equal(ok.canReschedule, undefined);

  // Nada cambió con tanto intento.
  assert.deepEqual(await status(a), antes);
});

test('el paciente cambia de sede desde su enlace y la cita confirmada vuelve a revisión', async () => {
  const other = await fixture(admin, { service: fx.service });
  const a = await solicitud();
  const doc = a.person.documentNumber;
  expect(await api(`/staff/appointments/${a.id}/confirm`, { method: 'POST', cookie: admin }), 200);
  // Como si el puente ya la hubiera creado en SaludSystem12 (el número es ficticio).
  await ownerPool().query(`UPDATE appointments SET saludsystem_ref = 'FICT-1' WHERE id = $1`, [a.id]);
  const moved = expect(await manage('reschedule', { token: a.token, documentNumber: doc, siteId: other.site.id, date: day(offset++), time: '10:00' }), 200);
  assert.equal(moved.siteId, other.site.id);
  assert.equal(moved.professionalId, other.professional.id);
  assert.equal(moved.status, 'REPROGRAMADA');
  const { rows: tasks } = await pool.query('SELECT saludsystem_ref AS ref, reason FROM saludsystem_manual_tasks WHERE appointment_id = $1', [a.id]);
  assert.deepEqual(tasks, [{ ref: 'FICT-1', reason: 'REPROGRAMADA' }]);

  // Una sede que no presta el servicio no ofrece turnos: la cita no se mueve.
  const unrelated = await fixture(admin);
  const refused = await manage('reschedule', { token: a.token, documentNumber: doc, siteId: unrelated.site.id, date: day(offset++), time: '10:00' });
  assert.equal(refused.status, 409);
  const { rows } = await pool.query('SELECT site_id FROM appointments WHERE id = $1', [a.id]);
  assert.equal(rows[0].site_id, other.site.id);
});

test('solo el enlace privado cancela o reprograma; con el documento correcto y sin él', async () => {
  const a = await solicitud();
  const doc = a.person.documentNumber;
  assert.equal((await manage('cancel', { token: a.token, documentNumber: '00000000', reason: 'No es mi documento' })).status, 404);
  assert.equal((await status(a)).status, 'PENDIENTE');
  const moved = expect(await manage('reschedule', { token: a.token, documentNumber: doc, professionalId: fx.professional.id, date: day(offset++), time: '09:30' }), 200);
  assert.equal(moved.status, 'PENDIENTE');
  const cancelled = expect(await manage('cancel', { token: a.token, documentNumber: doc, reason: 'Ya no puedo asistir' }), 200);
  assert.equal(cancelled.status, 'CANCELADA');
});
