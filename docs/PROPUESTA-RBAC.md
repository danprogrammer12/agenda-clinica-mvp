# Propuesta de arquitectura: usuarios, perfiles, permisos y alcance (RBAC)

Estado: **propuesta para aprobación**. No hay código ni migraciones aplicados. Basada en la inspección del código del 2026-11-19.

## 1. Cómo funciona hoy (hallazgos)

| Tema | Estado actual |
|---|---|
| Usuarios | `users` con **un solo rol** (`role_id NOT NULL`), `professional_id` opcional (vínculo con un profesional), `active`, `session_version`, MFA. |
| Roles | 5 globales con clave estable en `roles.code`: `ADMINISTRADOR`, `COORDINADOR`, `ADMISIONISTA`, `PROFESIONAL`, `CONSULTA`. No hay perfiles propios ni descripción ni estado. |
| Permisos | 17 códigos en `permissions` (`appointments:read/manage/attend`, `calendar:read`, `patients:read/manage`, `consents:manage`, `catalog:manage`, `availability:manage`, `reports:read`, `audit:read`, `users:manage`, `communications:read/send/manage`, `conversations:read/reply`). |
| Matriz | `ADMINISTRADOR` recibe **todos** los permisos (incluidos datos de pacientes). |
| Autorización | `loadUser` relee usuario, rol y permisos en **cada petición** (efecto inmediato; no hay caché que invalidar). `requirePermission(...)` solo comprueba el código. 28 rutas protegidas; `appointments:manage` autoriza 11 operaciones distintas. |
| Alcance | Solo el rol `PROFESIONAL` está limitado a su agenda (`professional_id`). No existe alcance por sede ni por institución. |
| Institución | **No existe el concepto.** Sedes (`sites`) es la única unidad organizativa. Pacientes, conversaciones y auditoría no tienen sede. |
| Interfaz | `AdminUsers.jsx` (listar, crear, cambiar rol, activar) y un menú que oculta opciones según `can()`. |
| Pruebas | 25 archivos de integración usan `login('admin')` y el E2E usa `admin01` para casi todo; la matriz actual les da acceso total. |

## 2. Brechas frente a la matriz aprobada
1. El Administrador no debe tener acceso a datos de pacientes por ser administrador; hoy lo tiene todo.
2. `appointments:manage` no distingue crear, actualizar, confirmar, reprogramar, cancelar ni inasistencia.
3. Faltan permisos: `roles:*`, `schedules:*`, `professionals:*`, `settings:*`, `catalog:read`, `audit:security_read`, `communications:manual_notice`, `conversations:assign/close`, `appointments:create/update/confirm/reschedule/cancel/mark_absent`, `patients:create/update`, `users:read`.
4. No hay perfiles personalizados, múltiples asignaciones ni alcance por sede/agenda/recurso/institución.
5. El nombre visible del rol de consulta («Consulta») no coincide con «Auditor / Consulta» (la clave estable puede conservarse).

## 3. Modelo de datos propuesto (todo aditivo, reversible)

**Migración 015 — instituciones y catálogo de permisos**
- `institutions(id, key UNIQUE, name, active)`; se siembra **una** institución para los datos actuales.
- `sites.institution_id` y `users.institution_id` (NOT NULL con la institución sembrada). El resto de datos operativos hereda la institución por la sede de la cita.
- `permissions` + columnas `module`, `privileged BOOLEAN`, `legacy BOOLEAN`, `sort_order`; se insertan los permisos nuevos y los antiguos se marcan `legacy`.
- `permission_implications(legacy_code → implied_code)`: un permiso antiguo concede el conjunto equivalente nuevo (compatibilidad). Ej.: `appointments:manage` ⇒ `appointments:create/update/confirm/reschedule/cancel`, `communications:manual_notice`.

**Migración 016 — perfiles y asignaciones**
- `roles` + `institution_id NULL` (NULL = perfil del sistema), `description`, `is_system`, `is_protected`, `active`. Las claves actuales (`ADMINISTRADOR`, …) siguen siendo las claves estables de los perfiles del sistema; el perfil de consulta pasa a llamarse «Auditor / Consulta» sin cambiar su clave.
- `user_roles(user_id, role_id, PK)` (un usuario puede tener varios perfiles); se copia desde `users.role_id`. `users.role_id` se conserva y se mantiene sincronizado con el perfil principal hasta la fase final (compatibilidad y MFA por clave).
- `user_scopes(user_id, institution_id, scope_type ∈ {INSTITUCION, SEDE, AGENDA}, site_id NULL, professional_id NULL)`: un usuario puede tener varias sedes y agendas. Sin filas = sin acceso operativo. «Recurso asignado» se modela como agenda (profesional) o como asignación explícita (por ejemplo `conversations.assigned_to`, que ya existe).

**Reversión.** Cada migración trae su script de bajada (`DROP` de lo agregado; `users.role_id` no se toca, así que volver atrás no pierde accesos). No se ejecuta nada en Supabase real: se prueba en la base temporal y en la local; en Supabase se aplicaría solo con tu autorización, con respaldo previo.

