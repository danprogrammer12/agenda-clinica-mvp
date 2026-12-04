import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.JWT_SECRET ||= 'secreto-exclusivo-de-pruebas-0123456789abcdef';
process.env.DATABASE_URL ||= 'postgresql://sin-uso@127.0.0.1:1/sin-uso';

const { rankProfessionals, weekBounds } = await import('../../src/modules/assignment/assignment.js');

test('menos carga primero', () => {
  const r = rankProfessionals([{ professionalId: 1, load: 3, lastAssignedAt: 1 }, { professionalId: 2, load: 1, lastAssignedAt: 99 }]);
  assert.equal(r[0].professionalId, 2);
});
test('empate: quien lleva más tiempo sin asignación (sin historial va primero)', () => {
  const r = rankProfessionals([{ professionalId: 1, load: 2, lastAssignedAt: 500 }, { professionalId: 2, load: 2, lastAssignedAt: 100 }, { professionalId: 3, load: 2, lastAssignedAt: null }]);
  assert.deepEqual(r.map((x) => x.professionalId), [3, 2, 1]);
});
test('empate total: menor id', () => {
  const r = rankProfessionals([{ professionalId: 9, load: 0, lastAssignedAt: null }, { professionalId: 4, load: 0, lastAssignedAt: null }]);
  assert.equal(r[0].professionalId, 4);
});
test('la semana va de lunes a lunes', () => {
  const { from, to } = weekBounds('2026-12-03'); // jueves
  assert.equal(to - from, 7 * 24 * 3600 * 1000);
  assert.equal(from.toISOString(), '2026-11-30T05:00:00.000Z');
});
