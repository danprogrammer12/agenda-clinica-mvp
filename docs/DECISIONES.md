# SALUTIS — Registro de decisiones técnicas

Formato: decisión · motivo · consecuencia. Las más recientes arriba.

## 2026-11 — Evolución del prototipo a SALUTIS

### D1. Se conserva el stack y la arquitectura existentes
**Decisión:** React + Vite (frontend), Node.js + Express (API), PostgreSQL con SQL plano y migraciones. No se migró a Next.js ni a Supabase Auth.
**Motivo:** ya funcionaba, estaba probado y cumple los requisitos; la instrucción era no migrar por preferencia. La lógica de estados, permisos y auditoría vive en un solo lugar (la API) y el frontend nunca toca la base de datos.
**Consecuencia:** el despliegue es un único servicio Node que sirve API e interfaz, portable a cualquier PostgreSQL.

### D2. Evolución por migración incremental (`003_salutis.sql`), no reescritura
**Decisión:** el modelo se amplió con una tercera migración sobre las dos existentes.
**Motivo:** mantiene la historia y permite actualizar una base con datos. Los datos anteriores sin sede se agrupan en una sede marcada «por definir» para que un administrador la corrija (no se inventa una sede).

### D3. La tabla `specialties` es el catálogo de servicios; la ruta del panel sigue siendo `/admisiones`
**Decisión:** no se renombraron la tabla, las columnas `specialty_id` ni la ruta.
**Motivo:** renombrar tocaba todas las consultas y las URLs ya compartidas, sin beneficio funcional. En la interfaz y en la API nueva se habla siempre de «servicios» (`/catalog/services`).
**Consecuencia:** deuda de nombres acotada y documentada. `/catalog/specialties` sigue respondiendo por compatibilidad.

### D4. Una solicitud y una cita son el mismo registro con distinto estado
**Decisión:** tabla única `appointments`; `PENDIENTE` = solicitud recibida, `CONFIRMADA` = cita.
**Motivo:** evita duplicar datos y sincronizar dos tablas. La distinción que importa (no presentar una solicitud como cita) se garantiza en la máquina de estados: ninguna transición del paciente llega a un estado confirmado, y confirmar exige el permiso `appointments:manage`. Está cubierto por pruebas unitarias.

### D5. El horario solicitado es una preferencia; solo la confirmación ocupa el turno *(revisada el 2026-11-17, migración 004)*
**Decisión:** una solicitud pendiente (o reprogramada sin reconfirmar) **no** ocupa el turno: otros pacientes pueden pedir el mismo horario. Al confirmar, el backend valida de nuevo la disponibilidad (`validateForConfirmation`): si otra cita confirmada ocupa el horario, o la agenda ya no lo ofrece, la confirmación se rechaza indicando el motivo y el personal debe reprogramar o rechazar. Ocupan el turno los estados `CONFIRMADA`, `REGISTRADA_EN_SALUDSYSTEM12` y `ATENDIDA`.
**Motivo:** instrucción del Área de Sistemas («FASE DE VALIDACIÓN E INTEGRACIÓN», punto 3). Sustituye la regla anterior de reserva provisional. Consecuencia aceptada: dos pacientes pueden pedir el mismo horario y uno tendrá que recibir otra alternativa; el detalle de la solicitud lo advierte (`slotStatus.competing` / `takenBy`).
**Verificación:** pruebas de integración 01 («el horario pendiente es una preferencia…», «confirmaciones simultáneas…») y 02 («servicios de distinta duración…»).

### D6. Solapamientos impedidos por bloqueo de fila, no solo por índice único
**Decisión:** al recibir, reprogramar y sobre todo al **confirmar** se bloquea la fila del profesional (`SELECT … FOR UPDATE`) y se recalcula la disponibilidad por intervalos dentro de la transacción. Se mantiene además el índice único parcial `(profesional, inicio)` limitado a citas confirmadas (migración 004).
**Motivo:** con servicios de distinta duración, dos citas pueden cruzarse sin empezar a la misma hora; el índice único no lo detecta. El bloqueo serializa las reservas de un mismo profesional sin depender de extensiones de PostgreSQL.

