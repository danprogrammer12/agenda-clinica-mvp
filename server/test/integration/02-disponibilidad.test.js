// Reglas de disponibilidad: horarios, sedes, bloqueos, festivos, ausencias, aperturas y solapamientos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, appointmentId, day, expect, fixture, login, pool, request, slotsFor, start, stop } from './helpers.js';
import { isoWeekday } from '../../src/lib/time.js';

let admin;
let fx;

before(async () => {
  await start();
  admin = await login('admin');
  fx = await fixture(admin);
});
after(stop);

const post = (path, body) => api(path, { method: 'POST', cookie: admin, body });
const times = (slots) => slots.map((s) => s.time);

test('sin reglas configuradas el servicio no ofrece horarios (pendiente de configuración)', async () => {
  const { id } = expect(await post('/staff/catalog/services', { name: `Servicio QA sin agenda ${Date.now()}`, slotMinutes: 30 }), 201);
  assert.deepEqual(expect(await api(`/catalog/availability?specialtyId=${id}&date=${day(2)}`), 200), []);
  const all = expect(await api('/catalog/services'), 200);
  assert.equal(all.find((s) => s.id === id).bookable, false);
  assert.ok(!expect(await api('/catalog/services?bookable=true'), 200).some((s) => s.id === id));
});

test('los horarios de un profesional no pueden solaparse ni salirse de su sede', async () => {
  const path = `/staff/catalog/professionals/${fx.professional.id}/schedules`;
  expect(await post(path, { siteId: fx.site.id, weekday: 1, start: '11:00', end: '13:00' }), 409); // se cruza con 08:00–12:00
  expect(await post(path, { siteId: fx.site.id, weekday: 1, start: '10:00', end: '09:00' }), 400); // fin antes del inicio
  expect(await post(path, { siteId: fx.site.id, weekday: 1, start: '12:00', end: '13:00' }), 201); // contiguo: permitido

  // Sede a la que el profesional no está asociado.
  const other = expect(await post('/staff/catalog/sites', { name: `Sede QA ajena ${Date.now()}` }), 201);
  expect(await post(path, { siteId: other.id, weekday: 2, start: '14:00', end: '15:00' }), 400);

  // Aun asociado a dos sedes, no puede atender en ambas a la misma hora.
  expect(await api(`/staff/catalog/professionals/${fx.professional.id}`, { method: 'PATCH', cookie: admin, body: { siteIds: [fx.site.id, other.id] } }), 200);
  expect(await post(path, { siteId: other.id, weekday: 2, start: '09:00', end: '10:00' }), 409);
  const added = expect(await post(path, { siteId: other.id, weekday: 2, start: '14:00', end: '15:00' }), 201);
  // No se puede quitar una sede con horarios vigentes.
  expect(await api(`/staff/catalog/professionals/${fx.professional.id}`, { method: 'PATCH', cookie: admin, body: { siteIds: [fx.site.id] } }), 409);
  expect(await api(`/staff/catalog/schedules/${added.id}`, { method: 'DELETE', cookie: admin }), 200);
  expect(await api(`/staff/catalog/professionals/${fx.professional.id}`, { method: 'PATCH', cookie: admin, body: { siteIds: [fx.site.id] } }), 200);
});

test('el horario de atención de la sede limita los horarios de sus profesionales', async () => {
  const local = await fixture(admin, { days: [] });
  const hours = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, open: '08:00', close: '17:00' }));
  expect(await api(`/staff/catalog/sites/${local.site.id}/hours`, { method: 'PUT', cookie: admin, body: { hours } }), 200);
  expect(await api(`/staff/catalog/sites/${local.site.id}/hours`, {
    method: 'PUT', cookie: admin, body: { hours: [{ weekday: 1, open: '08:00', close: '12:00' }, { weekday: 1, open: '11:00', close: '15:00' }] },
  }), 409);
  const path = `/staff/catalog/professionals/${local.professional.id}/schedules`;
  expect(await post(path, { siteId: local.site.id, weekday: 1, start: '07:00', end: '10:00' }), 409); // antes de abrir
  expect(await post(path, { siteId: local.site.id, weekday: 6, start: '08:00', end: '10:00' }), 409); // sábado: la sede no atiende
  expect(await post(path, { siteId: local.site.id, weekday: 1, start: '08:00', end: '10:00' }), 201);
  const sites = expect(await api('/catalog/sites'), 200);
  assert.equal(sites.find((s) => s.id === local.site.id).hours.length, 5);
});