## 4. Servicio de autorización (servidor)
`authorize(req, { permission, resource? })` en un único módulo y un middleware que lo invoca:
1. Autenticación y sesión vigente.
2. Usuario activo (releído en cada petición).
3. Permiso: la unión de los perfiles asignados, más las implicaciones de permisos antiguos.
4. Alcance: la institución, las sedes y las agendas salen **solo del contexto autenticado** (`user_scopes`), nunca de lo que envíe el frontend. Un filtro de alcance se agrega a cada consulta (`site_id IN (...)`, `professional_id IN (...)`).
5. Condiciones de la operación (estado de la cita, no autoeditarse, última cuenta administradora…).
Respuesta: 403 si falta permiso; 404 si el recurso queda fuera del alcance (no se revela su existencia).

## 5. Catálogo de permisos y compatibilidad
Se implementan los 32 permisos de la especificación. Reutilizados por significado (sin duplicar): `users:manage`, `appointments:read`, `patients:read`, `communications:read/manage`, `conversations:read/reply`, `audit:read`, `catalog:manage`. Los antiguos (`appointments:manage`, `appointments:attend`, `availability:manage`, `patients:manage`, `calendar:read`, `reports:read`, `communications:send`, `consents:manage`) quedan `legacy` con sus implicaciones; las rutas pasan a exigir el permiso fino y siguen aceptando el antiguo mientras exista la implicación. **Privilegiados (protegidos):** `users:*`, `roles:*`, `settings:manage`, `audit:security_read`, `catalog:manage`.

## 6. Reglas de seguridad
- Nadie modifica sus propios perfiles, permisos ni alcance; nadie eleva privilegios.
- Un administrador solo puede delegar permisos que no sean privilegiados protegidos y que pertenezcan al catálogo; los perfiles personalizados nunca incluyen permisos protegidos.
- No se desactiva ni se le quita el perfil a la última cuenta administradora activa; no se elimina el último perfil administrativo protegido; un perfil con usuarios asignados no se elimina (solo se desactiva tras reasignar).
- Perfiles del sistema: nombre y descripción editables solo por el sistema; su lista de permisos no se edita desde la interfaz.
- Cada cambio de usuarios, perfiles, permisos y asignaciones queda en la auditoría (con antes y después).
- Un usuario desactivado o con la sesión revocada deja de operar en la siguiente petición (ya es así: no hay caché).

## 7. Matriz de perfiles iniciales (claves estables)
`ADMINISTRADOR` (Administrador institucional): `users:*`, `roles:*`, `settings:*`, `catalog:*`, `professionals:*`, `audit:read`, `audit:security_read`. **Sin** solicitudes, pacientes ni datos de contacto.
`COORDINADOR`: solicitudes completas (leer, crear, actualizar, confirmar, reprogramar, cancelar, inasistencia), pacientes (leer, crear, actualizar), agendas, profesionales, catálogo, comunicaciones (leer, manual_notice), conversaciones (leer, responder, asignar, cerrar), `audit:read`. Sin `users:*`, `roles:*`, `settings:*`.
`ADMISIONISTA` (Admisiones / Recepción): `appointments:read/create/update/confirm/reschedule/cancel/mark_absent`, `patients:read/create/update`, `schedules:read`, `catalog:read`, `conversations:read/reply` (asignadas), `communications:manual_notice`.
`CONSULTA` (Auditor / Consulta): lecturas (`appointments:read`, `schedules:read`, `catalog:read`, `audit:read`), sin escritura ni conversaciones.
`PROFESIONAL` (heredado, sin ser perfil inicial): se conserva con su alcance por agenda y sus permisos actuales traducidos.

## 8. Interfaz
Cuatro secciones dentro de «Administración»: **Usuarios** (listado, búsqueda, crear, editar, activar/desactivar, perfiles, institución, sedes y agendas), **Perfiles** (protegidos y personalizados, permisos agrupados por módulo, usuarios que lo usan, desactivar), **Permisos** (catálogo por módulo, descripciones, marca de privilegiados, solo lectura) y **Asignaciones** (institución, sedes, agendas, recursos). Ocultar acciones es solo comodidad: el servidor decide.

## 9. Impacto en las pruebas existentes
Al quitarle al Administrador el acceso a pacientes y solicitudes, las pruebas y el E2E que usan `admin` para leer o gestionar solicitudes deben pasar a un perfil con esos permisos (por ejemplo, el coordinador) o a un administrador con un segundo perfil asignado. Es un cambio de contrato, no un arreglo para que pasen; se hará en un commit propio y explicado. El usuario administrador del sitio público también perdería la vista de solicitudes hasta que se le asigne un perfil adicional.

## 10. Fases (cada una se puede verificar sola)
1. Migraciones 015–016, catálogo, implicaciones y servicio de autorización (comportamiento actual intacto).
2. Rutas: de permisos gruesos a finos, con compatibilidad.
3. Alcance por institución, sede y agenda en todas las consultas.
4. Endpoints de usuarios, perfiles, permisos y asignaciones, con las protecciones y la auditoría.
5. Interfaz.
6. Pruebas de las 16 áreas, ajuste de pruebas existentes y documentación.

## 11. Decisiones que necesito aprobadas antes de empezar
Ver el mensaje de la propuesta: modelo de institución, acceso del Administrador a datos de pacientes y perfiles múltiples, forma de compatibilidad de permisos, y alcance de pacientes, conversaciones, comunicaciones y auditoría (que hoy no tienen sede).
