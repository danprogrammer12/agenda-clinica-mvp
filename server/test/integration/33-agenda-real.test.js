// Turnos reales de SaludSystem12: recepción por el conector, disponibilidad, reserva, confirmación y retorno a «schedules».
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createSalutis } from '../../../connector/nucleo.js';
import { api, apiBaseUrl, appointmentId, day, expect, fixture, login, ownerPool, pool, request, slotsFor, start, stop } from './helpers.js';
import { isoWeekday, toInstant } from '../../src/lib/time.js';

const DAYS = ['LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO', 'DOMINGO'];
const date = day(4);
const dia = DAYS[isoWeekday(date) - 1];
const tag = Date.now() % 1e8;
const codeA = `RA${tag}`;
const codeB = `RB${tag}`;

let admin; let fx; let salutis;
const turno = (inicio, fin, over = {}) => ({ codigo: codeA, dia, inicio, fin, ...over });
const base = () => [
  turno('07:00', '07:20'),                      // fuera del horario de la sede
  turno('08:10', '08:30'), turno('09:05', '09:10'), turno('10:00', '11:00', { codigo: codeB }),
  turno('11:50', '12:10'),                      // termina después del cierre de la sede
  turno('09:30', '09:50', { dia: '' }),
];
const times = async (f = fx, extra = '') => (await slotsFor(f, date, extra)).map((s) => s.time);
const SCHEDULED = ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30'];
const REAL = ['08:10', '09:05', '10:00'];
const settings = (agenda) => api('/staff/saludsystem/settings', { method: 'PUT', cookie: admin, body: { agenda } });
const setCodes = (id, codes) => api(`/staff/saludsystem/professionals/${id}/codes`, { method: 'PUT', cookie: admin, body: { codes } });

before(async () => {
  await start();
  admin = await login('admin');
  fx = await fixture(admin); // horario semanal 08:00–12:00, servicio de 30 min
  expect(await api(`/staff/catalog/sites/${fx.site.id}/hours`, {
    method: 'PUT', cookie: admin, body: { hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, open: '08:00', close: '12:00' })) },
  }), 200);
  expect(await setCodes(fx.professional.id, [{ code: codeA, isPrimary: true }, { code: codeB }]), 200);
  const { key } = expect(await api('/staff/saludsystem/connector/key', { method: 'POST', cookie: admin }), 200);
  salutis = createSalutis({ url: apiBaseUrl(), llave: key });
});
after(async () => {
  await api('/staff/saludsystem/connector/key', { method: 'DELETE', cookie: admin });
  await stop();
});

test('sin turnos recibidos se usa el horario semanal; al recibirlos se ofrecen exactamente esos', async () => {
  assert.deepEqual(await times(), SCHEDULED);
  const r = await salutis.agenda([...base(), turno('08:00', '08:20', { codigo: 'DESCONOCIDO' })]);
  assert.equal(r.saved, 5);
  const slots = await slotsFor(fx, date);
  assert.deepEqual(slots.map((s) => s.time), REAL);
  assert.deepEqual(slots.map((s) => (Date.parse(s.endAt) - Date.parse(s.startAt)) / 60_000), [20, 5, 60]);
  assert.deepEqual(await times(fx, `&siteId=${fx.site.id}&professionalId=${fx.professional.id}`), REAL);
});

test('una lista vacía, solo basura o una petición inválida no borran nada', async () => {
  assert.equal((await salutis.agenda([])).saved, 0);
  assert.equal((await salutis.agenda([turno('xx', '09:00'), null])).saved, 0);
  await assert.rejects(salutis.agenda('no es una lista'), /400/);
  assert.deepEqual(await times(), REAL);
});

test('miles de turnos en un envío y reemplazo de los anteriores', async () => {
  const many = [];
  for (let i = 0; i < 6000; i++) {
    const m = 360 + (i % 700);
    const hm = (x) => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
    many.push(turno(hm(m), hm(m + 5), { dia: DAYS[Math.floor(i / 700) % 6] }));
  }
  assert.ok((await salutis.agenda(many)).saved > 4000);
  await salutis.agenda(base());
  assert.deepEqual(await times(), REAL);
});

