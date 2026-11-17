# SALUTIS — Seguimiento del proyecto

Portal de citas · Clínica Salud Divina de la Costa S.A.S. · Área de Sistemas
Última actualización: 2026-11-17

**Estados:** ✅ Hecho y verificado · 🟡 Implementado, falta verificar con base de datos · 🔶 Parcial · ⛔ Bloqueado · ⬜ Pendiente

> Regla de este archivo: una fase no se marca ✅ si no cumple **todos** sus criterios de aceptación.
> "Implementado" no es "terminado": lo que no se ha ejecutado contra una base de datos real se marca 🟡.

## Bloqueos actuales

| # | Bloqueo | Impacto | Quién lo destraba |
|---|---|---|---|
| B1 | 🔶 **Parcialmente destrabado (2026-11-17).** Se instaló `embedded-postgres` (dependencia de desarrollo): las pruebas usan un PostgreSQL temporal y `npm run db:local` levanta uno persistente con datos ficticios. Sigue sin existir el proyecto Supabase exclusivo de SALUTIS (el de `server/.env` ya no existe). | Migraciones y pruebas ya se ejecutan en local. Falta el entorno compartido de desarrollo en Supabase. | Sistemas: crear el proyecto Supabase exclusivo de SALUTIS (no CoreFlow ni SIZO) y entregar la cadena de conexión fuera del repositorio. |
| B2 | **Logotipo oficial no recibido** (no llegó adjunto ni está en el repositorio). | El portal muestra el nombre en texto; la paleta es provisional. | Comunicaciones / Sistemas: entregar el archivo (`web/public/brand/logo.svg` o `.png`). |
| B3 | **Datos institucionales** sin definir (catálogo, sedes, profesionales, horarios, textos legales). | El portal queda vacío hasta que se registren desde el panel. | Ver `docs/PENDIENTES.md`. |

## Resumen por fase

| Fase | Estado | Nota |
|---|---|---|
| 0. Diagnóstico y plan | ✅ | Este documento + `docs/ARQUITECTURA.md` |
| 1. Landing institucional | 🔶 | Implementada y revisada en navegador (escritorio). Falta logo, datos reales y revisión en móvil |
| 2. Formulario de solicitud | 🟡 | API verificada por pruebas de integración; falta el recorrido en navegador |
| 3. Backend y modelo de datos | ✅ | Migraciones 001–004 aplicadas en PostgreSQL temporal; 31 pruebas de integración pasan (falta repetirlo en Supabase) |
| 4. Módulo administrativo | 🟡 | Compila y su API está probada; falta el recorrido manual con datos por rol |
| 5. Agentes y automatizaciones | 🟡 | Asistente de gestión (solo lectura) y cola de notificaciones sin envío |
| 6. Seguridad y privacidad | 🔶 | Controles técnicos implementados; textos legales y política de retención pendientes |
| 7. Pruebas | 🔶 | 21 unitarias y 31 de integración ✅ ejecutadas y en verde. Faltan pruebas de interfaz, accesibilidad y carga |
| 8. Documentación | ✅ | README, arquitectura, decisiones, pendientes, seguimiento |
| 9. Despliegue | ⬜ | Depende de B1 y de la definición de infraestructura |

---

## Fase 0 — Diagnóstico

| Tarea | Estado |
|---|---|
| Inspeccionar repositorio, stack, backend, base de datos y variables de entorno | ✅ |
| Identificar qué existía y funcionaba (prototipo React + Express + PostgreSQL) | ✅ |
| Verificar infraestructura real (hallazgo: proyecto Supabase inexistente) | ✅ |
| Plan de ejecución conservando lo existente | ✅ |

## Fase 1 — Landing institucional

Depende de: B2 (logo), B3 (datos). Archivos: `web/src/patient/Home.jsx`, `PatientLayout.jsx`, `Legal.jsx`.

| Tarea | Estado |
|---|---|
| Encabezado institucional con espacio para el logo oficial (sin redibujarlo) | 🔶 falta el archivo |
| Presentación del servicio y descripción del proceso | ✅ |
| Servicios odontológicos **leídos del catálogo** (no escritos en el código) | 🟡 |
| Sedes y contacto **leídos de la base de datos** | 🟡 |
| Preguntas frecuentes | ✅ |
| Acceso al formulario y acceso para personal autorizado | ✅ |
| Aviso de privacidad y términos y condiciones (borrador marcado como tal) | 🔶 falta aprobación jurídica |
| Diseño adaptable (móvil, tableta, escritorio) | 🔶 implementado; revisado solo en escritorio |

