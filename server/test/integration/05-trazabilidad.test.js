// Migración 004: registros históricos de solo inserción y versión de sesión por usuario.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, appointmentId, day, expect, fixture, login, PASSWORD, patient, pool, start, stop, verifiedRequest } from './helpers.js';

let admin;
let fx;

before(async () => {
  await start();
  admin = await login('admin');
  fx = await fixture(admin);
});
after(stop);

const rejectsHistoric = (promise) => assert.rejects(promise, (err) => {
  assert.equal(err.code, '42501'); // insufficient_privilege
  assert.match(err.message, /registro histórico de SALUTIS/);
  return true;
});

test('una solicitud rechazada conserva todo su historial; el historial y la auditoría no se editan ni se borran', async () => {
  // Solicitud verificada (OTP), para que tenga autorizaciones registradas que proteger (migración 005).
  const sent = expect(await verifiedRequest(fx, day(9), '09:30', patient()), 201);
  const id = await appointmentId(sent.code);
  expect(await api(`/staff/appointments/${id}/reject`, { method: 'POST', cookie: admin, body: { reason: 'Prueba de trazabilidad' } }), 200);

  const { rows: history } = await pool.query('SELECT id FROM appointment_status_history WHERE appointment_id = $1', [id]);
  assert.ok(history.length >= 2, 'creación y rechazo quedan en el historial');

  // Ni siquiera con acceso directo a la base de datos.
  await rejectsHistoric(pool.query('DELETE FROM appointments WHERE id = $1', [id]));
  await rejectsHistoric(pool.query("UPDATE appointment_status_history SET note = 'alterado' WHERE id = $1", [history[0].id]));
  await rejectsHistoric(pool.query('DELETE FROM appointment_status_history WHERE id = $1', [history[0].id]));
  await rejectsHistoric(pool.query('DELETE FROM consent_records WHERE appointment_id = $1', [id]));
  await rejectsHistoric(pool.query("UPDATE consent_records SET granted = false WHERE appointment_id = $1", [id]));
  const { rows: [log] } = await pool.query('SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1');
  await rejectsHistoric(pool.query('UPDATE audit_logs SET action = action WHERE id = $1', [log.id]));
  await rejectsHistoric(pool.query('DELETE FROM audit_logs WHERE id = $1', [log.id]));

  const { rows: [still] } = await pool.query('SELECT status FROM appointments WHERE id = $1', [id]);
  assert.equal(still.status, 'RECHAZADA');
  const { rows: after } = await pool.query('SELECT id FROM appointment_status_history WHERE appointment_id = $1', [id]);
  assert.equal(after.length, history.length);
});

test('cerrar sesión o cambiar la contraseña invalida las sesiones abiertas', async () => {
  const username = `qa_sesion_${Date.now().toString(36)}`;
  const { id } = expect(await api('/admin/users', {
    method: 'POST', cookie: admin, body: { username, fullName: 'Usuario Sesión QA', password: PASSWORD, role: 'CONSULTA' },
  }), 201);

  // Dos sesiones del mismo usuario: cerrar una cierra todas.
  const a = await login(username);
  const b = await login(username);
  expect(await api('/staff/appointments', { cookie: b }), 200);
  expect(await api('/auth/logout', { method: 'POST', cookie: a, body: {} }), 204);
  expect(await api('/staff/appointments', { cookie: a }), 401);
  expect(await api('/staff/appointments', { cookie: b }), 401);

  // El administrador cambia la contraseña: la sesión abierta deja de valer y la contraseña anterior no sirve.
  const c = await login(username);
  expect(await api('/staff/appointments', { cookie: c }), 200);
  const nueva = 'NuevaClave*2026';
  expect(await api(`/admin/users/${id}`, { method: 'PATCH', cookie: admin, body: { password: nueva } }), 200);
  expect(await api('/staff/appointments', { cookie: c }), 401);
  expect(await api('/auth/login', { method: 'POST', body: { username, password: PASSWORD } }), 401);
  const d = await login(username, nueva);
  expect(await api('/staff/appointments', { cookie: d }), 200);
});