test('bloqueos, festivos y ausencias cierran la agenda; al eliminarlos se reabre', async () => {
  const date = day(12);
  assert.equal((await slotsFor(fx, date)).filter((s) => s.time < '12:00').length, 8);

  // Bloqueo parcial del profesional (09:00–10:00).
  const block = expect(await post('/staff/catalog/exceptions', {
    kind: 'BLOQUEO', professionalId: fx.professional.id, dateFrom: date, dateTo: date, timeFrom: '09:00', timeTo: '10:00', reason: 'Reunión',
  }), 201);
  const withBlock = times(await slotsFor(fx, date));
  assert.ok(!withBlock.includes('09:00') && !withBlock.includes('09:30') && withBlock.includes('08:30') && withBlock.includes('10:00'));

  // Festivo: toda la clínica, día completo.
  const holiday = expect(await post('/staff/catalog/exceptions', { kind: 'FESTIVO', dateFrom: date, dateTo: date, reason: 'Festivo de prueba' }), 201);
  assert.deepEqual(await slotsFor(fx, date), []);
  assert.ok((await slotsFor(fx, day(13))).length > 0, 'el festivo no afecta al día siguiente');
  expect(await request(fx, date, '08:00'), 409); // tampoco se puede solicitar saltándose la consulta

  const listed = expect(await api(`/staff/catalog/exceptions?from=${date}&to=${date}`, { cookie: admin }), 200);
  assert.deepEqual(listed.map((e) => e.kind).sort(), ['BLOQUEO', 'FESTIVO']);

  expect(await api(`/staff/catalog/exceptions/${holiday.id}`, { method: 'DELETE', cookie: admin }), 200);
  expect(await api(`/staff/catalog/exceptions/${block.id}`, { method: 'DELETE', cookie: admin }), 200);
  assert.ok(times(await slotsFor(fx, date)).includes('09:00'));

  // Reglas de datos de las excepciones.
  expect(await post('/staff/catalog/exceptions', { kind: 'AUSENCIA', dateFrom: date, dateTo: date }), 400); // falta el profesional
  expect(await post('/staff/catalog/exceptions', { kind: 'BLOQUEO', dateFrom: date, dateTo: day(11) }), 400); // rango invertido
  expect(await post('/staff/catalog/exceptions', { kind: 'APERTURA_EXTRA', dateFrom: date, dateTo: date, timeFrom: '14:00', timeTo: '16:00' }), 400);
});

test('un cierre no cancela citas: informa cuántas afecta y el asistente las señala', async () => {
  const date = day(14);
  const sent = expect(await request(fx, date, '08:00'), 201);
  const absence = expect(await post('/staff/catalog/exceptions', {
    kind: 'AUSENCIA', professionalId: fx.professional.id, dateFrom: date, dateTo: date, reason: 'Incapacidad',
  }), 201);
  assert.equal(absence.affectedAppointments, 1);
  const { rows } = await pool.query('SELECT status FROM appointments WHERE code = $1', [sent.code]);
  assert.equal(rows[0].status, 'PENDIENTE', 'el sistema no cancela ni modifica por su cuenta');
  const summary = expect(await api('/staff/assistant/summary', { cookie: admin }), 200);
  assert.ok(summary.findings.find((f) => f.key === 'conflicto_agenda')?.items.some((i) => i.code === sent.code));
  expect(await api(`/staff/catalog/exceptions/${absence.id}`, { method: 'DELETE', cookie: admin }), 200);
});

test('una apertura extraordinaria abre agenda fuera del horario semanal', async () => {
  const local = await fixture(admin, { days: [] }); // sin horario semanal
  const date = day(15);
  assert.deepEqual(await slotsFor(local, date), []);
  expect(await post('/staff/catalog/exceptions', {
    kind: 'APERTURA_EXTRA', professionalId: local.professional.id, siteId: local.site.id,
    dateFrom: date, dateTo: date, timeFrom: '14:00', timeTo: '15:30', reason: 'Jornada especial',
  }), 201);
  assert.deepEqual(times(await slotsFor(local, date)), ['14:00', '14:30', '15:00']);
  // No se pueden registrar dos aperturas del mismo profesional que se crucen.
  expect(await post('/staff/catalog/exceptions', {
    kind: 'APERTURA_EXTRA', professionalId: local.professional.id, siteId: local.site.id, dateFrom: date, dateTo: date, timeFrom: '15:00', timeTo: '16:00',
  }), 409);
  expect(await request(local, date, '14:30'), 201);
});