**Criterios de aceptación**
- [x] No presenta una solicitud como cita confirmada (lo explica en la primera pantalla).
- [x] No muestra servicios, sedes, profesionales ni horarios inventados: si no hay datos, lo dice.
- [ ] Muestra el logotipo oficial sin alteraciones.
- [ ] Textos legales aprobados por la Clínica.
- [ ] Revisada en móvil y tableta.

## Fase 2 — Formulario de solicitud (núcleo)

Depende de: Fase 3, B1. Archivos: `web/src/patient/Booking.jsx`, `StatusLookup.jsx`, `ManageAppointment.jsx`.

| Paso | Estado |
|---|---|
| 1. Identificación (documento, nombres, apellidos, teléfono, correo) — sin datos innecesarios | 🟡 |
| 2. Servicio (solo habilitados y con agenda, con descripción) | 🟡 |
| 3. Sede y profesional (profesionales relacionados con el servicio y la sede) | 🟡 |
| 4. Fecha y horario según reglas de disponibilidad | 🟡 |
| 5. Resumen + autorización de datos + autorización de contacto (independiente) | 🟡 |
| 6. Registro: validación, código único, fecha de recepción, estado PENDIENTE, comprobante | 🟡 |
| Consulta posterior del estado (código + documento) y enlace privado | 🟡 |

**Criterios de aceptación**
- [ ] La solicitud enviada queda en la base de datos con estado `PENDIENTE` *(prueba `01-flujo-solicitud`)*.
- [ ] Aparece automáticamente en el calendario administrativo como pendiente *(misma prueba)*.
- [ ] **No** se convierte sola en cita confirmada; solo un usuario con permiso la confirma *(misma prueba + unitaria de estados ✅)*.
- [ ] No se aceptan duplicados ni dos pacientes en el mismo turno, ni con envíos simultáneos.
- [ ] Validación en frontend y en backend; errores claros y sin detalles internos.
- [x] Fecha de nacimiento ("si es necesaria"): se decidió **no** pedir fecha de nacimiento (minimización de datos).

## Fase 3 — Backend y modelo de datos

Archivos: `server/src/db/migrations/003_salutis.sql`, `004_preferencia_y_trazabilidad.sql`, `server/src/modules/**`.

| Tarea | Estado |
|---|---|
| Sedes y horario de atención por sede | ✅ integración 02 |
| Profesional ↔ servicios ↔ sedes (muchos a muchos) | ✅ integración 01, 02 |
| Horario semanal por profesional y sede, sin solapamientos | ✅ integración 02 |
| Bloqueos, festivos, días no laborables, ausencias, aperturas extraordinarias | ✅ integración 02 |
| Cálculo de turnos por intervalo (servicios de distinta duración) | ✅ unitarias + integración 02 |
| Estados: pendiente, en revisión, información solicitada, confirmada, reprogramada, atendida, rechazada, cancelada | ✅ unitarias + integración 01 |
| Horario pendiente = preferencia; validación de disponibilidad al confirmar; confirmaciones simultáneas (004) | ✅ integración 01, 02 |
| Historial, consentimientos y bitácora de solo inserción; solicitudes sin borrado (004) | ✅ integración 05 |
| Cerrar sesión o cambiar contraseña invalida las sesiones abiertas (004) | ✅ integración 05 |
| Paciente único por documento; el portal no altera registros existentes | ✅ integración 04 |
| Registro de consentimientos por tipo y versión del texto | ✅ integración 01 |
| Roles: Administrador, Coordinador, Recepción, Profesional, Consulta | ✅ integración 03 |
| Bitácora de auditoría de toda modificación y de accesos a datos personales | ✅ integración 01, 03 |

**Criterios de aceptación**
- [x] Migraciones 001–004 aplican sin error sobre una base vacía *(PostgreSQL 18 temporal, UTF-8; pendiente repetir en Supabase)*.
- [x] Las 31 pruebas de integración pasan *(2026-11-17)*.
- [x] Las 21 pruebas unitarias pasan.