### D7. El portal público no modifica el registro de un paciente existente
**Decisión:** si el documento ya existe, los datos digitados quedan en la solicitud (`contact_*`) y el panel avisa cuando difieren del registro. Solo el personal actualiza el registro.
**Motivo:** antes, cualquiera que conociera un número de documento podía cambiar el teléfono de ese paciente. Era el riesgo #3 del prototipo.

### D8. Consentimientos separados y versionados
**Decisión:** tabla `consent_records` con un registro por tipo (`TRATAMIENTO_DATOS`, `CONTACTO_NOTIFICACIONES`), versión del texto y canal.
**Motivo:** aceptar el tratamiento de datos no equivale a autorizar el contacto; y debe poder probarse qué texto aceptó cada persona.

### D9. Notificaciones: cola real, cero simulación
**Decisión:** los eventos se guardan en `notification_outbox` con estado `SIN_CANAL` mientras no exista un proveedor. Se eliminó el estado `SIMULADO`.
**Motivo:** la instrucción es no simular envíos. La cola es la pieza real que usará el agente de notificaciones.

### D10. Agente de gestión determinístico y de solo lectura
**Decisión:** reglas SQL que devuelven hallazgos con una acción sugerida. Sin modelo de lenguaje y sin escritura.
**Motivo:** debe apoyar sin actuar por su cuenta; así es auditable y sin costo. Un agente con IA puede consumir ese mismo resumen después.

### D11. Rol Profesional con alcance por registro
**Decisión:** `users.professional_id`; las consultas y acciones de ese rol se filtran por ese profesional. Una cita ajena responde 404, igual que una inexistente.
**Motivo:** mínimo privilegio sin duplicar rutas.

### D12. Reglas operativas como configuración
**Decisión:** ventana de agendamiento, máximo de solicitudes, anticipación mínima y horas «sin gestionar» son variables de entorno con un valor provisional.
**Motivo:** son definiciones institucionales pendientes; no deben quedar fijas en el código.

### D13. Pruebas herméticas
**Decisión:** las pruebas de integración nunca usan `DATABASE_URL`; usan `TEST_DATABASE_URL` o un PostgreSQL temporal (`embedded-postgres`, opcional). Cada archivo crea su propio catálogo por la API de administración.
**Motivo:** antes las pruebas escribían en la base de trabajo y dependían de datos precargados.
**Estado:** `embedded-postgres` no está instalado (la instalación requiere autorización).

### D14. Sin fecha de nacimiento
**Decisión:** no se solicita.
**Motivo:** principio de necesidad; el documento ya identifica al paciente.

### D16. Verificación del teléfono separada del estado y de la autorización (2026-11-17)
**Decisión:** la verificación por código (OTP) es una dimensión propia de la solicitud (`appointments.verification`), no un estado más de la máquina de estados. La autorización de tratamiento de datos se registra en `consent_records` **solo** si la solicitud es atribuible al titular: la creó el personal, o se verificó con código el teléfono que el paciente ya tenía confirmado (o el paciente es nuevo). Una solicitud sin verificar guarda en `declared_consent_version` lo que aceptó quien la envió, sin atribuírselo al paciente. La base de datos rechaza una autorización del portal sin verificación (`CHECK ... NOT VALID`: no toca los registros históricos).
**Motivo:** cerrar el hallazgo de suplantación sin mezclar tres cosas distintas: controlar un teléfono, ser el titular y aceptar una política. El flujo de gestión (pendiente → confirmada…) no cambia para ningún nivel de verificación.
**Consecuencias:** cupos separados (titular: `MAX_ACTIVE_REQUESTS_PER_PATIENT`; lo no atribuible: `MAX_UNVERIFIED_REQUESTS_PER_DOCUMENT`, por documento y sin importar el teléfono). Si el primer registro de un documento lo crea un tercero con su propio teléfono verificado, ese teléfono queda como el registrado: limitación documentada en PENDIENTES. `PORTAL_VERIFICATION=required` exige el código cuando haya un canal funcionando. Las autorizaciones del portal anteriores a la 005 se conservan, marcadas como «sin evidencia de verificación».

