// RBAC: alcance (institución, sede, agenda) y condiciones SQL. Funciones puras, sin base de datos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildScope, hasAny, hasAnyScope, inScope } from '../../src/modules/security/scope-model.js';
import {
  communicationScopeCondition, conversationScopeCondition, patientScopeCondition, scopeCondition, scopeFragment, scopedAppointmentsSql, siteScopeCondition,
} from '../../src/modules/security/scope.js';

const INST = 7;
const full = buildScope([{ type: 'INSTITUCION' }], INST);
const sedes = buildScope([{ type: 'SEDE', siteId: 1 }, { type: 'SEDE', siteId: 2 }, { type: 'SEDE', siteId: 1 }], INST);
const agenda = buildScope([{ type: 'AGENDA', professionalId: 9 }], INST);
const mixto = buildScope([{ type: 'SEDE', siteId: 1 }, { type: 'AGENDA', professionalId: 9 }], INST);
const vacio = buildScope([], INST);

/** Cuenta los marcadores $n que usa el SQL y los parámetros que se agregaron: deben coincidir (PostgreSQL rechaza los sobrantes). */
function check(fn) {
  const params = [];
  const sql = fn((v) => { params.push(v); return `$${params.length}`; });
  for (let i = 1; i <= params.length; i++) assert.ok(sql.includes(`$${i}`), `parámetro $${i} sin usar en: ${sql}`);
  return { sql, params };
}

test('alcance: se construye sin repetidos y sin asignaciones no hay acceso', () => {
  assert.equal(full.full, true);
  assert.deepEqual(sedes.siteIds, [1, 2]);
  assert.deepEqual(agenda.professionalIds, [9]);
  assert.equal(hasAnyScope(vacio), false);
  assert.equal(hasAnyScope(mixto), true);
  assert.equal(hasAnyScope(null), false);
});

test('alcance: inScope respeta la institución primero, luego sede o agenda', () => {
  const row = (over) => ({ institutionId: INST, siteId: 1, professionalId: 5, ...over });
  assert.equal(inScope(full, row()), true);
  assert.equal(inScope(full, row({ institutionId: 8 })), false, 'alcance completo no cruza instituciones');
  assert.equal(inScope(sedes, row({ siteId: 2 })), true);
  assert.equal(inScope(sedes, row({ siteId: 3 })), false);
  assert.equal(inScope(agenda, row({ professionalId: 9, siteId: 3 })), true);
  assert.equal(inScope(agenda, row({ professionalId: 5 })), false);
  assert.equal(inScope(mixto, row({ siteId: 3, professionalId: 9 })), true);
  assert.equal(inScope(mixto, row({ siteId: 3, professionalId: 5 })), false);
  assert.equal(inScope(vacio, row()), false);
  assert.equal(inScope(null, row({ institutionId: 99 })), true, 'sin contexto de usuario (tarea interna) no se restringe');
});

test('permisos: hasAny acepta cualquiera de la lista y tolera la ausencia', () => {
  assert.equal(hasAny(['a:b', 'c:d'], ['x:y', 'c:d']), true);
  assert.equal(hasAny(['a:b'], ['x:y']), false);
  assert.equal(hasAny(undefined, ['x:y']), false);
});

test('SQL de alcance: cada caso usa todos sus parámetros y los del cliente nunca entran al SQL', () => {
  const cols = { site: 'a.site_id', professional: 'a.professional_id' };
  for (const scope of [full, sedes, agenda, mixto, vacio]) {
    check((push) => scopeCondition(scope, cols, push));
    check((push) => scopeCondition(scope, { site: 'a.site_id' }, push));
    check((push) => patientScopeCondition(scope, 'p.id', push));
    check((push) => communicationScopeCondition(scope, 'c', push));
    check((push) => conversationScopeCondition(scope, 5, 'c', push));
    check((push) => siteScopeCondition(scope, 's.id', push));
  }
  assert.equal(scopeCondition(null, cols, () => assert.fail('no agrega parámetros')), 'TRUE');
  assert.equal(scopeCondition(vacio, cols, () => assert.fail('sin parámetros')), 'FALSE');
  const { sql, params } = check((push) => scopeCondition(sedes, cols, push));
  assert.match(sql, /institution_id = \$1/);
  assert.deepEqual(params, [INST, [1, 2]]);
  assert.doesNotMatch(sql, /\b7\b/, 'la institución viaja como parámetro');
});

test('SQL de alcance: el alcance completo exige la institución; el de agenda no abre sedes', () => {
  assert.match(scopeCondition(full, { site: 'a.site_id' }, () => '$1'), /institution_id = \$1/);
  assert.equal(scopeCondition(agenda, { site: 'a.site_id' }, () => assert.fail('x')), 'FALSE', 'sin columna de agenda una agenda no da acceso');
  const [sql, params] = scopeFragment(mixto, { site: 'a.site_id', professional: 'a.professional_id' }, 3);
  assert.match(sql, /\$3.*\$4.*\$5.*\$6/s);
  assert.deepEqual(params, [INST, false, [1], [9]]);
  assert.deepEqual(scopeFragment(null, { site: 'x', professional: 'y' }, 1)[1], [null, true, [], []]);
});

test('citas del asistente: el SQL en línea solo lleva enteros y acota por institución', () => {
  assert.equal(scopedAppointmentsSql(null), 'appointments');
  assert.match(scopedAppointmentsSql(full), /institution_id = 7/);
  const sql = scopedAppointmentsSql(buildScope([{ type: 'SEDE', siteId: 1 }, { type: 'AGENDA', professionalId: 9 }], INST));
  assert.match(sql, /site_id = ANY\(ARRAY\[1\]::int\[\]\)/);
  assert.match(sql, /professional_id = ANY\(ARRAY\[9\]::int\[\]\)/);
  // Un valor manipulado nunca llega como texto: se descarta si no es entero.
  const hostile = scopedAppointmentsSql({ institutionId: 7, full: false, siteIds: ["1); DROP TABLE users; --", 2], professionalIds: [] });
  assert.doesNotMatch(hostile, /DROP/);
  assert.match(hostile, /ARRAY\[2\]/);
});

test('conversaciones: con alcance limitado solo las propias o de pacientes dentro del alcance; con alcance completo todas', () => {
  assert.equal(conversationScopeCondition(full, 5, 'c', () => assert.fail('x')), 'TRUE');
  const { sql, params } = check((push) => conversationScopeCondition(sedes, 5, 'c', push));
  assert.match(sql, /assigned_to = \$1/);
  assert.match(sql, /patient_id IS NOT NULL/);
  assert.equal(params[0], 5);
});
