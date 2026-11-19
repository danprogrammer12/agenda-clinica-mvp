import { query } from '../../db/pool.js';
import { buildScope, hasAny, hasAnyScope, inScope } from './scope-model.js';

/**
 * Servicio central de autorización (RBAC con alcance).
 *
 *   Usuario ──(perfil principal users.role_id + perfiles adicionales user_roles)──► Perfiles ──► Permisos (+ implicaciones)
 *   Usuario ──(user_scopes)──► Alcance: INSTITUCION (toda la institución), SEDE y AGENDA (profesional)
 *
 * Permiso y alcance son comprobaciones INDEPENDIENTES: tener `appointments:read` no da acceso a solicitudes fuera del alcance.
 * Todo se calcula en el servidor, desde el usuario autenticado, en CADA petición (no hay caché que invalidar: un cambio de perfil,
 * permiso, alcance o estado vale desde la siguiente petición). Nada de esto se toma de lo que envíe el frontend.
 */

/**
 * Perfiles, permisos efectivos y alcance de un usuario. Los permisos efectivos incluyen las implicaciones (un permiso antiguo concede
 * el conjunto fino equivalente; uno de gestión concede su lectura). Un perfil desactivado deja de aportar permisos.
 */
export async function loadAuthorization({ id, role_id: primaryRoleId, institution_id: institutionId }) {
  const [profiles, permissions, scopes] = await Promise.all([
    query(
      `SELECT r.id, r.code, r.name, r.is_system AS "isSystem", r.is_protected AS "isProtected"
         FROM roles r
        WHERE r.active AND (r.id = $2 OR r.id IN (SELECT role_id FROM user_roles WHERE user_id = $1))
        ORDER BY (r.id = $2) DESC, r.id`,
      [id, primaryRoleId],
    ),
    query(
      `WITH RECURSIVE eff(code) AS (
         SELECT p.code
           FROM role_permissions rp
           JOIN permissions p ON p.id = rp.permission_id
           JOIN roles r ON r.id = rp.role_id AND r.active
          WHERE rp.role_id = $2 OR rp.role_id IN (SELECT role_id FROM user_roles WHERE user_id = $1)
         UNION
         SELECT i.implied_code FROM permission_implications i JOIN eff ON eff.code = i.permission_code
       ) SELECT code FROM eff ORDER BY code`,
      [id, primaryRoleId],
    ),
    query('SELECT scope_type AS type, site_id AS "siteId", professional_id AS "professionalId" FROM user_scopes WHERE user_id = $1', [id]),
  ]);
  return {
    profiles: profiles.rows,
    permissions: permissions.rows.map((r) => r.code),
    scope: buildScope(scopes.rows, institutionId),
  };
}

export { buildScope, hasAny, hasAnyScope, inScope };