### D17. Agendamiento por canal (2026-11-17)
**Decisión:** el portal web solo crea **solicitudes** que el personal confirma (sin cambios). WhatsApp puede **reservar y confirmar** automáticamente cuando hay disponibilidad revalidada, la verificación requerida y la confirmación expresa del paciente. El panel gestiona todo según permisos. Los tres canales usan un único motor.
**Motivo:** decisión institucional del 2026-11-17. Revisa D5, que sigue vigente para el portal y el panel.

### D18. Doble factor propio (TOTP) en lugar de un proveedor de identidad
**Decisión:** TOTP (RFC 6238) implementado con `crypto` de Node, sin dependencias nuevas; la clave se guarda cifrada (AES-256-GCM, `DATA_ENCRYPTION_KEY`), con 8 códigos de recuperación (bcrypt) y protección contra reutilización del mismo código. La política es configurable por rol (`MFA_ENFORCE`).
**Motivo:** el personal ya se autentica contra la propia API; un proveedor externo (Supabase Auth u otro) obligaría a migrar usuarios y sesiones. Se puede reconsiderar si la Clínica adopta un directorio institucional.

### D19. Límites por IP en PostgreSQL
**Decisión:** el almacén de `express-rate-limit` guarda los contadores en la tabla `rate_limits`.
**Motivo:** con más de una instancia (o tras un reinicio) los límites en memoria no protegen; no se agrega Redis mientras el volumen no lo justifique.

### D20. Pruebas de interfaz con el navegador instalado
**Decisión:** Playwright usa Chrome o Edge ya instalados (sin descargar navegadores) y un servidor de pruebas con PostgreSQL temporal y datos ficticios. El arnés expone `/__e2e/otp` solo dentro de `test/e2e-server.js` (no existe en la aplicación).
**Motivo:** no ejecutar descargas ni scripts remotos sin revisión, y probar la interfaz real sin datos reales.

### D21. React 18 y FullCalendar 6 se mantienen
**Decisión:** no se actualiza a React 19 ni a FullCalendar 7 en esta fase.
**Motivo:** no tienen vulnerabilidades conocidas; FullCalendar 7 es un rediseño que obligaría a rehacer el calendario. Revisar en una tarea propia.

### D22. La API usa un rol de base de datos de mínimo privilegio
**Decisión:** la API se conecta como `salutis_app` (sin DDL, sin UPDATE/DELETE sobre auditoría, historial y autorizaciones, sin borrar pacientes, citas ni usuarios, solo lectura de la matriz de permisos). Las migraciones usan la credencial del dueño (`DATABASE_ADMIN_URL`). RLS queda activo en todas las tablas con una única política, para `salutis_app`.
**Motivo:** si la API se viera comprometida, no podría alterar el esquema, saltarse RLS ni borrar el historial. Los triggers de la migración 004 siguen siendo una segunda capa, incluso frente al dueño.

### D23. Reglas de la reserva por WhatsApp
**Decisión:** WhatsApp confirma solo si (1) el turno sigue libre al confirmar, (2) el número que escribe es el teléfono ya confirmado del paciente (o el paciente es nuevo, o su registro no tenía datos confirmados) y (3) existe evidencia del mensaje de confirmación expresa y del de aceptación de la autorización. Si el documento tiene otro teléfono confirmado, no confirma: pasa a un asesor. El número de WhatsApp **no prueba identidad**; solo permite atribuir la solicitud al teléfono registrado.
**Motivo:** evita que un tercero que conoce un documento reserve o acumule autorizaciones a nombre de otra persona (D16) sin frenar al titular real.

### D24. Idempotencia en la misma transacción de la reserva
**Decisión:** la clave se reserva en `idempotency_keys` dentro de la transacción que crea la cita; si la transacción falla, la clave también se revierte y el reintento puede continuar. El enlace privado del paciente no se guarda con la respuesta.
**Motivo:** un reintento de red o de un webhook no puede duplicar citas ni dejar claves «colgadas».

### D25. Cola de comunicaciones en PostgreSQL (sin Redis ni servicio de colas)
**Decisión:** la cola vive en la tabla `communications` y se procesa con `FOR UPDATE SKIP LOCKED`; el procesador es un proceso Node (`npm run worker`) o corre dentro de la API.
**Motivo:** el volumen de una clínica no justifica otra pieza de infraestructura; el mensaje se crea en la misma transacción que el cambio de estado (no se pierde ni se duplica). Revisar si el volumen crece.

