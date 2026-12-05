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
| B2 | ✅ **Resuelto (2026-11-17).** El usuario confirmó que `web/public/brand/logo.png` es el logotipo oficial y el portal ya lo muestra. | Queda calibrar la paleta contra el logo y conseguir una versión para fondo oscuro si hace falta. | — |
| B3 | **Datos institucionales** sin definir (catálogo, sedes, profesionales, horarios, textos legales). | El portal queda vacío hasta que se registren desde el panel. | Ver `docs/PENDIENTES.md`. |

## Resumen por fase

| Fase | Estado | Nota |
|---|---|---|
| 0. Diagnóstico y plan | ✅ | Este documento + `docs/ARQUITECTURA.md` |
| 1. Landing institucional | 🔶 | Implementada y revisada en navegador (escritorio) con el logo oficial. Faltan datos reales y revisión en móvil |
| 2. Formulario de solicitud | 🟡 | API verificada por pruebas de integración; falta el recorrido en navegador |
| 3. Backend y modelo de datos | ✅ | Migraciones 001–011 aplicadas en PostgreSQL temporal y en la base local de demostración (antes en 005); 133 pruebas de integración pasan (falta repetirlo en Supabase) |
| 4. Módulo administrativo | 🟡 | Compila y su API está probada; falta el recorrido manual con datos por rol |
| 5. Agentes y automatizaciones | 🟡 | Asistente de gestión (solo lectura), cola de notificaciones, bandeja de WhatsApp con atención humana y agente con OpenAI (apagado): implementados y probados con servidores simulados; sin proveedor real |
| 6. Seguridad y privacidad | 🔶 | Controles técnicos implementados; textos legales y política de retención pendientes |
| 7. Pruebas | 🔶 | 37 unitarias, 133 de integración y 16 e2e con Playwright en verde (2026-11-18). La concurrencia del motor ya está probada (01 y 09). Faltan accesibilidad formal (axe sería una dependencia nueva), carga en staging, dispositivos reales, pruebas con proveedores reales, revisión jurídica y auditoría completa de seguridad |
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

Depende de: B3 (datos). Archivos: `web/src/patient/Home.jsx`, `PatientLayout.jsx`, `Legal.jsx`.

| Tarea | Estado |
|---|---|
| Encabezado institucional con el logo oficial (sin redibujarlo) | ✅ `web/public/brand/logo.png`, confirmado 2026-11-17 |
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
- [x] Muestra el logotipo oficial sin alteraciones.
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
- [x] Las pruebas de integración pasan: 31 *(2026-11-17)* y 41 tras la migración 005.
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
| Verificación del teléfono del paciente (OTP) | 🔶 implementada y probada con un canal de pruebas en memoria; falta el proveedor real (WhatsApp/SMS). Verificar el teléfono **no** prueba la identidad |
| Revisión de seguridad enfocada (punto 5 del plan) | ✅ 2026-11-17, ver sección «Revisión de seguridad» |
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
| Integración — verificación OTP y suplantación (005) | 10 | ✅ ejecutadas, pasan |
| Integración — fase 0: CAPTCHA, límites, no asistió, autorización verbal, doble factor, bloqueo (006) | 8 | ✅ ejecutadas, pasan |
| Unitarias — TOTP (RFC 6238), cifrado de secretos, registros, TRUST_PROXY | 5 | ✅ ejecutadas, pasan |
| Interfaz (Playwright, Edge local / Chrome en CI) — portal, panel, doble factor, móvil | 7 | ✅ ejecutadas, pasan |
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

## Revisión de seguridad — 2026-11-17

Revisión enfocada del backend (no es una auditoría completa ni un pentest): autenticación, autorización, aislamiento en la base de datos, exposición de datos y validación. Se leyó el código de todas las rutas y se reprodujo en local, con datos ficticios, lo que necesitaba comprobación.

**Sin hallazgos (controles verificados en el código)**
- **Autenticación:** bcrypt (costo 12) con tiempo igualado si el usuario no existe; JWT HS256 con algoritmo fijo; cookie `httpOnly` + `SameSite=Strict`; `session_version` invalida sesiones al cerrar sesión o cambiar la contraseña; el usuario y sus permisos se recargan en cada petición, así que desactivar a alguien o cambiarle el rol tiene efecto inmediato.
- **Autorización:** todas las rutas del panel exigen sesión y permiso; el rol Profesional queda limitado a su agenda en el listado, el detalle, el calendario, el tablero, las transiciones y las observaciones; no tiene `patients:read` y ve los datos del paciente enmascarados.
- **Base de datos:** las 19 tablas tienen RLS activado sin políticas y permisos revocados a `anon`/`authenticated`: la Data API de Supabase no las expone. El backend usa el rol propietario. Todas las consultas son parametrizadas; los `UPDATE` dinámicos solo arman nombres de columna fijos.
- **Exposición de datos:** el portal público devuelve el nombre enmascarado y nunca el id interno; la consulta de estado y el enlace privado responden igual si falla el código o el documento; el token del enlace (256 bits) solo se guarda como hash; los errores no exponen detalles internos.
- **Validación y CSRF:** Zod en todas las entradas, cuerpo máximo de 20 KB, mutaciones solo con JSON, CORS restringido al origen configurado y CSP sin scripts externos.

**Hallazgo confirmado — ✅ cerrado el 2026-11-17 (migración 005), ver «Cierre del hallazgo» más abajo**
- **Bloqueo del cupo de un paciente desde el portal (severidad media).** Basta conocer el tipo y número de documento de un paciente (dato poco reservado) para crear 3 solicitudes a su nombre desde el portal público; con eso el paciente real recibe «Ya tiene el máximo de solicitudes activas» y no puede pedir cita en línea. Además, a su nombre quedan registradas aceptaciones de tratamiento de datos. Reproducido en local: SOL-000046 a 048 con el documento ficticio 99100001; la cuarta solicitud devolvió 409. Mitigaciones que ya existen: el registro del paciente no se sobrescribe, el personal ve la alerta «el contacto difiere del registrado» y el límite de 10 solicitudes por IP cada 15 minutos. **Solución de fondo:** verificar al paciente con un código de un solo uso enviado a su teléfono (ver `PENDIENTES.md`, limitación 2). **Mitigación intermedia posible:** contar el cupo por paciente **y** teléfono de contacto, para que un tercero con otro teléfono no agote el cupo del titular.