test('servicios de distinta duración del mismo profesional no se solapan', async () => {
  const short = expect(await post('/staff/catalog/services', { name: `Servicio QA corto ${Date.now()}`, slotMinutes: 20 }), 201);
  expect(await api(`/staff/catalog/professionals/${fx.professional.id}`, {
    method: 'PATCH', cookie: admin, body: { serviceIds: [fx.service.id, short.id] },
  }), 200);
  const date = day(16);
  const shortFx = { ...fx, service: { id: short.id } };
  const confirm = async (res) => expect(await api(`/staff/appointments/${await appointmentId(res.code)}/confirm`, { method: 'POST', cookie: admin, body: {} }), 200);
  await confirm(expect(await request(fx, date, '08:00'), 201)); // 30 minutos confirmada: 08:00–08:30

  const free = times(await slotsFor(shortFx, date));
  assert.ok(!free.includes('08:00') && !free.includes('08:20'), '08:20–08:40 se cruza con la cita de 08:00–08:30');
  assert.ok(free.includes('08:40'));
  expect(await request(shortFx, date, '08:20'), 409);
  const short840 = expect(await request(shortFx, date, '08:40'), 201); // 08:40–09:00, pendiente
  assert.ok(times(await slotsFor(fx, date)).includes('08:30'), 'una pendiente no ocupa el turno');
  await confirm(short840);
  // Y al revés: el servicio largo ya no cabe a las 08:30 (se cruzaría con 08:40–09:00 confirmada).
  assert.ok(!times(await slotsFor(fx, date)).includes('08:30'));
});

test('servicio, profesional o sede inactivos dejan de ofrecerse', async () => {
  const local = await fixture(admin);
  const date = day(17);
  assert.ok((await slotsFor(local, date)).length > 0);
  const toggle = (path, active) => api(path, { method: 'PATCH', cookie: admin, body: { active } });

  for (const path of [
    `/staff/catalog/professionals/${local.professional.id}`,
    `/staff/catalog/sites/${local.site.id}`,
    `/staff/catalog/services/${local.service.id}`,
  ]) {
    expect(await toggle(path, false), 200);
    assert.deepEqual(await slotsFor(local, date), [], `${path} inactivo`);
    expect(await request(local, date, '08:00'), path.includes('services') ? 400 : 409);
    expect(await toggle(path, true), 200);
  }
  assert.ok((await slotsFor(local, date)).length > 0);

  expect(await toggle(`/staff/catalog/services/${local.service.id}`, false), 200);
  assert.ok(!expect(await api('/catalog/services'), 200).some((s) => s.id === local.service.id), 'el portal solo muestra servicios habilitados');
  assert.ok(expect(await api('/staff/catalog/services', { cookie: admin }), 200).some((s) => s.id === local.service.id && !s.active));
});

test('filtros de disponibilidad por sede y profesional, y horario según el día de la semana', async () => {
  const second = await fixture(admin, { site: fx.site, service: fx.service, start: '14:00', end: '16:00', days: [isoWeekday(day(18))] });
  const date = day(18);
  const all = await slotsFor(fx, date);
  assert.ok(all.some((s) => s.professionalId === fx.professional.id) && all.some((s) => s.professionalId === second.professional.id));
  const onlySecond = await slotsFor(fx, date, `&professionalId=${second.professional.id}`);
  assert.deepEqual(times(onlySecond), ['14:00', '14:30', '15:00', '15:30']);
  assert.ok((await slotsFor(fx, date, `&siteId=${fx.site.id}`)).length === all.length);
  assert.deepEqual(await slotsFor(fx, date, '&siteId=999999999'), []);
  // El segundo profesional solo atiende ese día de la semana.
  assert.deepEqual(await slotsFor(fx, day(19), `&professionalId=${second.professional.id}`), []);

  // Sin preferencia de profesional, la solicitud se asigna al primero libre a esa hora.
  const sent = expect(await request(fx, date, '14:00', { professionalId: null }), 201);
  assert.equal(sent.professionalName, second.professional.fullName);
  const id = await appointmentId(sent.code);
  const { rows } = await pool.query('SELECT professional_id FROM appointments WHERE id = $1', [id]);
  assert.equal(rows[0].professional_id, second.professional.id);
});

test('reducir el horario de la sede deja de ofrecer turnos por fuera, aunque la agenda del profesional sea más amplia', async () => {
  const fx = await fixture(admin, { start: '08:00', end: '12:00' });
  const date = day(9);
  const setHours = async (hours) => expect(await api(`/staff/catalog/sites/${fx.site.id}/hours`, { method: 'PUT', cookie: admin, body: { hours } }), 200);
  const times = async () => (await slotsFor(fx, date, `&professionalId=${fx.professional.id}`)).map((s) => s.time);
  const everyDay = (open, close) => [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, open, close }));

  assert.equal((await times()).length, 8, 'sin horario de sede no hay restricción');
  const narrowed = await setHours(everyDay('09:00', '10:00'));
  assert.equal(narrowed.schedulesOutside, 7, 'avisa cuántos bloques de profesionales quedaron por fuera');
  assert.deepEqual(await times(), ['09:00', '09:30']);

  // Un día sin bloques está cerrado.
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  await setHours(everyDay('08:00', '12:00').filter((h) => h.weekday !== weekday));
  assert.deepEqual(await times(), []);

  assert.equal((await setHours([])).schedulesOutside, 0);
  assert.equal((await times()).length, 8);
});