### D26. Autorización y estado real en cada mensaje (reforzada: titularidad del teléfono)
**Decisión:** un mensaje automático (o enviado desde el centro de comunicaciones) solo sale si se cumplen **tres requisitos independientes**, comprobados al crear el mensaje y de nuevo al enviarlo:
1. **Autorización vigente:** la última decisión del paciente sobre el contacto es autorizar; una revocación posterior impide nuevos envíos y una autorización nueva los vuelve a habilitar.
2. **Titularidad verificada:** el teléfono registrado del paciente se comprobó con un código o lo confirmó el personal (`patients.phone_verified_at`).
3. **Destino idéntico:** el teléfono de la solicitud, normalizado a formato internacional (E.164), es exactamente el teléfono verificado del paciente. Sin coincidencias parciales ni números parecidos; un número sin indicativo claro no se adivina.

**La autorización de contacto no demuestra la titularidad del teléfono.** Por eso no se hereda a otros teléfonos: quien use el documento de un titular con otro número (sin verificar o verificando el suyo) no aprovecha la autorización de ese titular. Una autorización solo **declarada** en una solicitud sin verificación no es consentimiento verificado del paciente. El correo no tiene verificación de titularidad: solo se admite si es exactamente el correo registrado del paciente y su teléfono está verificado.

Si no se cumple, el mensaje queda `OMITIDO` con un motivo genérico (sin datos personales); sin credenciales del canal, `SIN_CANAL`. «Enviado» significa que el proveedor lo aceptó; «entregado», que lo confirmó. Nunca se simula un envío.
**Motivo:** no contactar a quien no corresponde (ni usar el canal de la Clínica para escribir a números ajenos) y no mostrar como enviado lo que no lo fue.
**Aviso manual (D29):** conserva sus propias reglas y muestra al personal si el teléfono es verificado del paciente, declarado sin verificar o distinto del verificado. Abrir WhatsApp no verifica nada.

### D27. Los servidores simulados prueban nuestro código, no al proveedor
**Decisión:** las pruebas de los adaptadores y webhooks usan servidores locales simulados (pruebas de contrato). Una integración solo pasa a «conexión probada» tras una prueba real documentada en `docs/INTEGRACIONES.md`.
**Motivo:** evitar declarar funcional lo que nunca habló con el proveedor.

### D15. Datos de demostración claramente marcados
**Decisión:** `db:seed` crea servicios «(ejemplo)», «Profesional Demo» y «Sede de demostración»; no corre en producción; `DEMO_MODE=true` muestra un aviso en el portal.
**Motivo:** permite demostrar los flujos sin hacer pasar datos ficticios por el catálogo real.

## Decisiones heredadas del prototipo (vigentes)

- SQL plano en lugar de ORM: las reglas críticas se expresan como restricciones de la base de datos.
- Sesión con JWT en cookie `httpOnly` + `SameSite=Strict`; permisos releídos en cada petición.
- Zona horaria fija `America/Bogota`; fechas guardadas como `timestamptz`.
- Supabase solo como PostgreSQL gestionado: RLS activado sin políticas y permisos revocados a `anon`/`authenticated`.
- Enlace privado del paciente: en la base solo se guarda el hash SHA-256 del token.

### D28. Canal público de atención por WhatsApp (botón «Contactar por WhatsApp»)
- El número de atención es un **ajuste de la institución** (`settings.whatsapp_contact`, Comunicaciones → Ajustes → Canal de atención por WhatsApp, permiso `communications:manage`, con auditoría). Está **separado** de `WHATSAPP_PHONE_NUMBER_ID` y de las credenciales de Meta, que solo sirven para enviar desde el servidor.
- El enlace (`https://wa.me/…`) lo **genera siempre el servidor** desde el número validado; no se aceptan enlaces escritos a mano. Celular o fijo colombiano de 10 dígitos → `+57`; internacional con `+` o `00`.
- Plantillas configurables (`consulta`, `gestion` y `nueva_cita`) con el único marcador `{codigo}`. Se rechazan enlaces, correos, documentos, teléfonos y cualquier otro marcador: el mensaje nunca lleva datos personales ni el enlace privado de la cita.
- El botón aparece en la consulta pública y en la gestión con enlace privado, para todos los estados salvo **Atendida**. Rechazada, Cancelada y No asistió usan el mensaje de **cita nueva**. La API revalida la configuración en cada respuesta: desactivada o inválida = sin botón.
- **Abrir WhatsApp no cambia el estado de ninguna cita.** Reprogramar y cancelar siguen siendo operaciones autorizadas de Salutis (el paciente con su enlace privado o el personal con sus permisos).
- Conversaciones: el código `SOL-…` escrito por el paciente se muestra al personal como **referencia de solo lectura** a la solicitud (solo con `appointments:read`, y para el rol Profesional solo su agenda; únicamente código, id y estado). No asocia al paciente ni verifica su identidad.

