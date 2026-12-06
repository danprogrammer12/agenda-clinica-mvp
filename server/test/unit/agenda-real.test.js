// Turnos reales: normalización, sede, horario de la sede, turnos fijos y conector (sin base de datos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agendaNotInstalled, syncOnce } from '../../../connector/nucleo.js';

process.env.JWT_SECRET ||= 'secreto-exclusivo-de-pruebas-0123456789abcdef';
process.env.DATABASE_URL ||= 'postgresql://sin-uso@127.0.0.1:1/sin-uso';
const { normalizeTurnos, siteForTurn, withinSiteHours } = await import('../../src/modules/catalog/real-agenda.js');
const { buildSlots } = await import('../../src/modules/catalog/slots.js');

const turno = (over = {}) => ({ codigo: 'A1', dia: 'LUNES', inicio: '08:00', fin: '08:20', ...over });

test('descarta filas mal escritas y repetidas', () => {
  const out = normalizeTurnos([
    turno(), turno(), turno({ dia: ' miércoles ' }), turno({ dia: '' }), turno({ dia: 'LUNEZ' }), turno({ inicio: '8:00' }),
    turno({ fin: '25:00' }), turno({ fin: '08:00' }), turno({ inicio: '09:00', fin: '08:00' }), turno({ fin: '18:00' }),
    turno({ codigo: ' ' }), null, 'x',
  ]);
  assert.deepEqual(out.map((t) => t.weekday), [1, 3]);
});

test('sede del turno: la del bloque, la única posible o ninguna', () => {
  const schedules = [{ siteId: 1, weekday: 1, startMin: 480, endMin: 720 }, { siteId: 2, weekday: 1, startMin: 780, endMin: 1020 }];
  assert.equal(siteForTurn({ startMin: 800, weekday: 1, schedules, siteIds: [1, 2] }), 2);
  assert.equal(siteForTurn({ startMin: 750, weekday: 1, schedules, siteIds: [1, 2] }), null);
  assert.equal(siteForTurn({ startMin: 1100, weekday: 1, schedules: [schedules[0]], siteIds: [1, 2] }), 1);
  assert.equal(siteForTurn({ startMin: 480, weekday: 6, schedules: [schedules[0]], siteIds: [1] }), 1);
  assert.equal(siteForTurn({ startMin: 480, weekday: 6, schedules, siteIds: [] }), null);
});

test('un turno fuera del horario publicado de la sede no se ofrece ni se recorta', () => {
  const hours = [{ site_id: 1, weekday: 1, open_time: '08:00:00', close_time: '12:00:00' }];
  const at = (startMin, endMin, siteId = 1) => withinSiteHours({ siteId, startMin, endMin }, hours, 1);
  assert.equal(at(480, 500), true);
  assert.equal(at(470, 490), false);
  assert.equal(at(710, 730), false);
  assert.equal(at(300, 320, 2), true, 'sede sin horario: no restringe');
  assert.equal(withinSiteHours({ siteId: 1, startMin: 480, endMin: 500 }, hours, 6), false, 'día sin bloque: cerrado');
});

test('turnos fijos: uno por ventana, con su propia duración, sin repetir la hora de inicio', () => {
  const w = (startMin, endMin) => ({ professionalId: 1, professionalName: 'P', siteId: 1, siteName: 'S', startMin, endMin, fixed: true });
  const slots = buildSlots({ date: '2030-01-07', windows: [w(480, 485), w(485, 545), w(485, 500)], durationMin: 30, now: 0 });
  assert.deepEqual(slots.map((s) => [s.time, (Date.parse(s.endAt) - Date.parse(s.startAt)) / 60_000]), [['08:00', 5], ['08:05', 60]]);
});

const fakeSalutis = (over = {}) => {
  const sent = { busy: 0, agenda: [] };
  return {
    sent,
    config: async () => ({ codigos: ['A1'], desde: '20300101', hasta: '20300201' }),
    busy: async (slots) => { sent.busy++; return { fetched: slots.length }; },
    agenda: async (turnos) => { sent.agenda.push(turnos); return { saved: turnos.length }; },
    ...over,
  };
};
const readSlots = async () => [{}];

test('conector: sin procedimiento, con error o sin turnos, los ocupados se envían igual', async () => {
  for (const readAgenda of [undefined, async () => null, async () => [], async () => { throw new Error('SQL'); }]) {
    const salutis = fakeSalutis();
    const r = await syncOnce({ salutis, readSlots, readAgenda });
    assert.equal(r.fetched, 1);
    assert.equal(salutis.sent.busy, 1);
    assert.equal(salutis.sent.agenda.length, 0);
  }
  const old = fakeSalutis({ agenda: async () => { throw new Error('Salutis respondió 404'); } }); // API sin la ruta nueva
  assert.match((await syncOnce({ salutis: old, readSlots, readAgenda: async () => [turno()] })).agendaError, /404/);
  const ok = fakeSalutis();
  assert.equal((await syncOnce({ salutis: ok, readSlots, readAgenda: async () => [turno()] })).agenda, 1);
  assert.equal(agendaNotInstalled({ number: 2812 }), true);
  assert.equal(agendaNotInstalled({ number: 18456 }), false);
});