**Cierre del hallazgo de suplantación (2026-11-17)**

El usuario descartó la mitigación intermedia (cupo por documento + teléfono: un tercero podría variar el teléfono) y pidió la solución completa. Implementado:

| Requisito | Cómo quedó |
|---|---|
| Límite por documento, sin importar el teléfono | Cupo del titular (3) y tope propio para lo no atribuible (2 por documento), ambos contados por documento |
| Límite por IP y control contra abuso automatizado | 10 solicitudes / 15 min y 30 / día por IP; 6 envíos de código / 15 min por IP; topes de códigos por documento (5/h, 10/día) y por teléfono (5/h) en la BD; campo trampa contra robots. **Sin CAPTCHA** (pendiente) |
| Lo no verificado no consume el cupo del paciente | Cupos separados por nivel de verificación; la detección de duplicados también se separa, para que una solicitud fraudulenta no bloquee la del titular |
| Un tercero no modifica el contacto registrado | El portal nunca modifica un teléfono confirmado (por el personal o por código); solo el personal con `patients:manage` |
| Estado diferenciado | `appointments.verification`: `PERSONAL`, `OTP_TITULAR`, `OTP_OTRO_TELEFONO`, `SIN_VERIFICAR`; visible en el panel con advertencias |
| No registrar autorizaciones no validadas | `consent_records` solo para solicitudes atribuibles al titular, con la verificación que la respalda, versión del texto, fecha, canal, IP y resultado; la BD rechaza una autorización del portal sin verificación |
| OTP | 6 dígitos, HMAC en la BD, vence en 10 min, 5 intentos, reenvío con espera y reemplazo del anterior, comprobante de un solo uso ligado a documento + teléfono, validación solo en el servidor |
| Proveedores | Adaptadores para Meta (WhatsApp) y Twilio (SMS) escritos, **no probados**; sin credenciales el portal no ofrece verificar. Nada se simula: un rechazo del proveedor queda `NO_ENVIADA` y se informa al paciente |

**Datos anteriores a la 005:** las autorizaciones del portal ya registradas (incluidas las de SOL-000046 a 048, que demostraron el hallazgo) no se borran, porque el registro es de solo inserción. El panel las muestra como «sin evidencia de verificación». La fecha de autorización vigente del paciente se borró cuando solo dependía de ellas (25 pacientes ficticios en la base local).

**Pruebas que lo demuestran** (`server/test/integration/06-verificacion-otp.test.js`, 10 pruebas):
1. Un tercero intenta tres solicitudes con el documento de otra persona: la tercera se rechaza; no cambia el registro del titular ni se le atribuyen autorizaciones.
2. El mismo documento con diferentes teléfonos (sin verificar y verificados).
3. El titular legítimo conserva su cupo completo aunque el tercero haya llegado primero o haya pedido el mismo servicio el mismo día.
4. Código vencido → rechazado.
5. Código reutilizado → rechazado; el comprobante sirve para una sola solicitud.
6. Se supera el máximo de intentos → bloqueado aunque después se escriba bien.
7. Reenvíos excesivos (espera, reemplazo, tope por documento).
8. Canal no configurado o proveedor que rechaza → no se simula nada.
9. Autorización sin la verificación requerida → no se registra (y la BD la rechaza).
10. Cambio del teléfono de un paciente existente sin autorización → rechazado.

Además se ajustaron 4 pruebas anteriores que afirmaban el comportamiento vulnerable (autorización registrada sin verificar, cupo contado con solicitudes sin verificar): 01 «la solicitud del paciente queda PENDIENTE…», 04 «un paciente no se duplica…» y «límite de solicitudes activas…», y 05 «una solicitud rechazada conserva todo su historial…» (ahora usa una solicitud verificada para tener autorizaciones que proteger).

**Limitaciones que siguen abiertas**
- Verificar un teléfono no prueba la identidad. Si el **primer** registro de un documento lo hace un tercero con su propio teléfono verificado, ese teléfono queda como el registrado; el personal lo corrige al hablar con el paciente.
- Mientras no haya proveedor, todas las solicitudes en línea quedan «sin verificar» (tope de 2 activas por documento).
- Una solicitud confirmada por el personal desde «sin verificar» no registra todavía la autorización verbal del paciente: falta esa acción en el panel.
- Sin CAPTCHA.

**Corregido en esta revisión**
- El límite de inicio de sesión (10 cada 15 minutos por IP) contaba también los ingresos correctos: al inicio de turno, el personal de una sede que sale por la misma IP pública se bloqueaba entre sí. Ahora solo cuentan los intentos fallidos (`skipSuccessfulRequests`).
- `npm audit fix` sin cambios incompatibles en `server/`: se corrigen `body-parser` (denegación de servicio con cuerpos comprimidos; alcanzable sin sesión) y `qs`. Respaldo del lockfile en `.respaldos/2026-11-17/`.