### D29. Autorización de contacto obligatoria y aviso manual de reprogramación
- **Autorización de contacto obligatoria en el portal, también en el servidor.** `POST /public/requests` rechaza (400, campo `contactConsent`) toda solicitud que no traiga `contactConsent: true`; no se confía en el formulario. Alcance: solo el portal. Las citas creadas por el personal y los flujos de WhatsApp conservan sus propias reglas (autorización verbal / mensaje de aceptación).
- **Finalidad y canales limitados.** La casilla autoriza contactar por los medios que el paciente registró (llamada, SMS, WhatsApp, correo) **únicamente** para informarle del estado de su solicitud y de su cita (recibida, confirmada, reprogramada, cancelada) y enviarle recordatorios. No es una autorización general de tratamiento de datos (esa es otra casilla y otro registro).
- **Trazabilidad.** Con teléfono verificado queda un `consent_records` `CONTACTO_NOTIFICACIONES` asociado a la solicitud, con versión del texto, canal, IP, fecha y la verificación como evidencia. Sin verificar (D16) **no** se registra a nombre del paciente; queda la versión declarada en la solicitud (`declared_consent_version`) y, en la bitácora de creación, `autorizaContactoDeclarada`, `versionTextoAutorizacion`, IP y fecha. La versión `borrador-2026-11b` marca el texto que hizo obligatorio el contacto.
- **Aviso manual (solución provisional).** Tras reprogramar, el detalle de la solicitud ofrece abrir el WhatsApp de la Clínica con el mensaje escrito (solo código, nueva fecha, hora y sede). Solo si hay una autorización aplicable (`DECLARADA_EN_SOLICITUD` o `REGISTRADA`), con el teléfono de la solicitud y en formato válido. Si el teléfono de la solicitud difiere del registrado y la autorización consta para el registrado, no se ofrece. El teléfono solo se entrega a quien ve datos de contacto (`patients:read`).
- **Constancia manual.** `POST /staff/appointments/:id/manual-notice` (`appointments:manage`) deja una anotación en el historial y la acción `CONSTANCIA_AVISO_MANUAL` en la auditoría (usuario, fecha y hora, solicitud, canal `WHATSAPP_MANUAL`, `entregaConfirmada: false`). Una por reprogramación; el servidor vuelve a comprobar todo. **No confirma la entrega** ni cambia el estado de la cita; abrir el enlace no registra nada.
- **Convivencia con el envío automático futuro.** El aviso manual no se ofrece si ya hay un aviso automático «Enviado» o «Entregado» para ese cambio; si falló, sigue disponible. Ver «Notificaciones automáticas de reprogramación» en `INTEGRACIONES.md`.
- **Pendiente de aprobación jurídica:** el texto de la casilla (`Booking.jsx`) y el apartado 4 del aviso de privacidad (`Legal.jsx`), versión `borrador-2026-11b`. Ninguno está aprobado.