test('se puede apagar, y los turnos desactualizados o de un código inactivo vuelven al horario semanal', async () => {
  expect(await settings({ enabled: false }), 200);
  assert.deepEqual(await times(), SCHEDULED);
  expect(await settings({ enabled: true }), 200);

  await pool.query("UPDATE external_agenda_slots SET synced_at = now() - interval '80 hours' WHERE code = ANY($1)", [[codeA, codeB]]);
  assert.deepEqual(await times(), SCHEDULED);
  expect(await settings({ maxAgeHours: 100 }), 200);
  assert.deepEqual(await times(), REAL);
  expect(await settings({ maxAgeHours: 72 }), 200);
  await salutis.agenda(base());

  expect(await setCodes(fx.professional.id, [{ code: codeA, isPrimary: true, active: false }]), 200);
  assert.deepEqual(await times(), SCHEDULED);
  expect(await setCodes(fx.professional.id, [{ code: codeA, isPrimary: true }, { code: codeB }]), 200);
  assert.deepEqual(await times(), REAL);
});

test('ocupados, citas, festivos y la validación de reserva usan los turnos reales', async () => {
  expect(await request(fx, date, '08:00'), 409); // hora del horario semanal que no es turno real

  await salutis.busy([{ numero: `O${tag}`, codigoMed: codeB, fecha: date.replaceAll('-', ''), hora: '09:05', horaFin: '09:10' }]);
  assert.deepEqual(await times(), ['08:10', '10:00']);

  const { code } = expect(await request(fx, date, '10:00'), 201);
  const id = await appointmentId(code);
  const row = async () => (await pool.query('SELECT start_at, end_at, status FROM appointments WHERE id = $1', [id])).rows[0];
  assert.equal((await row()).end_at - (await row()).start_at, 60 * 60_000);

  // Solicitud recibida con la duración del servicio: al confirmar toma la del turno real.
  await ownerPool().query("UPDATE appointments SET end_at = start_at + interval '30 minutes' WHERE id = $1", [id]);
  expect(await api(`/staff/appointments/${id}/confirm`, { method: 'POST', cookie: admin, body: {} }), 200);
  assert.equal((await row()).end_at - (await row()).start_at, 60 * 60_000);
  assert.deepEqual(await times(), ['08:10']);

  expect(await api(`/staff/appointments/${id}/reschedule`, { method: 'POST', cookie: admin, body: { date, time: '11:00' } }), 409);
  expect(await api(`/staff/appointments/${id}/reschedule`, { method: 'POST', cookie: admin, body: { date, time: '08:10' } }), 200);
  assert.equal((await row()).start_at.getTime(), toInstant(date, '08:10').getTime());

  expect(await api('/staff/catalog/exceptions/holidays', { method: 'POST', cookie: admin, body: { kind: 'FESTIVO', siteId: fx.site.id, items: [{ date }] } }), 201);
  assert.deepEqual(await times(), []);
});

test('la asignación elige entre quienes tienen ese turno real', async () => {
  const other = await fixture(admin, { site: fx.site, service: fx.service });
  const codeC = `RC${tag}`;
  expect(await setCodes(other.professional.id, [{ code: codeC, isPrimary: true }]), 200);
  await salutis.agenda([turno('08:45', '09:00', { codigo: codeC })]);
  const free = day(5);
  const freeDay = DAYS[isoWeekday(free) - 1];
  await salutis.agenda([turno('08:45', '09:00', { codigo: codeC, dia: freeDay })]);
  const { code } = expect(await request(fx, free, '08:45', { professionalId: null }), 201);
  const { rows } = await pool.query('SELECT professional_id FROM appointments WHERE code = $1', [code]);
  assert.equal(rows[0].professional_id, other.professional.id);
});
