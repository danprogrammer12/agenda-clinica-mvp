// Modelo de alcance (funciones puras, sin base de datos): se construye desde las asignaciones del usuario autenticado.

/** Alcance de un usuario a partir de sus asignaciones. Sin asignaciones no hay acceso operativo. */
export function buildScope(rows, institutionId) {
  return {
    institutionId,
    full: rows.some((r) => r.type === 'INSTITUCION'),
    siteIds: [...new Set(rows.filter((r) => r.type === 'SEDE').map((r) => r.siteId))],
    professionalIds: [...new Set(rows.filter((r) => r.type === 'AGENDA').map((r) => r.professionalId))],
  };
}

export const hasAnyScope = (scope) => Boolean(scope && (scope.full || scope.siteIds.length || scope.professionalIds.length));

/**
 * ¿Una fila (con su institución, sede y agenda) está dentro del alcance? La institución se comprueba primero: el alcance
 * completo es «toda MI institución», nunca otra. Un contexto sin alcance (`scope` nulo) corresponde a tareas internas del
 * sistema, no a un usuario.
 */
export function inScope(scope, { institutionId, siteId, professionalId }) {
  if (!scope) return true;
  if (institutionId !== scope.institutionId) return false;
  if (scope.full) return true;
  return (siteId != null && scope.siteIds.includes(siteId)) || (professionalId != null && scope.professionalIds.includes(professionalId));
}

/** ¿Tiene alguno de los permisos pedidos? */
export const hasAny = (permissions, wanted) => wanted.some((p) => permissions?.includes(p));