### D30. Perfiles, permisos y alcance (RBAC) con instituciones
- **Modelo aprobado:** tabla `institutions` (se siembra una); un usuario puede tener **varios perfiles** (`user_roles`, el principal sigue en `users.role_id`); los permisos antiguos siguen valiendo por **implicaciones**; el alcance de pacientes, comunicaciones y conversaciones se **deriva de las solicitudes**. Detalle en `ARQUITECTURA.md` §8 y `PROPUESTA-RBAC.md`.
- **Perfiles iniciales por clave estable:** `ADMINISTRADOR` (Administrador institucional), `COORDINADOR`, `ADMISIONISTA` (Admisiones / Recepción), `CONSULTA` (Auditor / Consulta). `PROFESIONAL` no es inicial: se conserva como perfil heredado con su agenda.
- **El Administrador no ve datos de pacientes por serlo.** Gobierna usuarios, perfiles, catálogo, configuración y auditoría de seguridad. Los administradores existentes reciben el perfil Coordinador adicional al migrar (decisión de continuidad operativa, retirable y auditada).
- **Perfiles personalizados** (Administrador): nombre, descripción y permisos del catálogo **delegables** (ni protegidos ni heredados). Los protegidos son `users:*`, `roles:*`, `settings:manage`, `audit:security_read`.
- **Autorización siempre en el servidor** (permiso → alcance → condiciones), 403 sin permiso y 404 fuera de alcance. La interfaz solo oculta opciones.
- **Migraciones 015 y 016** aditivas, con reversión en `server/src/db/rollback/` (no se ejecutan solas). Nada se aplicó en Supabase real.
- **Riesgos pendientes:** (1) pacientes, conversaciones y cierres generales de agenda no tienen `institution_id` propio y se aíslan por derivación; (2) la política MFA por clave de perfil (`ADMINISTRADOR`, `COORDINADOR`) no cubre perfiles personalizados; (3) con varios perfiles, la unión puede dar más de lo esperado: revisar al asignar; (4) la matriz inicial sigue pendiente de validación institucional; (5) aplicar 015/016 en Supabase real exige respaldo y autorización expresa.

### D31. Integración con SaludSystem12 (puente de salida) y asignación equitativa
- **El paciente no elige odontólogo.** El sistema asigna entre los libres a esa hora: menor carga semanal (citas de Salutis + turnos ocupados en citas01 no enviados desde Salutis), empate → quien lleva más sin recibir, luego id. Control: se conserva el profesional previo si está libre (`assignment.keepSameProfessionalOnControl`). Modo `EQUITATIVO` o `PRIMER_LIBRE` (ajuste `assignment`).
- **Todo lo institucional es configuración**, no código: EPS (`payers`, con código `admin` de SaludSystem12, activa, reservable por portal, exige autorización, revisión manual), códigos de médico (`professional_external_codes`, varios por profesional, uno principal), CUPS por servicio (primera vez / control). API en `/api/staff/saludsystem` (`catalog:manage`; ajustes con `settings:manage`).
- **Puente de solo salida**: el worker se conecta a SQL Server (no se abre el puerto 1433). Login `salutis_puente` con EXECUTE únicamente sobre `sp_salutis_crear_cita` y `sp_salutis_turnos_ocupados`. SDIVINA es la fuente de verdad; Salutis nunca crea pacientes ni escribe fuera del procedimiento. Idempotente (`salutis_cita_log`). **Apagado por defecto** (`saludsystem_sync.enabled=false`).
- **Cola**: solo citas CONFIRMADAS con EPS asignada (y autorización si la EPS la exige). Rechazo definitivo → `ERROR` visible para admisiones (reintento manual); fallo transitorio → reintento con espera hasta `maxAttempts`.
- **Límites conocidos**: `primera_vez` se deduce solo del historial de Salutis; la cancelación de una cita ya registrada no se propaga (manual); sede/centro de costo sin mapear; semántica de `estado` de citas01 cancelada sin verificar (script 03).
- **Migración 017** aditiva con reversión en `rollback/017_down.sql`. Scripts SQL Server en `server/sql/saludsystem12/` (no ejecutados en SDIVINA).

### D32. El portal ya no pide el código de verificación del teléfono (2026-12-04)
- Decisión del usuario: se retira el paso «Verificación» del formulario público. El servidor conserva la verificación (la usa el canal de WhatsApp).
- Consecuencias (D16/D26 sin cambios): las solicitudes del portal quedan `SIN_VERIFICAR`; rige el tope `MAX_UNVERIFIED_REQUESTS_PER_DOCUMENT` (2 activas por documento); la autorización queda asociada solo a la solicitud; los avisos que exigen teléfono verificado no aplican hasta que el personal lo confirme.
- `PORTAL_VERIFICATION` no debe ser `required`: el portal quedaría sin poder enviar solicitudes.

