// Pruebas unitarias del cálculo de turnos (no requieren base de datos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSlots, overlapsAny } from '../../src/modules/catalog/slots.js';
import { toInstant, overlaps, isoWeekday, addDays, localDate, localTime } from '../../src/lib/time.js';

const DATE = '2030-01-15'; // fecha futura fija
const win = (over = {}) => ({
  professionalId: 1, professionalName: 'Profesional A', siteId: 10, siteName: 'Sede 1', startMin: 8 * 60, endMin: 10 * 60, ...over,
});
const times = (slots) => slots.map((s) => s.time);
const at = (time) => toInstant(DATE, time);

test('divide la ventana en turnos de la duración del servicio', () => {
  const slots = buildSlots({ date: DATE, windows: [win()], durationMin: 30, now: 0 });
  assert.deepEqual(times(slots), ['08:00', '08:30', '09:00', '09:30']);
  assert.equal(slots[0].startAt, at('08:00').toISOString());
  assert.equal(slots[0].endAt, at('08:30').toISOString());
  assert.equal(slots[0].siteId, 10);
});

test('un turno que no cabe completo antes del cierre no se ofrece', () => {
  const slots = buildSlots({ date: DATE, windows: [win({ endMin: 9 * 60 + 15 })], durationMin: 30, now: 0 });
  assert.deepEqual(times(slots), ['08:00', '08:30']);
});

test('un intervalo de 5 minutos configurado en un servicio de 30 produce turnos cada 5', () => {
  const slots = buildSlots({ date: DATE, windows: [win({ endMin: 9 * 60 })], durationMin: 30, stepMin: 5, now: 0 });
  assert.deepEqual(times(slots), ['08:00', '08:05', '08:10', '08:15', '08:20', '08:25', '08:30']);
});

test('sin intervalo, horarios de profesionales desfasados también dejan inicios separados por 5 minutos', () => {
  const windows = [win({ endMin: 9 * 60 }), win({ professionalId: 2, professionalName: 'Profesional B', startMin: 8 * 60 + 5, endMin: 9 * 60 + 5 })];
  const slots = buildSlots({ date: DATE, windows, durationMin: 30, now: 0 });
  assert.deepEqual(times(slots), ['08:00', '08:05', '08:30', '08:35']);
});

test('el intervalo entre turnos puede ser distinto de la duración', () => {
  const slots = buildSlots({ date: DATE, windows: [win({ endMin: 9 * 60 })], durationMin: 30, stepMin: 15, now: 0 });
  assert.deepEqual(times(slots), ['08:00', '08:15', '08:30']);
});

test('no ofrece turnos que ya pasaron', () => {
  const slots = buildSlots({ date: DATE, windows: [win()], durationMin: 30, now: at('09:00').getTime() });
  assert.deepEqual(times(slots), ['09:30']);
});

test('descuenta citas activas por solapamiento, no solo por hora de inicio', () => {
  // Cita de 40 minutos (08:20–09:00) de otro servicio del mismo profesional.
  const taken = [{ professionalId: 1, startAt: at('08:20'), endAt: at('09:00') }];
  const slots = buildSlots({ date: DATE, windows: [win()], taken, durationMin: 30, now: 0 });
  assert.deepEqual(times(slots), ['09:00', '09:30']);
});

test('la cita de un profesional no bloquea a otro', () => {
  const windows = [win(), win({ professionalId: 2, professionalName: 'Profesional B' })];
  const taken = [{ professionalId: 1, startAt: at('08:00'), endAt: at('08:30') }];
  const slots = buildSlots({ date: DATE, windows, taken, durationMin: 60, now: 0 });
  assert.deepEqual(slots.map((s) => `${s.time}/${s.professionalId}`), ['08:00/2', '09:00/1', '09:00/2']);
});

test('un festivo (cierre global) deja el día sin turnos', () => {
  const closures = [{ siteId: null, professionalId: null, startAt: at('00:00'), endAt: toInstant('2030-01-16', '00:00') }];
  assert.deepEqual(buildSlots({ date: DATE, windows: [win()], closures, durationMin: 30, now: 0 }), []);
});

test('un bloqueo parcial solo quita los turnos que toca', () => {
  const closures = [{ siteId: null, professionalId: null, startAt: at('08:45'), endAt: at('09:15') }];
  const slots = buildSlots({ date: DATE, windows: [win()], closures, durationMin: 30, now: 0 });
  assert.deepEqual(times(slots), ['08:00', '09:30']);
});

test('la ausencia de un profesional o el cierre de una sede no afectan a los demás', () => {
  const windows = [win(), win({ professionalId: 2, professionalName: 'Profesional B', siteId: 20, siteName: 'Sede 2' })];
  const day = { startAt: at('00:00'), endAt: toInstant('2030-01-16', '00:00') };
  const absence = buildSlots({ date: DATE, windows, closures: [{ siteId: null, professionalId: 1, ...day }], durationMin: 60, now: 0 });
  assert.ok(absence.length > 0 && absence.every((s) => s.professionalId === 2));
  const siteClosed = buildSlots({ date: DATE, windows, closures: [{ siteId: 20, professionalId: null, ...day }], durationMin: 60, now: 0 });
  assert.ok(siteClosed.length > 0 && siteClosed.every((s) => s.siteId === 10));
});

test('ventanas solapadas (horario + apertura extra) no duplican turnos', () => {
  const windows = [win({ endMin: 9 * 60 }), win({ startMin: 8 * 60 + 30, endMin: 9 * 60 + 30 })];
  const slots = buildSlots({ date: DATE, windows, durationMin: 30, now: 0 });
  assert.deepEqual(times(slots), ['08:00', '08:30', '09:00']);
});

test('sin reglas de disponibilidad configuradas no hay turnos', () => {
  assert.deepEqual(buildSlots({ date: DATE, windows: [], durationMin: 30, now: 0 }), []);
});

test('overlapsAny detecta cruces de bloques horarios; los contiguos no se cruzan', () => {
  const blocks = [{ startMin: 480, endMin: 720 }];
  assert.equal(overlapsAny(700, 800, blocks), true);
  assert.equal(overlapsAny(720, 800, blocks), false);
  assert.equal(overlapsAny(400, 480, blocks), false);
  assert.equal(overlaps(1, 5, 5, 9), false);
});

test('utilidades de fecha en zona horaria de Bogotá', () => {
  assert.equal(toInstant('2030-01-15', '08:00').toISOString(), '2030-01-15T13:00:00.000Z');
  assert.equal(localDate(new Date('2030-01-16T03:30:00Z')), '2030-01-15'); // 22:30 del día anterior en Bogotá
  assert.equal(localTime(new Date('2030-01-16T03:30:00Z')), '22:30');
  assert.equal(isoWeekday('2030-01-15'), 2); // martes
  assert.equal(isoWeekday('2030-01-20'), 7); // domingo
  assert.equal(addDays('2030-01-31', 1), '2030-02-01');
});