**Errores encontrados y corregidos al ejecutar las pruebas (2026-11-17)**
1. `admin.routes.js`: la política de contraseñas usaba `/d/` en lugar de `/\d/` (exigía la letra «d» en vez de un número) y rechazaba contraseñas válidas.
2. `auth.routes.js`: cerrar sesión solo borraba la cookie del navegador y no incrementaba `session_version`, en contra de lo que establece la migración 004; un token copiado seguía siendo válido.
3. Entorno: en Windows `embedded-postgres` creaba la base en `WIN1252` y la migración 003 fallaba; ahora se inicializa en UTF-8 (igual que Supabase).
4. Cuatro pruebas seguían describiendo la regla anterior (reserva provisional); se actualizaron a D5 y se ampliaron para cubrir la validación al confirmar.

## Fase 4 — Módulo administrativo

Archivos: `web/src/staff/**`.

| Módulo | Estado | Nota |
|---|---|---|
| Dashboard con cifras reales | 🟡 | Recibidas, pendientes, confirmadas, reprogramadas, canceladas, del día, próximas, por servicio y por profesional |
| Calendario día / semana / mes | 🟡 | Filtros por sede, profesional, servicio y estado; panel lateral con detalle y acciones |
| Gestión de solicitudes y citas | 🟡 | Aprobar/confirmar, rechazar, reprogramar, cancelar, pedir información, atender, observaciones, historial |
| Pacientes | 🟡 | Búsqueda, historial, consentimientos, actualización de contacto |
| Profesionales | 🟡 | Crear, editar, activar, servicios, sedes, horario semanal, agenda |
| Servicios | 🟡 | Crear, editar, activar, duración, intervalo |
| Sedes | 🟡 | Crear, editar, contacto, horario de atención |
| Disponibilidad | 🟡 | Festivos, no laborables, bloqueos, ausencias, aperturas |
| Usuarios y permisos | 🟡 | Roles dinámicos, vínculo usuario–profesional |
| Auditoría | 🟡 | Consulta con filtros |

**Criterios de aceptación**
- [x] Recorrido manual del flujo principal con datos y por rol *(2026-11-17; módulos de configuración —profesionales, servicios, sedes, disponibilidad— recorridos solo por pruebas de integración)*.
- [ ] Cada rol ve solo lo que le corresponde *(prueba `03-permisos`)*.
- [ ] Toda modificación queda en la bitácora con su autor *(pruebas 01, 03, 04)*.

## Fase 5 — Agentes y automatizaciones

| Tarea | Estado |
|---|---|
| Agente de gestión: pendientes sin gestionar, duplicados, conflictos, sin cerrar; con acción sugerida | 🟡 |
| El agente **no** confirma, cancela ni modifica (solo lectura; verificado en pruebas 01 y 02) | 🟡 |
| Cola de notificaciones por evento, sin envío ni simulación mientras no haya canal | 🟡 |
| Integración real con WhatsApp | ⬜ fase posterior, depende de definiciones institucionales |

## Fase 6 — Seguridad, privacidad y cumplimiento

| Control | Estado |
|---|---|
| Contraseñas con bcrypt; política mínima de contraseñas | 🟡 |
| Sesión en cookie `httpOnly`, `SameSite=Strict`, `Secure` en producción | 🟡 |
| Autorización por permisos en cada ruta; alcance por profesional | 🟡 |
| Validación de entradas (Zod) y consultas parametrizadas | ✅ validación verificada sin base de datos |
| Cabeceras de seguridad (CSP, no-referrer, nosniff) y exigencia de JSON en mutaciones | ✅ verificado en ejecución |
| Límite de intentos de inicio de sesión y de solicitudes públicas | 🟡 |
| Errores sin detalles internos | ✅ |
| Sin datos personales en URLs ni en la bitácora de cambios de pacientes | 🟡 |
| Consentimientos separados (tratamiento ≠ contacto) y versionados | 🟡 |
| Tablas no expuestas por la Data API de Supabase (RLS + revoke) | 🟡 |
| Aviso de privacidad, política de tratamiento, canales de derechos | ⬜ jurídico |
| Política de retención y eliminación | ⬜ institucional |
| Verificación de identidad del paciente (OTP) | ⬜ ver PENDIENTES |
| Revisión de seguridad independiente antes de producción | ⬜ |