### D33. Casilla «teléfono y autorización» al confirmar (2026-12-04)
- Al aprobar, el funcionario puede marcar (nunca viene marcada) que habló con el paciente: se guarda el teléfono de contacto como confirmado por PERSONAL y la autorización de contacto (canal VERBAL, auditada). Exige `consents:manage` y `patients:update`. Cumple D26 sin relajarla.

### D34. Exportación de citas a CSV (2026-12-05)
- `GET /api/staff/appointments/export` exige `appointments:read` **y** `reports:read` (no se crea un permiso nuevo: la matriz sigue pendiente de validación). Aplica los mismos filtros, alcance por institución/sede/agenda y ocultamiento de datos (`patients:read`) que el listado.
- Sin correo ni motivo de consulta (minimización). Máximo 5000 filas; si se supera, se avisa. Se audita `EXPORTAR_CITAS` con filtros y cantidad, nunca el texto buscado ni los datos.
- Formato: separador «;», UTF-8 con BOM, todo entre comillas. Contra la inyección de fórmulas se antepone «'» a lo que empiece por `= + - @`, tabulador o salto de línea (un teléfono con «+» queda con el apóstrofo visible).

### D35. Festivos en lote, sin calendario precargado (2026-12-05)
- `POST /api/staff/catalog/exceptions/holidays` registra hasta 60 días completos (festivo o no laborable), para una sede o todas, en una sola transacción; omite los ya registrados. Mismo permiso y alcance que las excepciones sueltas.
- Las fechas las escribe la Clínica: el sistema no calcula ni trae calendarios, para no cerrar agendas con datos sin verificar.
- De paso, el servidor rechaza fechas imposibles (p. ej. 31 de febrero), que antes se corrían al mes siguiente.

### D36. Turnos reales de SaludSystem12 (2026-12-05)
- **Motivo:** las horas generadas con `schedules` + duración del servicio no coincidían con los turnos definidos en SaludSystem12 (`dbo.medicoshora_variable`).
- **Flujo:** `dbo.sp_salutis_agenda` (solo lectura, script `04`) → conector → `POST /api/connector/agenda` → tabla `external_agenda_slots` (migración 019, reversión `rollback/019_down.sql`). Sin datos de pacientes. Si el procedimiento no existe, el conector sigue enviando los ocupados.
- **Quién se rige por turnos reales:** el profesional con al menos un turno recibido en las últimas `maxAgeHours` (72 por defecto) en alguna agenda activa suya. Ajuste `saludsystem_agenda` = `{"enabled": true, "maxAgeHours": 72}` (`PUT /api/staff/saludsystem/settings`, clave `agenda`). **Apagado, sin turnos o desactualizados → vuelve a `schedules`.**
- **Qué se ofrece:** exactamente esos turnos, con su propia duración; no aplican la duración ni el intervalo del servicio, el horario semanal ni las **aperturas extraordinarias**. Un día sin turnos no ofrece nada. Siguen aplicando festivos, cierres, bloqueos, ausencias, ocupados de SaludSystem12 y citas de Salutis, también al reservar, reprogramar, confirmar y asignar. Al confirmar, la cita toma el fin del turno.
- **Horario de la sede:** un turno que no quepa completo en el horario publicado de la sede no se ofrece (no se recorta). Una sede sin horario no restringe.
- **Sede del turno** (SaludSystem12 no la informa): la del bloque semanal de ese día que contiene la hora de inicio; si no, la única sede de ese día; sin bloques ese día, la única sede del profesional. Con duda no se ofrece. El profesional debe conservar al menos un horario en Salutis (el catálogo lo exige para listarlo y es el respaldo).
- **Recepción:** se descartan filas con día vacío, horas mal escritas, fin no posterior al inicio o de más de 240 minutos. Las horas no se corrigen (p. ej. `8:00`) porque la lectura de ocupados también las descarta: aceptarlas en un solo lado permitiría ofrecer un turno ya tomado. Se reemplazan solo los turnos de los profesionales que llegan con alguno válido; una lista vacía o un fallo no borra. Si en SaludSystem12 se le quitan **todos** los turnos a un profesional, los anteriores se siguen usando hasta cumplir `maxAgeHours`.
- **Varias agendas:** se unen; con la misma hora de inicio gana la principal y luego el turno más largo. El envío de citas hacia SaludSystem12 (apagado) registra en la agenda principal y rechazaría un turno que solo exista en otra: resolver antes de activarlo.

