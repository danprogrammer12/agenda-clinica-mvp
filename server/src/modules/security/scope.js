/**
 * Condiciones SQL de alcance. El alcance sale del contexto autenticado (`ctx.scope`), nunca de lo que envíe el cliente.
 * Siempre incluyen la institución: lo que pertenece a otra institución no se ve aunque el usuario tenga sedes con el mismo número.
 *
 * `push(valor)` agrega un parámetro a la consulta y devuelve su marcador ($n). Un contexto sin alcance (llamadas internas del
 * sistema) no restringe.
 */

/** Filas con sede y, opcionalmente, agenda (profesional): solicitudes, citas, calendario. */
export function scopeCondition(scope, cols, push) {
  if (!scope) return 'TRUE';
  // Sin asignaciones no hay acceso: se responde antes de agregar parámetros (PostgreSQL rechaza los que no se usan).
  if (!scope.full && !scope.siteIds.length && !(cols.professional && scope.professionalIds.length)) return 'FALSE';
  const base = `${cols.site} IN (SELECT id FROM sites WHERE institution_id = ${push(scope.institutionId)})`;
  if (scope.full) return base;
  const parts = [];
  if (scope.siteIds.length) parts.push(`${cols.site} = ANY(${push(scope.siteIds)}::int[])`);
  if (cols.professional && scope.professionalIds.length) parts.push(`${cols.professional} = ANY(${push(scope.professionalIds)}::int[])`);
  return `${base} AND (${parts.join(' OR ')})`;
}

/**
 * Pacientes: no tienen sede. Se ve un paciente si tiene al menos una solicitud dentro del alcance; con alcance de toda la
 * institución también los que aún no tienen ninguna. (El registro de pacientes es global: ver docs/PROPUESTA-RBAC.md.)
 */
export function patientScopeCondition(scope, patientCol, push) {
  if (!scope) return 'TRUE';
  const inScope = `EXISTS (SELECT 1 FROM appointments sa WHERE sa.patient_id = ${patientCol} AND ${scopeCondition(scope, { site: 'sa.site_id', professional: 'sa.professional_id' }, push)})`;
  return scope.full ? `(${inScope} OR NOT EXISTS (SELECT 1 FROM appointments na WHERE na.patient_id = ${patientCol}))` : inScope;
}

/**
 * Alcance como parámetros posicionales fijos (para consultas con varios parámetros ya numerados).
 * Devuelve [sql, params]: el SQL usa $first..$first+3. Sin alcance (tareas internas) no restringe.
 */
export function scopeFragment(scope, { site, professional }, first) {
  const p = (n) => `$${first + n}`;
  const sql = `(${p(0)}::int IS NULL OR (${site} IN (SELECT id FROM sites WHERE institution_id = ${p(0)}::int)
    AND (${p(1)}::boolean OR ${site} = ANY(${p(2)}::int[]) OR ${professional} = ANY(${p(3)}::int[]))))`;
  return [sql, scope ? [scope.institutionId, scope.full, scope.siteIds, scope.professionalIds] : [null, true, [], []]];
}

/**
 * Conversaciones de WhatsApp: no tienen sede (el contacto llega a un número). Con alcance de toda la institución se ven todas;
 * con alcance limitado, solo las asignadas al propio usuario o las de un paciente con solicitudes dentro de su alcance.
 * Una conversación sin paciente ni asignación no se puede ubicar en una sede: la ve solo quien tiene alcance completo.
 */
export function conversationScopeCondition(scope, userId, alias, push) {
  if (!scope || scope.full) return 'TRUE';
  const mine = `${alias}.assigned_to = ${push(userId)}`;
  const viaPatient = `(${alias}.patient_id IS NOT NULL AND EXISTS (SELECT 1 FROM appointments ca WHERE ca.patient_id = ${alias}.patient_id AND ${scopeCondition(scope, { site: 'ca.site_id', professional: 'ca.professional_id' }, push)}))`;
  return `(${mine} OR ${viaPatient})`;
}

/**
 * Comunicaciones: heredan el alcance de la solicitud a la que pertenecen. Las que no tienen solicitud (respuestas de
 * conversación) las ve solo quien tiene alcance completo de la institución.
 */
export function communicationScopeCondition(scope, alias, push) {
  if (!scope) return 'TRUE';
  const viaAppointment = `EXISTS (SELECT 1 FROM appointments xa WHERE xa.id = ${alias}.appointment_id AND ${scopeCondition(scope, { site: 'xa.site_id', professional: 'xa.professional_id' }, push)})`;
  return scope.full ? `(${alias}.appointment_id IS NULL OR ${viaAppointment})` : viaAppointment;
}

/** Sedes (catálogo): institución y, con alcance limitado, solo sus sedes. */
export function siteScopeCondition(scope, siteCol, push) {
  if (!scope) return 'TRUE';
  if (!scope.full && !scope.siteIds.length) return 'FALSE';
  const base = `${siteCol} IN (SELECT id FROM sites WHERE institution_id = ${push(scope.institutionId)})`;
  if (scope.full) return base;
  return `${base} AND ${siteCol} = ANY(${push(scope.siteIds)}::int[])`;
}

/**
 * Citas dentro del alcance como subconsulta lista para usar en `FROM`. Los identificadores se escriben como enteros ya
 * validados (vienen de la base, nunca del cliente), para consultas fijas que no admiten más parámetros.
 */
export function scopedAppointmentsSql(scope) {
  if (!scope) return 'appointments';
  const ints = (list) => `ARRAY[${list.map((n) => Number(n)).filter(Number.isInteger).join(',')}]::int[]`;
  const base = `site_id IN (SELECT id FROM sites WHERE institution_id = ${Number(scope.institutionId)})`;
  if (scope.full) return `(SELECT * FROM appointments WHERE ${base})`;
  return `(SELECT * FROM appointments WHERE ${base} AND (site_id = ANY(${ints(scope.siteIds)}) OR professional_id = ANY(${ints(scope.professionalIds)})))`;
}