## Fase 7 — Pruebas

| Conjunto | Cantidad | Estado |
|---|---|---|
| Unitarias — cálculo de turnos y fechas | 13 | ✅ ejecutadas, pasan |
| Unitarias — máquina de estados | 8 | ✅ ejecutadas, pasan |
| Integración — flujo de solicitud | 9 | ✅ ejecutadas, pasan |
| Integración — disponibilidad | 9 | ✅ ejecutadas, pasan |
| Integración — permisos y seguridad | 7 | ✅ ejecutadas, pasan |
| Integración — pacientes y enlace privado | 4 | ✅ ejecutadas, pasan |
| Integración — trazabilidad y sesiones (004) | 2 | ✅ ejecutadas, pasan |
| Interfaz automatizada, accesibilidad formal, carga | — | ⬜ |

## Recorrido en navegador — 2026-11-17

Entorno: PostgreSQL local (`npm run db:local` + `npm run db:reset`, datos ficticios), API y Vite en local, Chrome de escritorio.

| # | Paso | Resultado |
|---|---|---|
| 1 | Registrar una solicitud como paciente (5 pasos) | ✅ SOL-000041, «Pendiente de revisión», enlace privado mostrado una sola vez |
| 2 | Persistencia en la base de datos | ✅ PENDIENTE, canal PORTAL, hora en America/Bogota, historial CREAR |
| 3 | Aparece en el calendario administrativo | ✅ bloque naranja rayado (sin confirmar) en el día y la hora correctos |
| 4 | Inicio de sesión de personal autorizado | ✅ Recepción, Consulta y Administrador |
| 5–6 | Confirmar y verificar el cambio de estado | ✅ «Confirmada», responsable asignado, bloque verde |
| 7 | Consultar el estado desde el portal público | ✅ «Confirmada», nombre enmascarado (iniciales) |
| 8 | Reprogramación y cancelación | ✅ desde el enlace privado: reprogramada (exige reconfirmación) y cancelada con motivo obligatorio |
| 9 | Permisos y auditoría | ✅ Consulta: sin acciones, documento enmascarado, confirmar por API → 403. Bitácora con los 18 eventos del recorrido (incluidos FALLO y DENEGADO) |
| 10 | Conflictos y duplicados | ✅ dos pacientes en el mismo horario quedan pendientes; al confirmar una, la otra se bloquea indicando la cita que ocupa el turno; duplicado del mismo paciente/servicio/día → 409 |

**Hallazgos de interfaz corregidos en `web/src/staff/RequestDetail.jsx`**
1. El aviso decía que el horario quedaba «reservado de forma provisional» (regla anterior a la 004).
2. El backend informaba `slotStatus` (horario ocupado / solicitudes que compiten), pero la interfaz no lo mostraba: ahora se advierte **antes** de intentar confirmar.
3. Tras un conflicto (409), el panel seguía mostrando el estado anterior (p. ej., «Confirmada» de una solicitud que el paciente ya había cancelado): ahora se recarga.
4. «Marcar atendida» se ofrecía en citas futuras (el backend lo rechazaba): ahora solo aparece cuando la cita ya ocurrió.

**Observaciones sin corregir (menores)**
- Las etiquetas de los bloques del calendario semanal se recortan cuando el texto es largo.
- El detalle abierto en el panel lateral no se actualiza solo si otro usuario o el paciente cambian la solicitud (se actualiza al reabrirlo o tras un conflicto).
- Falta revisar la vista móvil en un dispositivo real.

## Próximos pasos (en orden)

1. ~~Destrabar **B1** y ejecutar `npm test`~~ ✅ 2026-11-17 en PostgreSQL local (52/52). Repetir contra el proyecto Supabase de SALUTIS cuando exista.
2. ~~Recorrido manual completo en navegador~~ ✅ 2026-11-17 (ver sección anterior). Pendiente: vista móvil.
3. Recibir el logo (**B2**) y calibrar la paleta.
4. Cargar datos institucionales reales (**B3**) desde el panel.
5. Revisión jurídica de textos y definición de retención.
6. Revisión de seguridad y plan de despliegue.