### D37. Pacientes en el calendario con las citas de SaludSystem12 (2026-12-06)
- **Decisión del usuario:** mostrar nombre, tipo y número de documento, teléfono y convenio de cada cita programada en SaludSystem12.
- Procedimiento nuevo `sp_salutis_citas_paciente` (solo lectura, `05_sp_salutis_citas_paciente.sql`); `salutis_puente` sigue sin leer tablas. Sin él, el conector usa el procedimiento anterior y no envía datos del paciente.
- Los datos se guardan **cifrados** (AES-256-GCM) en `external_busy_slots.patient_sealed` (migración 020), nunca en claro. No se usan para ofrecer horarios ni para asignar.
- Los ve quien tiene `appointments:read` dentro de su alcance; cada consulta con datos queda en la auditoría (`CONSULTAR_PACIENTES_SALUDSYSTEM`, solo el número de citas).
- Interruptor: ajuste `saludsystem_patient_data.enabled` (por defecto encendido). Apagado, el servidor no guarda lo que llegue y el calendario muestra solo el turno.
- Pendiente jurídico: incluir esta copia en la política de tratamiento de datos de la clínica (docs/PRIVACIDAD-Y-RETENCION.md).

## D38 — El público ve citas solo desde una fecha mínima (mayo de 2027)

- **Contexto:** Admisiones tiene la agenda llena hasta ~5-may-2027, pero los turnos definidos sin cita dejaban al formulario ofrecer horas desde diciembre (0 cruces con citas existentes, pero no asignables en la práctica).
- **Decisión:** `settings.booking_window {"minDate":"2027-05-05"}` (migración 021). El formulario, «próximas fechas», las alternativas y el asistente no ofrecen ni aceptan fechas anteriores. El personal NO se ve afectado.
- **Ventana:** `BOOKING_WINDOW_DAYS` pasa de 60 a 365 (un año completo) para alcanzar esa fecha; el calendario del personal copia ahora 365 días.
- **Cambiar o quitar:** `UPDATE settings SET value='{"minDate":"AAAA-MM-DD"}' WHERE key='booking_window';` (o `DELETE` para quitarla). Las pruebas parten sin fecha mínima; ver `34-fecha-minima-publico.test.js`.

## D39 — Cola de salida hacia SaludSystem12 (solo simulación por ahora)

- **Objetivo:** que la cita confirmada por Admisiones pase sola a SaludSystem12. Si el paciente no existe allá, queda pendiente para Admisiones (el procedimiento nunca crea pacientes).
- **Diseño:** el servidor en la nube no toca SQL Server. El conector de la clínica pide `GET /api/connector/outbox`, ejecuta `dbo.sp_salutis_crear_cita` y devuelve `POST /api/connector/outbox/result`. Sin puertos abiertos ni claves de escritura en la nube.
- **Fase actual (migración 022):** ajuste `settings.saludsystem_outbox.mode` = `OFF` (por defecto) o `SIMULAR`. En simulación el conector SIEMPRE usa `@simular=1`; el servidor siempre manda `simular:true` y la API no permite poner `REAL`. El resultado se guarda en `appointments.saludsystem_sim_result/_at` y se ve en `GET /staff/saludsystem/status` (`outbox.simulated`). La cita no cambia de estado.
- **Activar la simulación:** `PUT /api/staff/saludsystem/settings {"outbox":{"mode":"SIMULAR"}}`, tener instalado `01_sp_salutis_crear_cita.sql` y que `salutis_puente` tenga EXECUTE sobre `sp_salutis_crear_cita`; reiniciar el conector para que cargue el código nuevo.
- **Pendiente para el envío REAL:** revisar los resultados simulados con Admisiones, verificar con `06_verificacion_envio.sql` (orden del nombre, estado de canceladas), definir cancelaciones y reprogramaciones (hoy generan tarea manual) y un modo `REAL` explícito, aprobado por la clínica.
