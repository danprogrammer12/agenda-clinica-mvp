// Pruebas unitarias de la máquina de estados (no requieren base de datos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTION_PERMISSION, ACTIVE_STATUSES, allowedActions, FINAL_STATUSES, PATIENT_TRANSITIONS, RELEASED_SQL,
  RELEASED_STATUSES, Status, TRANSITIONS,
} from '../../src/modules/appointments/status.js';

test('una solicitud pendiente NO está confirmada y solo el personal puede confirmarla', () => {
  assert.notEqual(Status.PENDIENTE, Status.CONFIRMADA);
  assert.ok(TRANSITIONS.CONFIRMAR.from.includes(Status.PENDIENTE));
  assert.equal(ACTION_PERMISSION.CONFIRMAR, 'appointments:confirm');
  // Ninguna regla del paciente lleva a un estado confirmado.
  for (const s of Object.values(Status)) {
    assert.ok(![Status.CONFIRMADA, Status.REGISTRADA_EN_SALUDSYSTEM12].includes(PATIENT_TRANSITIONS.REPROGRAMAR.to(s)));
  }
});

test('acciones disponibles por estado', () => {
  assert.deepEqual(allowedActions(Status.PENDIENTE).sort(), ['CANCELAR', 'CONFIRMAR', 'RECHAZAR', 'REPROGRAMAR', 'SOLICITAR_INFO', 'TOMAR']);
  assert.deepEqual(allowedActions(Status.CONFIRMADA).sort(), ['ATENDER', 'CANCELAR', 'MARCAR_NO_ASISTIO', 'REGISTRAR_SALUDSYSTEM12', 'REPROGRAMAR']);
  assert.deepEqual(allowedActions(Status.REPROGRAMADA).sort(), ['CANCELAR', 'CONFIRMAR', 'REPROGRAMAR']);
  assert.deepEqual(allowedActions(Status.INFO_SOLICITADA).sort(), ['CANCELAR', 'CONFIRMAR', 'RECHAZAR', 'REPROGRAMAR', 'TOMAR']);
});

test('los estados finales no admiten ninguna acción', () => {
  for (const s of FINAL_STATUSES) assert.deepEqual(allowedActions(s), []);
  assert.deepEqual([...FINAL_STATUSES].sort(), ['ATENDIDA', 'CANCELADA', 'NO_ASISTIO', 'RECHAZADA']);
});

test('una cita confirmada no se puede rechazar: se cancela', () => {
  assert.ok(!TRANSITIONS.RECHAZAR.from.includes(Status.CONFIRMADA));
  assert.ok(TRANSITIONS.CANCELAR.from.includes(Status.CONFIRMADA));
});

test('solo se atiende una cita confirmada', () => {
  assert.deepEqual(TRANSITIONS.ATENDER.from, [Status.CONFIRMADA, Status.REGISTRADA_EN_SALUDSYSTEM12]);
  assert.equal(ACTION_PERMISSION.ATENDER, 'appointments:attend');
  assert.deepEqual(TRANSITIONS.MARCAR_NO_ASISTIO.from, [Status.CONFIRMADA, Status.REGISTRADA_EN_SALUDSYSTEM12]);
  assert.equal(ACTION_PERMISSION.MARCAR_NO_ASISTIO, 'appointments:mark_absent');
});

test('toda transición parte de estados activos, llega a un estado válido y tiene permiso', () => {
  for (const [action, t] of Object.entries(TRANSITIONS)) {
    assert.ok(Object.values(Status).includes(t.to), action);
    assert.ok(t.from.every((s) => ACTIVE_STATUSES.includes(s)), action);
    assert.ok(ACTION_PERMISSION[action], `falta permiso para ${action}`);
  }
});

test('rechazadas y canceladas liberan el turno (coherente con el índice de la base de datos)', () => {
  assert.deepEqual(RELEASED_STATUSES, [Status.CANCELADA, Status.RECHAZADA]);
  assert.equal(RELEASED_SQL, "('CANCELADA','RECHAZADA')");
});

test('reprogramación hecha por el paciente', () => {
  const to = PATIENT_TRANSITIONS.REPROGRAMAR.to;
  assert.equal(to(Status.PENDIENTE), Status.PENDIENTE);
  assert.equal(to(Status.CONFIRMADA), Status.REPROGRAMADA);
  assert.equal(to(Status.REGISTRADA_EN_SALUDSYSTEM12), Status.REPROGRAMADA);
});
