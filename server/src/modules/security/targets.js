import { query } from '../../db/pool.js';
import { badRequest, notFound } from '../../lib/errors.js';

/**
 * Los identificadores de servicio, sede y profesional que envía el cliente NO definen a qué institución pertenece la cita:
 * se comprueba que sean de la institución del usuario y de su alcance. Con alcance limitado se exige indicar sede o
 * profesional (si no, el motor podría asignar un turno fuera de su alcance). Lo que queda fuera responde 404.
 * Sin contexto de usuario (tareas internas) no se restringe.
 */
export async function assertBookingTargetInScope(req, { specialtyId, siteId, professionalId }) {
  const scope = req?.accessContext?.scope;
  if (!scope) return;
  if (specialtyId != null) {
    const { rows } = await query('SELECT 1 FROM specialties WHERE id = $1 AND institution_id = $2', [specialtyId, scope.institutionId]);
    if (!rows[0]) throw notFound('Servicio no encontrado');
  }
  if (!scope.full && siteId == null && professionalId == null) {
    throw badRequest('Indique la sede o el profesional: su perfil gestiona solo parte de la institución');
  }
  if (siteId != null) {
    const { rows } = await query('SELECT 1 FROM sites WHERE id = $1 AND institution_id = $2', [siteId, scope.institutionId]);
    if (!rows[0] || (!scope.full && !scope.siteIds.includes(Number(siteId)) && professionalId == null)) throw notFound('Sede no encontrada');
  }
  if (professionalId != null) {
    const { rows } = await query(
      `SELECT EXISTS (SELECT 1 FROM professional_sites ps WHERE ps.professional_id = p.id AND ps.site_id = ANY($3::int[])) AS "inSite"
         FROM professionals p WHERE p.id = $1 AND p.institution_id = $2`,
      [professionalId, scope.institutionId, scope.siteIds],
    );
    if (!rows[0] || (!scope.full && !rows[0].inSite && !scope.professionalIds.includes(Number(professionalId)))) throw notFound('Profesional no encontrado');
  }
}