**Riesgo aceptado / sin impacto alcanzable**
- `zod` < 4.6.6 (consumo de memoria con colecciones grandes): el único arreglo es la versión 4, que cambia la API. Las rutas solo validan listas pequeñas (estados desde la query, de sesión) y el cuerpo está limitado a 20 KB. Actualizar en una tarea aparte.
- `react-router` (redirección abierta con `\` en `<Link>`/`navigate`; deserialización en SSR): la aplicación solo navega a rutas internas fijas y no usa SSR. Actualizar a la v7 en una tarea aparte.

**Requiere validar en el despliegue (no se ve en el código)**
- **`TRUST_PROXY`:** detrás de un proxy o balanceador, si no se configura, todos los clientes comparten la IP del proxy (los límites por IP se vuelven globales y un atacante puede bloquear el ingreso de todo el personal); si se configura como `true` sin restringir, la cabecera `X-Forwarded-For` se puede falsificar y los límites se evaden. Hay que fijarlo al número exacto de saltos de proxy.
- **Supabase:** cada migración futura debe repetir el `REVOKE` a `anon`/`authenticated` (o revocar los privilegios por defecto del esquema `public`), porque las tablas nuevas los reciben por defecto.

**Limitaciones conocidas, ya documentadas en `PENDIENTES.md`:** sin doble factor ni bloqueo de cuenta por intentos (solo límite por IP); identidad del paciente basada en el documento; sin CAPTCHA.

## Plan maestro — Fase 0: seguridad y estabilización (2026-11-17)

Autorizada por el usuario el 2026-11-17 («autorización integral», fases 0 a 9). Estados: **implementado** (código y pruebas
locales), **configuración pendiente** (falta una cuenta o clave externa), **probado con proveedor**, **operativo** (en uso real).

| Entregable | Estado | Evidencia |
|---|---|---|
| Autorización verbal desde el panel (responsable, fecha, canal, finalidad, evidencia declarada; también el retiro) | Implementado | `POST /staff/patients/:id/consents`, permiso `consents:manage`, restricción en BD; prueba 07 + e2e |
| CAPTCHA con validación en el servidor (Turnstile) | Implementado · **configuración pendiente** (claves) | Falla cerrado; ficha de un solo uso; pruebas 07 con validador en memoria. **No probado contra Cloudflare** |
| Límites por IP persistidos en la BD y compartidos entre instancias | Implementado | Tabla `rate_limits`; prueba con dos instancias |
| Estado «No asistió» (transición, permiso, auditoría) | Implementado | Prueba 07 + unitarias |
| Integración continua | Implementado · **sin ejecutar** (el repositorio no se ha publicado) | `.github/workflows/ci.yml` |
| Dependencias: zod 4, express 5, express-rate-limit 8, bcryptjs 3, react-router 7, vite 8, FullCalendar 6.1.22 | Implementado | `npm audit`: 0 vulnerabilidades en ambos |
| Doble factor del personal (TOTP), códigos de recuperación, política por rol, bloqueo de cuenta | Implementado | Vectores del RFC 6238; pruebas 07 + e2e |
| Registros estructurados (JSON, sin datos personales) e identificador de petición | Implementado | `lib/logger.js`, cabecera `X-Request-Id` |
| Acento del menú (excepción de Impeccable) | Corregido | Píldora clara invertida; excepción acotada a `.timeline` |
| Webhooks: cuerpo crudo y exención de «solo JSON» únicamente en `/api/webhooks` | Implementado (la base; los webhooks llegan en la fase 3) | `app.js` (`mountWebhooks`) |
| Vista móvil | Revisada en emulación Pixel 7 (no en un teléfono físico) | e2e `movil`: sin desplazamiento horizontal; calendario en vista de día en pantallas angostas |
| Linter y pruebas de interfaz | Implementado | ESLint 10 (0 errores, 0 avisos); Playwright con Edge/Chrome instalados (7 pruebas) |
| Ejecutor de migraciones con sumas de verificación; `db:reset` borra todas las tablas | Implementado | Detecta una migración aplicada que se edite |
| `npm run check:prod` (requisitos de producción) | Implementado | Lista bloqueante: TRUST_PROXY, CA, claves, MFA, CAPTCHA, OTP |

**Pruebas al cierre de la fase 0:** 26 unitarias, 49 de integración y 7 de interfaz (escritorio + móvil), todas en verde.

## Plan maestro — Fase 1: infraestructura y entorno de pruebas (2026-11-17)

| Entregable | Estado | Evidencia |
|---|---|---|
| Rol de BD de mínimo privilegio `salutis_app` (sin DDL, historial intocable, RLS con política propia, `statement_timeout`) | Implementado y **probado en PostgreSQL local** | `npm run db:app-role`; las pruebas de integración ya corren con ese rol; prueba 08 |
| RLS efectivo aunque se filtren permisos a `anon` | Probado (simulación local del rol `anon`) | Prueba 08 |
| Dos credenciales (dueño para migraciones, aplicación para la API) | Implementado | `DATABASE_ADMIN_URL` + `use-admin.js` |
| Proyecto Supabase exclusivo | **Configuración pendiente** (Sistemas) · región **pendiente de aprobación jurídica** | Pasos en `docs/DESPLIEGUE.md` §2 |
| Entornos (desarrollo, pruebas, staging, producción) | Documentado | `docs/DESPLIEGUE.md` §1 |
| `TRUST_PROXY`: procedimiento de calibración y endpoint de diagnóstico | Implementado · valor **pendiente** del hosting definitivo | `GET /api/admin/diagnostics/request`; prueba 08 |
| Hosting y dominio | **Pendiente de decisión** · `Dockerfile` escrito, **no construido** (sin Docker local) | `Dockerfile`, `.dockerignore` |
| Monitoreo, registros y alertas | Documentado (registros JSON y `/api/health/ready` ya implementados) | `docs/DESPLIEGUE.md` §5 |
| Copias de seguridad y simulacro de restauración | Documentado, **no ejecutado** (sin `pg_dump` local; se hará en staging) | `docs/DESPLIEGUE.md` §6 |
| `check:prod` incluye «la API no usa la cuenta del dueño» | Implementado | Prueba 08 |

**Pruebas al cierre de la fase 1:** 26 unitarias y 53 de integración en verde (la API de pruebas usa `salutis_app`).

## Plan maestro — Fase 2: motor común de agendamiento (2026-11-17)

Un único módulo (`server/src/modules/booking`) crea las solicitudes y citas de los tres canales; las transiciones
(confirmar, reprogramar, cancelar, atendida, no asistió…) se exponen por la misma puerta. Los canales no tienen reglas propias.

| Entregable | Estado | Evidencia |
|---|---|---|
| Portal: solo crea solicitudes PENDIENTES (sin cambios para el paciente); no acepta canal, estado ni confirmaciones enviadas por el cliente | Implementado | Prueba 09 |
| Panel: crea citas y gestiona todas, según permisos | Implementado (mismo motor) | Pruebas 01, 04, 09 |
| WhatsApp: reserva **y confirma** en una transacción con disponibilidad revalidada con bloqueo, nivel de verificación y evidencia de la confirmación expresa | Implementado y **probado llamando al motor** · el webhook de Meta es de la fase 5 (**nunca probado con WhatsApp real**) | Prueba 09 |
| La confirmación solo se informa tras el COMMIT | Implementado | Prueba 09 (persistida antes de responder) |
| Idempotencia (cabecera `Idempotency-Key` en el portal; clave del mensaje en WhatsApp): un reintento devuelve la misma cita; la misma clave con otros datos → 409; reintentos simultáneos → una sola cita | Implementado | Prueba 09 |
| Concurrencia **entre canales** (WhatsApp vs. personal por el mismo turno) | Probado (3 rondas) | Prueba 09: exactamente uno gana |
| Turno ocupado → 409 y **alternativas reales** (mismo cálculo de disponibilidad, ordenadas por cercanía) | Implementado | Prueba 09 |
| Identidad: si el documento tiene otro teléfono confirmado, WhatsApp **no confirma** (409 `IDENTIDAD_NO_CONFIRMADA`: pasa a un asesor) | Implementado | Prueba 09 |
| Autorización por WhatsApp con evidencia (mensaje citado) y sin presentarla como verificación por código | Implementado | Prueba 09 + restricciones en la BD |
| Usuario de sistema `agente_whatsapp` (inactivo, sin contraseña utilizable) | Implementado | Prueba 09 |
| Filtro por canal de origen en solicitudes y calendario; canal y nivel de verificación visibles en el detalle | Implementado | Prueba 09 |
| Estado «No asistió» (fase 0) integrado en el motor | Implementado | Pruebas 07 |

**Pendiente de fases posteriores:** reprogramar y cancelar **por WhatsApp** exigen verificar identidad (fase 6); el webhook y las
conversaciones llegan en la fase 5.

**Pruebas al cierre de la fase 2:** 26 unitarias y 62 de integración en verde; 8 de interfaz en verde.

## Plan maestro — Fase 3: infraestructura de comunicaciones (2026-11-17)

Detalle por proveedor y estado real: **`docs/INTEGRACIONES.md`**. Los estados son: *implementada* (código + pruebas contra un
servidor **simulado**), *configurada*, *conexión probada* (con el proveedor real) y *operativa*. **Ninguna integración
con proveedor está probada contra el proveedor real.**

| Entregable | Estado | Evidencia |
|---|---|---|
| Cola rediseñada (`communications`): destinatario, canal, plantilla, contenido, estado, id del proveedor, fechas, intentos, próximo reintento, respuesta, errores, idempotencia, usuario | Implementado | Migración 008; pruebas 10 |
| Adaptadores independientes: Meta (WhatsApp), Twilio (SMS), Resend (correo) | Implementados · **sin cuentas** · contrato probado contra servidores simulados | `communications/providers.js`; pruebas 10 |
| Procesador con reintentos (1, 2, 4… min, tope 6 h), errores temporales vs. definitivos, recuperación de un procesador caído, varios procesadores sin duplicar | Implementado | Pruebas 10 (incluye 3 procesadores simultáneos) |
| Prevención de duplicados: clave por evento + cita + canal; idempotencia de Resend | Implementado | Pruebas 10 |
| Webhooks con validación de firma: Meta (HMAC-SHA256 + verificación de suscripción), Twilio (HMAC-SHA1 sobre la URL), Resend (Svix, con vigencia de 5 min) | Implementados · **no contrastados con eventos reales** | Pruebas unitarias con firmas calculadas aparte + integración |
| Estados reales de entrega (`ENVIADO` → `ENTREGADO`/`FALLIDO`), sin retroceder, con eventos repetidos o tardíos y eventos que llegan antes de guardar el envío | Implementado | Pruebas 10 |
| Eventos entrantes guardados (mensajes de WhatsApp/SMS) para la fase 5 | Implementado | Pruebas 10 |
| Plantillas versionadas por evento y canal (textos mínimos, sin datos clínicos); las de WhatsApp quedan **sin aprobar** hasta que Meta las apruebe | Implementado | Migración 008 |
| Autorización de contacto comprobada al crear y al enviar; bajas (queja de correo); solicitudes sin verificar no generan mensajes | Implementado | Pruebas 10 |
| Recordatorios administrables (horas antes, horas de silencio), una vez por cita, solo confirmadas | Implementado | Pruebas 10 |
| Registro de comunicaciones visible en el detalle de la cita (canal, estado real, error, intentos) | Implementado | UI + pruebas |
| Prueba de conexión de solo lectura (`npm run probe:providers`) | Implementada · **sin ejecutar contra proveedores reales** | Pruebas 10 |
| `PORTAL_VERIFICATION=required`: preparado; se exige en `check:prod` cuando haya un canal probado | Preparado (**no activado**) | `check:prod` |
| Excepción de formato (Twilio envía formularios) acotada a `/api/webhooks`; el resto de la API sigue exigiendo JSON | Implementado | Prueba 10 (415 fuera de `/api/webhooks`) |

**Pendiente de la fase 4:** pantalla del Centro de Comunicaciones (envío manual, plantillas y ajustes editables, filtros).
**Pendiente de configuración externa:** todas las cuentas, credenciales y plantillas aprobadas de la tabla de `INTEGRACIONES.md`.

**Pruebas al cierre de la fase 3:** 37 unitarias y 84 de integración en verde; 8 de interfaz en verde.

## Plan maestro — Fase 4: Centro de comunicaciones (2026-11-17)

Pantalla del panel (`/admisiones/comunicaciones`) y su API. Los mensajes **reales** requieren las cuentas de los proveedores (fase 3,
`docs/INTEGRACIONES.md`); sin ellas, el centro muestra la verdad: «sin canal» y rechaza los envíos con el motivo.

| Entregable | Estado | Evidencia |
|---|---|---|
| Historial con filtros (canal, estado, origen, fechas, solicitud, paciente, búsqueda por código/nombre/documento), paginación y resumen de 7 días | Implementado | Pruebas 11 + e2e |
| Detalle: texto exacto, intentos, próximo reintento, id y respuesta del proveedor, eventos de entrega; el destinatario se enmascara en el listado y el detalle completo queda en la bitácora | Implementado | Pruebas 11 + e2e |
| Envío manual (WhatsApp, correo, SMS) con plantilla, solo a pacientes con autorización de contacto; mismas reglas que los automáticos; rechazo con motivo y sin guardar nada; idempotente | Implementado | Pruebas 11 + e2e |
| Reintento de mensajes fallidos o sin canal (el procesador vuelve a comprobar la autorización) | Implementado | Pruebas 11 |
| Historial de notificaciones automáticas (mismo listado, origen «Automática» o «Recordatorio») y por solicitud (enlaces desde el detalle de la cita) | Implementado | Pruebas 11 |
| Plantillas: edición validada (variables permitidas, asunto solo en correo, largo del SMS), versión, y la aprobación de Meta se pierde si cambia el texto | Implementado | Pruebas 11 + e2e |
| Ajustes: canales automáticos, horas de recordatorio y horas de silencio | Implementado | Pruebas 11 + e2e |
| Permisos: `communications:read` (Administrador, Coordinador, Admisionista), `:send` (igual), `:manage` (Administrador y Coordinador); Profesional y Consulta no acceden | Implementado | Pruebas 11 (matriz por rol) + e2e |
| Auditoría: envíos, rechazos, reintentos, cambios de plantillas y ajustes, y consulta del detalle | Implementado | Pruebas 11 |
| Interfaz coherente con la identidad visual y utilizable en móvil | Implementado · revisada en emulación (Pixel 7), no en un teléfono físico | e2e móvil |

**Hallazgo corregido:** el script de datos de demostración (`db:reset`) vaciaba también las plantillas y los ajustes (borrado en cascada por la
clave foránea a `users`). Se quitó esa dependencia; lo detectó la prueba de interfaz.

**Pruebas al cierre de la fase 4:** 37 unitarias, 91 de integración y 12 de interfaz en verde.

## Plan maestro — Fase 5: WhatsApp con atención humana (2026-11-17 / 2026-11-18) — Implementado, sin proveedor

Estados: **implementado** = código y pruebas; **configuración pendiente** = falta la cuenta o credencial; **probado con proveedor** y **operativo** = aún no (no hay cuenta de WhatsApp Business).

| Entregable | Estado |
|---|---|
| Migración 009: conversaciones, mensajes, permisos `conversations:read/reply` (Administrador, Coordinador, Admisionista) | Implementado |
| Mensajes entrantes (webhook de Meta firmado → conversación, sin duplicados, ventana de 24 h, asociación al paciente solo si el teléfono confirmado coincide con UNO) | Implementado · probado contra un servidor de Meta simulado |
| Menú automático controlado, sin IA y solo con datos de la BD (servicios, sedes —máximo 10—, enlace al portal, asesor); BAJA/ALTA; a un asesor tras dos mensajes no entendidos | Implementado · probado (`12-conversaciones`) |
| Respuestas con texto libre solo dentro de la ventana de 24 h, por la cola (reintentos y estados reales) | Implementado · probado contra el servidor simulado |
| API de la bandeja: listar, ver (auditado), tomar, responder, devolver al asistente, cerrar | Implementado · probado |
| Pantalla de la bandeja en el panel (`web/src/staff/Conversations.jsx`, ruta `/admisiones/conversaciones`, permiso `conversations:read`; responder exige `conversations:reply`) | Implementado · e2e en escritorio y móvil |
| Acuses de entrega y lectura en la bandeja («Leído · hora»; la lectura se guarda como `read_at` de la comunicación) | Implementado · probado |
| Variable `WHATSAPP_BUSINESS_ACCOUNT_ID` (WABA) documentada junto con las demás en `INTEGRACIONES.md` | Implementado |
| Cuenta de WhatsApp Business, número, plantillas aprobadas y webhook público | **Configuración pendiente** |
| Prueba controlada con Meta real | **Pendiente** (no está «probado con proveedor» ni «operativo») |

**Pruebas (2026-11-18):** 37 unitarias y 97 de integración en verde; Playwright 16/16 (escritorio y móvil). La prueba que fallaba
(`12-conversaciones`, menú de sedes) comparaba contra una sede concreta, pero el menú lista solo las 10 primeras por nombre y la base de
pruebas acumula sedes de otras pruebas: ahora verifica que cada sede listada exista y esté activa. El código no cambió.
Sin proveedor configurado, responder se rechaza con el motivo («El canal de WhatsApp no está configurado»); no se simula ningún envío.

**Siguiente:** fase 7 (lo que se pueda hacer en local), luego 8 y 9, que dependen de cuentas externas e Infotec.

## Plan maestro — Fase 6: agente de WhatsApp con OpenAI (2026-11-18) — Implementado, apagado y sin cuenta

Estados: **implementado** (código y pruebas contra un OpenAI simulado) · **configuración pendiente** (cuenta, clave, modelo y aprobación jurídica) · **probado con proveedor** y **operativo**: todavía no.

| Entregable | Estado |
|---|---|
| Bandera `AGENT_ENABLED` (apagado por defecto), piloto por lista de teléfonos (`AGENT_PILOT_PHONES`), topes por conversación (respuestas y tokens), tiempo máximo | Implementado |
| Cliente de OpenAI por `fetch` (sin dependencias; URL base configurable para pruebas). **El modelo no tiene valor por defecto** (`OPENAI_MODEL`) | Implementado · configuración pendiente |
| Herramientas: `consultar_servicios`, `consultar_sedes`, `consultar_profesionales`, `consultar_disponibilidad`, `proponer_reserva`, `transferir_a_asesor` (validadas en el servidor; solo catálogo público) | Implementado |
| Confirmación determinista: el servidor arma el resumen y reserva solo cuando el paciente responde «CONFIRMO» (por el motor de la fase 2, con evidencia del mensaje). El mensaje «cita confirmada» sale de la respuesta del motor | Implementado · probado |
| Defensas: sin herramienta que confirme, cancele o modifique; herramientas desconocidas y parámetros inválidos se rechazan; las afirmaciones de «cita confirmada» del modelo se reemplazan; todo fallo del proveedor vuelve al menú controlado | Implementado · probado (17 pruebas, incluido modelo malicioso) |
| Suplantación (otro teléfono con el documento de un titular) → el motor responde 409 y la conversación pasa a un asesor | Implementado · probado |
| Migración 010 (consumo del agente y propuesta pendiente por conversación) | Implementado |
| `consultar_mis_citas`: lista las citas y solicitudes activas del paciente. La identidad la valida el **servidor** (teléfono confirmado del chat que coincide con exactamente UN paciente + su número de documento); el detalle lo arma el servidor y va directo al paciente (el modelo solo sabe cuántas hay); un estado «pendiente» nunca se presenta como confirmado; cualquier falla de identidad responde lo mismo y no revela nada | Implementado · probado (6 casos, incluido el documento de otro paciente, teléfono sin confirmar y teléfono de dos pacientes) |
| `reprogramar_cita`, `cancelar_cita` | **Siguen bajo atención humana** (regla 9) hasta que exista una implementación validada y autorizada; el agente transfiere a un asesor |
| `verificar_identidad`, `crear_paciente`, `enviar_comprobante` como herramientas del agente | **No implementadas**: el motor crea al paciente al reservar y la identidad la valida el servidor |
| Tope diario global de consumo (migración 011, `AGENT_MAX_TOKENS_PER_DAY`) y plazo total por mensaje (`AGENT_TOTAL_TIMEOUT_MS`) | Implementado · probado (una llamada fallida también cuenta) |
| En producción el agente no atiende a nadie sin lista de piloto | Implementado · probado |
| Si falla el proveedor, el paciente recibe un aviso veraz con menú y opción de asesor; tras dos fallos seguidos pasa a un asesor | Implementado · probado |
| Un error de una herramienta ya no deja abortada la transacción de la conversación (punto de guardado); parámetros fuera de rango o fechas imposibles se rechazan | Implementado · probado (se comprobó que la prueba falla sin la corrección) |
| Retención de conversaciones y memoria (`CONVERSATION_RETENTION_DAYS`, **0 = desactivada: el plazo no está definido**): procedimiento `npm run db:purge-conversations` con credenciales del propietario (la API no puede borrar historial). Borra mensajes, el texto/destinatario/respuesta de los envíos y la carga cruda de los eventos de Meta; la bitácora solo guarda cantidades | Implementado · probado · **plazo pendiente de definir por la Clínica** |
| Banco de conversaciones de evaluación con el modelo real | **Pendiente** (requiere cuenta de OpenAI) |
| Texto de autorización en el chat | Provisional: «CONFIRMO» también autoriza el tratamiento de datos (versión `CONSENT_VERSION`, en borrador); requiere el texto aprobado por jurídica |
| Cuenta de OpenAI con límite de gasto; revisión jurídica de términos, retención y **transferencia internacional de datos** | **Condición para activarlo** (ver PENDIENTES §3.4 y §4) |

**Comportamiento:** «1», «2», «4», «0», «asesor», BAJA/ALTA y «menú» siguen siendo deterministas. Pasan por el agente los mensajes libres y «3» / «cita» / «agendar», y solo con la conversación en modo BOT. La propuesta pendiente se borra si la conversación pasa a un asesor, se devuelve o se cierra.
La llamada a OpenAI se hace al procesar el mensaje entrante (cola), no dentro de la petición del webhook; mientras dura (máximo `AGENT_TIMEOUT_MS`) mantiene abierta la transacción de esa conversación.
**Pruebas (2026-11-18):** `13-agente`, `14-agente-consulta-y-limites` y `15-retencion-y-lectura` en verde; suite completa 37 unitarias + 133 de integración + 16 e2e (Playwright), con ambos lint limpios. Verificación de que la defensa contra afirmaciones falsas realmente falla cuando se desactiva.

**Activación (cuando existan cuenta, modelo y aprobación):** configurar `OPENAI_API_KEY`, `OPENAI_MODEL` y `AGENT_PILOT_PHONES` con teléfonos del equipo; `AGENT_ENABLED=true`; enviar un mensaje libre y comprobar en `audit_logs` que aparece `AGENTE_HERRAMIENTA` (o una respuesta) y **no** `AGENTE_FALLO_PROVEEDOR`. Una mala configuración (modelo inexistente, parámetro no admitido, clave inválida) hace que el chat vuelva al menú y deja el mensaje del proveedor en el registro de la aplicación. Se envía `max_completion_tokens` y la temperatura solo si se define `AGENT_TEMPERATURE`; confirmar ambos con el modelo elegido.
**Conocido para el banco de evaluación:** el filtro de afirmaciones falsas también bloquea frases en subjuntivo como «¿desea que le agende su cita?»; prefiere errar hacia lo seguro.

### Revisión de seguridad enfocada de la fase 6 (2026-11-18, solo lectura, no es auditoría completa)

Alcance: `server/src/modules/agent/**`, el enlace en `inbound.service.js` (`runFlow`) y `conversations.routes.js`. Sin hallazgos críticos ni altos (los marcados ✅ se corrigieron el 2026-11-18; #3, #4 y #5 siguen abiertos): ninguna herramienta confirma o modifica citas, el texto del paciente solo viaja como mensaje de usuario y todo se valida en el servidor. Pendientes, por severidad:

| # | Sev. | Hallazgo | Corrección mínima |
|---|---|---|---|
| 1 | ✅ Corregido | **Sin tope global de gasto.** Los topes son por conversación (`agent.service.js:120`); cada número nuevo abre otra conversación con presupuesto propio. El plan exigía «tope de gasto». | Contador diario de tokens/llamadas en BD; al superarlo, el agente se apaga solo y el chat sigue con el menú. Complementar con el límite de gasto de la cuenta de OpenAI |
| 2 | ✅ Corregido (plazo total por mensaje; el modelo se sigue llamando dentro de la transacción) | **Bloqueo de la cola entrante.** El tiempo máximo es por llamada (`openai.js:32`) y se permiten hasta 4 rondas (`agent.service.js:25,140`): un proveedor lento retiene hasta ~60 s la transacción y retrasa a todos los pacientes (`processInbound` procesa de a un mensaje). | Plazo total por mensaje (p. ej. 20 s) y, mejor, llamar al modelo fuera de la transacción |
| 3 | Media | **El filtro de afirmaciones es heurístico** (`agent.service.js:32`). Frases como «ya quedó todo listo, te esperamos el lunes» lo evaden: no se crea ninguna cita, pero el paciente podría creerla. Sube el riesgo frente al criterio «0 confirmaciones afirmadas sin cita». | Bloquear también salidas del modelo con fecha/hora o «te esperamos» cuando no hay cita; evaluar con el banco de conversaciones del modelo real |
| 4 | Baja | **Identidad: el agente confirma sin personal** (D17). Si el documento no tiene teléfono confirmado, un tercero con su propio número puede reservar a nombre de ese documento (riesgo residual ya conocido de D16, ahora con cita confirmada y no solicitud). | Decisión de la Clínica: exigir un asesor o la verificación del portal cuando el documento no tenga teléfono confirmado |
| 5 | Baja | **Amplificación de consultas:** hasta 16 herramientas por mensaje y cada propuesta fallida recorre 14 días de disponibilidad (`booking.service.js:327`). | Limitar herramientas por mensaje o cachear la disponibilidad dentro del mensaje |
| 6 | ✅ Corregido (solo en producción) | **Con `AGENT_ENABLED=true` y sin `AGENT_PILOT_PHONES` atiende a todos** (`openai.js:17`). | Exigir lista de piloto o una bandera explícita de «todos» |
| 7 | Info | Lo que el paciente escribe (incluido su documento) viaja a OpenAI; el teléfono no. Es la condición legal ya registrada (transferencia internacional). Los errores del proveedor se registran truncados a 200 caracteres. | — |

## Rediseño visual (2026-11-18) — Implementado, sin commitear

> **Aprobado por el usuario (2026-11-18):** estas vistas (inicio y agendar del paciente, login, inicio, calendario y solicitudes del panel) son las que tendrá la **fase 1**. Ajustes posteriores observados y no aplicados: texto de citas cortas en la vista semanal del calendario, tabla de solicitudes más ancha que la pantalla, botón «Continuar» del flujo de agendar en azul (no verde). La franja de marca del login se movió de la tarjeta al borde bajo el aviso de demostración.

| Entregable | Estado |
|---|---|
| Paleta calibrada contra `logo.png` (muestreo de píxeles: azul #04236B, verde #0A8F1C, naranja #F77B04); azul = estructura y acción del personal, verde = acción del paciente y éxito, naranja solo para atención. Tonos de texto/botón oscurecidos para AA | Implementado |
| Tipografía Atkinson Hyperlegible Next / Mono (Google Fonts, `web/index.html`), pensada para baja visión | Implementado |
| Tokens en `:root` (escala azul/verde, neutros fríos, espaciado, radios, sombras, foco, patrones SVG); alias de los nombres anteriores | Implementado |
| Patrones sutiles (retícula de cruces en hero y login, hexágonos en franja final, menú y estados vacíos) | Implementado |
| Indicador de pasos con nodos (6 pasos; en móvil solo nodos + nombre del paso actual), opciones con marca de selección, etiquetas de estado con forma además de color (`data-status` en `StatusBadge`), tablas y calendario más legibles, foco visible, estados hover/active/disabled, objetivos táctiles de 44 px, `prefers-reduced-motion` | Implementado |
| Colores del calendario (`format.js`) con contraste ≥ 4.5:1 sobre texto blanco | Implementado |
| Móvil 360 px sin desplazamiento horizontal (portal y panel) | Verificado con capturas |

Respaldo: `web/src/styles.backup-pre-rediseno.css`. Pruebas: build y lint OK; 37 unitarias y 96/97 de integración (falla solo `12-conversaciones`, ya conocida); 12/12 e2e.
**Requiere aprobación:** cargar fuentes desde Google Fonts (tercero) o autoalojarlas; versión en blanco del logotipo para fondos oscuros (hoy va en placa blanca).

## Próximos pasos (en orden)

1. ~~Destrabar **B1** y ejecutar `npm test`~~ ✅ 2026-11-17 en PostgreSQL local (52/52). Repetir contra el proyecto Supabase de SALUTIS cuando exista.
2. ~~Recorrido manual completo en navegador~~ ✅ 2026-11-17 (ver sección anterior). Pendiente: vista móvil.
3. ~~Recibir el logo (**B2**)~~ ✅ confirmado 2026-11-17. Paleta calibrada el 2026-11-18 (rediseño visual).
4. Cargar datos institucionales reales (**B3**) desde el panel.
5. Revisión jurídica de textos y definición de retención.
6. ~~Revisión de seguridad enfocada~~ ✅ 2026-11-17. ~~Hallazgo de suplantación~~ ✅ cerrado con la migración 005. Pendiente: contratar y configurar el proveedor de WhatsApp o SMS para el código (y entonces `PORTAL_VERIFICATION=required`), CAPTCHA y plan de despliegue (incluido `TRUST_PROXY`).

## Revisión de seguridad enfocada y correcciones (2026-12-01, sin publicar)

Revisión por lectura del código (no es auditoría completa). Cada fallo tiene prueba en `server/test/integration/29-alcance-y-acceso.test.js`.

| Hallazgo | Sev. | Estado |
|---|---|---|
| El enlace privado del paciente se generaba (y revocaba) sin comprobar el alcance del usuario | Media | Corregido |
| Cualquiera podía mantener bloqueada una cuenta con 5 fallos cada 15 minutos | Media | Corregido: bloqueo por usuario e IP; cuenta entera con `LOGIN_ACCOUNT_MAX_FAILURES` (50) |
| El detalle de una solicitud nombraba posibles duplicados y cruces fuera del alcance | Baja | Corregido |
| En profesionales compartidos, desde una sede se borraban horarios o vínculos de otra | Baja | Corregido |

Además: cambio de la propia contraseña (`POST /api/auth/password`, «Mi cuenta») y datos de prueba de interfaz sin estados al azar.
No requiere migraciones. **Pendiente de publicar** y de confirmar en el hosting `TRUST_PROXY`, del que dependen los límites por IP.

En la misma revisión: la disponibilidad no tenía en cuenta el horario de atención de la sede (solo se validaba al crear la agenda). Ahora se recortan los turnos a ese horario, salvo las aperturas extraordinarias, y al guardarlo se avisa cuántos horarios quedan por fuera.

## 2026-12-03 · Integración SaludSystem12 aplicada (rama `integracion/saludsystem12`, sin commit)
- Parche aplicado sobre `seguridad/alcance-y-acceso` (76a4b6e): migración 017, asignación equitativa, puente (apagado por defecto), dependencia `mssql`.
- Pruebas: 66 unitarias, 254 de integración y 27 E2E en verde; lint y build web correctos. En la primera corrida falló una vez `17-agente-transacciones` («FUERA de la transacción»); en la segunda pasó (intermitente, sin investigar).
- La migración 017 no se aplicó a ninguna base persistente. Los scripts SQL Server NUNCA se han ejecutado; requieren una base de pruebas.
- **Pendiente antes de publicar:** las rutas de `/api/staff/saludsystem` filtran por institución pero no por sede (`/status`, `/appointments/:id/payer`, `/appointments/:id/retry`, códigos de profesionales compartidos). Revisar contra las reglas de alcance de 45b0980.

### 2026-12-04
- Corregido el alcance por sede en `/api/staff/saludsystem` (prueba nueva en `29-alcance-y-acceso`). EPS, CUPS y ajustes exigen alcance de toda la institución.
- Retirado el paso del código en el portal (D32). Pruebas: 66 unitarias, 255 de integración, 25 E2E (se retiraron 2 del código). Lint y build correctos. Sin commit.

- Publicado en producción el 2026-12-04: commit 89dcf79, migración 017 aplicada con respaldo (.respaldos/2026-12-04/produccion-10-46-43), humo en verde, puente SaludSystem12 sin configurar. Pendiente: validar TRUST_PROXY con /api/admin/diagnostics/request.

## 2026-12-05 · Preparación de la conexión (rama `funcional/conexion-lista`, sin publicar)
- Migración 018 (tareas manuales por cambios en citas ya registradas), `npm run bridge`, pantalla SaludSystem12 y EPS en la cita.
- 257 pruebas de integración y lint en verde; 66 unitarias; E2E 26/26. Pasos en `PUESTA-EN-MARCHA.md`.
- Pendiente: probar los scripts SQL Server; revisar plantillas y diagnóstico de WhatsApp.

## 2026-12-05 · Cierre de pendientes de código (rama `funcional/conexion-lista`, sin publicar)
- El paciente cambia de sede desde su enlace privado. Si la cita ya estaba confirmada vuelve a «Reprogramada» (y, si estaba en SaludSystem12, la 018 deja la tarea manual).
- Exportación CSV de citas (D34) y registro de festivos en lote (D35). El servidor ahora rechaza fechas imposibles.
- Pantalla SaludSystem12 reordenada. Sin migraciones nuevas ni cambios en la 018.
- Pruebas (base temporal, datos ficticios): 70 unitarias, 265 de integración, 27 E2E; lint (server y web) y build correctos.

### Turnos cada 5 minutos en servicios de 30
No se consultó producción: es un análisis del código, reproducido con pruebas unitarias (`slots.test.js`).
- El paso entre turnos es `interval_minutes` del servicio y, si está vacío, la duración (`slots.js`). El código no tiene ningún valor por defecto de 5; por tanto es dato configurado.
- **Causa probable 1:** el servicio tiene intervalo 5. El campo era numérico con mínimo 5: estando vacío, la flecha o la rueda escribían 5. Corregido (campo sin flechas y aviso si el intervalo es menor que la duración). **El dato ya guardado no se corrige solo.**
- **Causa probable 2:** intervalo vacío, pero horarios (o aperturas extra) de varios profesionales con inicios desfasados (8:00, 8:05…): el portal junta las horas de todos.
- Cómo distinguirlas: Servicios → «Intervalo entre turnos»; si dice «Igual a la duración», revisar las horas de inicio en Profesionales y Sedes.

## 2026-12-05 · Conexión real de solo lectura con SaludSystem12
- SDIVINA en SQL Server 2016 SP1: `sp_salutis_turnos_ocupados` y usuario `salutis_puente` (solo EXECUTE).
- Producción: 12 odontólogos con 19 agendas, sin servicios ni horarios (no reservables); alta por script (registrada en auditoría como `script-asistido`).
- Conector enviando 3852 turnos; publicado 92ee1b6 (guardado en una sola sentencia).
- Pendiente: dejar el conector como servicio, qué atiende cada odontólogo y su horario, intervalo 5 en los servicios, restringir SQL y cambiar la clave de sa.
- El envío de citas hacia SaludSystem12 sigue apagado.
