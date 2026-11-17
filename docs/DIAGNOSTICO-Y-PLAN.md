# SALUTIS — Diagnóstico técnico y plan por fases

Clínica Salud Divina de la Costa S.A.S. · Área de Sistemas
Fecha: 2026-11-17 · Base: commit `57d6f77` (rama `salutis/validacion`, sin publicar)
Estado del documento: **propuesta para aprobación**. No se ha iniciado ningún cambio estructural.

> Cómo se hizo: lectura del repositorio completo (backend, frontend, migraciones, pruebas, documentación),
> ejecución de las pruebas (21 unitarias + 41 de integración en verde), recorrido en navegador sobre una base
> local con datos ficticios y revisión de seguridad enfocada del mismo día. No se ejecutaron migraciones fuera
> del entorno local, no se usaron datos reales y no se hizo push ni despliegue.

---

## Parte A — Diagnóstico

### A1. Decisiones de negocio incorporadas (2026-11-17)

| Canal | Regla |
|---|---|
| **Portal web** | El paciente crea una **solicitud** que queda pendiente de revisión; el personal confirma. **No se convierte en agendamiento automático.** |
| **WhatsApp** | El agente **puede confirmar automáticamente** si se cumplen: disponibilidad real, verificación requerida y confirmación expresa del paciente. |
| **Panel** | El personal autorizado gestiona las citas de **todos** los canales. |
| **Común** | Un solo motor de disponibilidad, reservas y persistencia para los tres canales. |
| **Seguridad** | `PORTAL_VERIFICATION=required` es requisito de producción cuando haya proveedor; verificación del teléfono ≠ identidad; CAPTCHA con validación en el servidor; autorización verbal registrable desde el panel con trazabilidad; registros históricos sin evidencia identificados como tales. |

Esto revisa la decisión D5 («el horario pendiente es una preferencia; solo el personal confirma»): sigue vigente para el portal y el panel, y se agrega una vía de **confirmación automática solo para WhatsApp**. Se registrará como D17 cuando se apruebe el plan.

### A2. Arquitectura actual

```
Navegador ── React 18 + Vite 6 (portal del paciente + panel administrativo, una sola SPA)
   │  /api (mismo origen; en desarrollo, proxy de Vite)
   ▼
Express 4 (Node ≥ 22) ── un solo proceso: API + archivos estáticos del build
   │  helmet/CSP · cookie de sesión JWT httpOnly · RBAC por permiso · Zod · límites por IP (en memoria)
   ▼
PostgreSQL (pensado para Supabase; hoy solo local/temporal) ── 20 tablas, RLS activo sin políticas,
   permisos revocados a anon/authenticated: la Data API de Supabase no expone nada; solo el backend accede.
```

- **Tamaño:** backend ≈ 3.700 líneas JS + 595 SQL (5 migraciones); frontend ≈ 4.300 líneas JSX + 476 CSS; pruebas ≈ 1.600 líneas.
- **Módulos del backend:** `auth`, `public` (portal), `catalog` (catálogo y disponibilidad), `appointments` (máquina de estados), `patients`, `patient-links` (enlace privado), `verification` (OTP), `admin` (usuarios, auditoría), `assistant` (reglas de solo lectura), `integrations` (outbox de notificaciones, canales OTP, adaptador manual de SaludSystem12).
- **Un solo proceso**, sin worker en segundo plano, sin tareas programadas, sin caché ni cola externa.
- **Repositorio:** git con remoto en GitHub (`origin`); 6 commits; la rama `salutis/validacion` no se ha publicado.

### A3. Funcionalidades: implementado vs. pendiente

| Área | Implementado y probado | Pendiente |
|---|---|---|
| Portal | Landing, catálogo y sedes leídos de la BD, solicitud en 6 pasos, verificación OTP (sin proveedor), comprobante, consulta de estado, enlace privado para reprogramar/cancelar, aviso de privacidad y términos **en borrador** | Textos legales aprobados, CAPTCHA, vista móvil revisada, proveedor OTP |
| Motor de agenda | Turnos por horario semanal, festivos/ausencias/bloqueos, duración del servicio, ventana de agendamiento, preferencia vs. cita confirmada, validación transaccional al confirmar, índice único de respaldo | Servicio único para los 3 canales (hoy la lógica está en `appointments.service.js`, pensada para portal y panel), canal `WHATSAPP`, confirmación automática, clave de idempotencia por reserva |
| Estados | Pendiente, En gestión, Información solicitada, Confirmada, Reprogramada, Registrada en SaludSystem12, Atendida, Rechazada, Cancelada | **No asistió** (hoy se registra cancelando con motivo) |
| Panel | Tablero, calendario día/semana/mes con filtros, solicitudes, detalle con avisos de conflicto y verificación, pacientes, servicios, sedes, profesionales, disponibilidad, usuarios y roles, auditoría, asistente de solo lectura | Autorización verbal, filtro por canal en el calendario, centro de comunicaciones, ajustes administrables (recordatorios), actualización automática del detalle |
| Comunicaciones | Registro de eventos en `notification_outbox` (estado `SIN_CANAL`, nada se envía) | Todo el centro multicanal (ver A7 y Fase 4) |
| WhatsApp / IA | — | Webhook, mensajes, plantillas, agente, transferencia a asesor |
| SaludSystem12 | Registro manual asistido con constancia | Integración real (depende de INFOTEC) |

### A4. Estado real de backend y frontend

**Backend — sólido para su alcance.** Capas claras (rutas → servicios → SQL parametrizado), validación Zod en todas las entradas, transacciones donde importan, auditoría en cada acción, errores sin detalles internos. Puntos débiles:
- `appointments.service.js` (≈ 700 líneas) concentra creación, transiciones, reprogramación y consultas: hay que separar el **motor de reservas** antes de sumar WhatsApp.
- Los límites por IP viven **en memoria**: no sirven con más de una instancia ni sobreviven un reinicio.
- Registros solo por consola; sin registros estructurados, sin trazas, sin alertas.
- El ejecutor de migraciones registra nombres de archivo pero **no sumas de verificación**: un archivo ya aplicado que se edite no se detecta.

**Frontend — funcional y coherente, con deuda de mantenimiento.**
- Componentes grandes: `Booking.jsx` (608 líneas), `RequestDetail.jsx` (491).
- Sin linter, sin formateador, sin pruebas de interfaz.
- Una sola hoja de estilos de 476 líneas, con tokens de color propios.
- Observaciones del recorrido: textos cortados en el calendario semanal; el panel lateral no se refresca solo; vista móvil sin revisar en un dispositivo real.

### A5. Modelo de datos y migraciones

| Migración | Contenido |
|---|---|
| 001 | Roles, permisos, usuarios, especialidades (catálogo de servicios), profesionales, horarios, pacientes, citas, historial, auditoría, outbox; RLS y revocación |
| 002 | Enlaces privados del paciente (solo hash del token) |
| 003 | Rediseño SALUTIS: sedes y horario de sede, servicios/sedes por profesional, excepciones de agenda, consentimientos separados, estados nuevos, matriz de permisos |
| 004 | Horario pendiente = preferencia (índice único solo para citas confirmadas), historial y auditoría de solo inserción, versión de sesión |
| 005 | Verificación OTP, nivel de verificación por solicitud, teléfono confirmado del paciente, autorización con evidencia obligatoria en el portal |

Observaciones:
- Nombres heredados: la tabla `specialties` es el catálogo de servicios, y la ruta del panel es `/admisiones`. Están documentados en D3; no conviene renombrarlos ahora.
- `notification_outbox` no sirve como base del centro de comunicaciones:
  - exige una cita (no admite mensajes sueltos);
  - no tiene destinatario ni plantilla;
  - no tiene clave de idempotencia, intentos ni respuesta del proveedor.
- No hay **política de retención** implementada. El borrado está bloqueado por diseño en las tablas históricas; la depuración tendrá que ser un procedimiento aprobado y auditado.
- La 005 se editó después de aplicarse a la base local de desarrollo. No afecta a ningún entorno compartido, pero muestra por qué el ejecutor necesita sumas de verificación.

### A6. Integridad de las reglas de agendamiento

| Regla del plan | Estado | Evidencia |
|---|---|---|
| Disponibilidad real (horario, festivos, ausencias, bloqueos, duración) | ✅ | `slots.js` (puro, 13 pruebas unitarias) + `availability.service.js` |
| Validar profesional, servicio, sede y horario | ✅ | `reserveSlot` y `validateForConfirmation` |
| Evitar superposición | ✅ | Bloqueo de fila del profesional (`FOR UPDATE`) + choque por rango + índice único parcial |
| Revalidar al confirmar | ✅ | Prueba de 3 confirmaciones simultáneas → solo 1 |
| Sin bloqueos por consultas o solicitudes no confirmadas | ✅ | Regla D5 (004) |
| Canal de origen e identificador único | ✅ | `channel` + código `SOL-000000` |
| Trazabilidad | ✅ | Historial de solo inserción + auditoría |
| Mismo motor para portal, WhatsApp y panel | 🔶 | Portal y panel sí; WhatsApp no existe |
| Confirmación automática transaccional | 🔶 | La lógica existe (el personal crea y confirma en un paso); falta exponerla como operación del motor con idempotencia |
| Ofrecer alternativas ante conflicto | ⬜ | Hoy se responde 409 con mensaje; falta la búsqueda de horarios cercanos |

**Conclusión:** el núcleo de reglas está bien resuelto y probado; lo que falta es **empaquetarlo** como motor común antes de conectar un canal automático.

### A7. Seguridad, autenticación, RLS y permisos

Resumen de la revisión enfocada (detalle en `SEGUIMIENTO.md`):

- ✅ **Sesiones:** bcrypt; JWT con algoritmo fijo; cookie `httpOnly` + `SameSite=Strict`. Al cerrar sesión o cambiar la contraseña, se invalidan las sesiones abiertas. Los permisos se recargan en cada petición.
- ✅ **Acceso a los datos:** permiso verificado en cada ruta; el profesional solo ve su propia agenda; RLS activo en las 20 tablas, con permisos revocados a los roles públicos.
- ✅ **Endurecimiento web:** CSP estricta; CSRF mitigado; validación en todas las entradas.
- ✅ **Suplantación:** hallazgo cerrado con OTP y cupos separados (D16).
- ⚠️ **Pendientes antes de producción:**
  - **Configuración:** `TRUST_PROXY` según el proxy real; `PORTAL_VERIFICATION=required`; `DB_SSL_CA` (ya exigido en producción).
  - **Robustez:** límites por IP compartidos entre instancias.
  - **Controles que faltan:** CAPTCHA; doble factor para el personal; bloqueo de cuenta por intentos fallidos.
  - **Dependencias:** actualizar `zod` (v4) y `react-router` (v7).
  - **Diseño:** excepción de Impeccable demasiado amplia (`"*"` en `styles.css`, oculta también el acento del menú).
  - **Verificación externa:** auditoría completa y pentest externo.
- ⚠️ **Nuevas superficies que traerá el plan:**
  - **Webhooks:** de Meta, Twilio y Resend, cada uno con su firma. Ojo: hoy el servidor exige JSON en toda mutación y Twilio envía formularios; además, validar la firma de Meta requiere el cuerpo crudo.
  - **Secretos de terceros:** credenciales de proveedores y de OpenAI.
  - **Riesgos del agente de IA:** inyección de instrucciones desde los mensajes, fuga de datos de terceros por conversación, costos sin tope.

### A8. Integraciones externas

| Integración | Estado real |
|---|---|
| Supabase exclusivo de SALUTIS | **No existe.** El `server/.env` local apunta a un proyecto antiguo inexistente (no se usa ni se publica) |
| WhatsApp Cloud API | Adaptador OTP escrito, **sin probar**; nada más |
| Twilio (SMS) | Adaptador OTP escrito, **sin probar**; viabilidad y costo en Colombia sin validar |
| Resend (correo) | Nada |
| OpenAI | Nada |
| CAPTCHA | Nada |
| SaludSystem12 / Infotec | Manual asistido; no se conoce mecanismo oficial |

### A9. Calidad de las pruebas

**Fortalezas:**
- 41 pruebas de integración contra **PostgreSQL real** (temporal, herméticas, sin datos precargados), que cubren:
  - concurrencia;
  - permisos por rol;
  - suplantación y OTP;
  - trazabilidad de solo inserción;
  - sesiones.
- 21 unitarias del cálculo de turnos y de la máquina de estados.

**Vacíos:**
- Sin pruebas de interfaz ni de extremo a extremo (el recorrido se hizo a mano).
- Sin pruebas de carga ni de accesibilidad automatizadas.
- Sin integración continua: nadie corre las pruebas en cada cambio.
- Los adaptadores de proveedores no tienen pruebas de contrato.
- `embedded-postgres` es una versión beta (aceptable solo para pruebas).

### A10. Deuda técnica (priorizada)

1. **Motor de reservas mezclado** con la máquina de estados (bloquea WhatsApp limpio).
2. **Outbox** sin el diseño de una cola de comunicaciones (bloquea el centro multicanal).
3. **Límites por IP en memoria** (bloquea escalar a más de una instancia).
4. **Sin CI, linter ni pruebas de interfaz.**
5. **Dependencias con alertas:** `zod` 3 y `react-router` 6.
6. **Ejecutor de migraciones** sin sumas de verificación ni migraciones de reversa.
7. **Componentes grandes** en el frontend y una sola hoja de estilos.
8. **Observabilidad:** solo registros por consola.
9. **Excepción de Impeccable** demasiado amplia.

### A11. Problemas de UX/UI

- **Vista móvil:** sin revisar en un dispositivo real. Es lo más importante del portal, porque el paciente llegará desde el celular y desde WhatsApp.
- **Calendario:** textos cortados en la vista semanal; falta un filtro por canal (lo pide el plan).
- **Detalle de la solicitud:** no se actualiza solo cuando otro usuario o el paciente la cambian.
- **Formulario del portal:** ahora tiene 6 pasos. Conviene evaluar si la verificación debe ir integrada al paso 1 cuando sea obligatoria.
- **Textos legales:** en borrador visible. Correcto para pruebas; bloquea producción.
- **Logo:** paleta sin calibrar contra el logo oficial, y falta una versión del logo para fondo oscuro (pie de página).

### A12. Riesgos de despliegue

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Sin Supabase exclusivo | No hay entorno compartido; nada probado fuera de local | Fase 1 |
| `TRUST_PROXY` mal configurado | Bloqueo del personal o límites evadibles | Fijar los saltos de proxy reales y probarlo en staging |
| Plataforma sin proceso persistente (p. ej., funciones serverless) | Límites en memoria inútiles, sin worker para la cola ni los recordatorios | Elegir hosting con proceso continuo, o mover límites y cola a la BD |
| Región de la base fuera de Colombia | Transferencia internacional de datos personales | Decisión jurídica antes de crear el proyecto |
| Aprobaciones de Meta (verificación de empresa, plantillas) | Semanas de espera | Iniciar trámites ya (no dependen del código) |
| Textos legales sin aprobar | No se puede operar con pacientes reales | Área jurídica en paralelo |
| Sin copias de seguridad probadas | Pérdida de datos | PITR/backups de Supabase y simulacro de restauración |
| Costos de terceros sin tope | Gasto inesperado (OpenAI, SMS) | Límites de gasto en cada proveedor y alertas |

---

## Parte B — Plan por fases

Principio: **cada fase deja la plataforma ejecutable, probada y documentada**. Nada se marca terminado sin pruebas. Las fases 0 y 1 pueden avanzar en paralelo; los trámites externos (Meta, Twilio, dominio, jurídico) se inician **desde ya** porque tardan más que el código.

### Fase 0 — Cierre de seguridad y deuda bloqueante (sin dependencias externas)

**Entregables**
- **Autorización verbal desde el panel:**
  - acción explícita: quién la registró, cuándo, versión del texto, canal «verbal» y nota obligatoria;
  - solo para el paciente de la solicitud;
  - nunca se marca como verificada por código;
  - permiso propio y auditoría.
- **CAPTCHA con validación en el servidor:**
  - capa de proveedor intercambiable; propuesta: Cloudflare Turnstile, sin rastreo publicitario;
  - modo `off` en desarrollo y pruebas, `required` en producción;
  - se aplica al envío de solicitud y a la solicitud de código.
- **Estado «No asistió»** (`NO_ASISTIO`), con transición desde confirmada, permiso y pruebas.
- **Límites por IP persistentes** (en PostgreSQL), válidos con varias instancias.
- **Ejecutor de migraciones con sumas de verificación:** falla si se edita una migración ya aplicada.
- **Actualizaciones de dependencias**, con las pruebas en verde: `zod` 4 y `react-router` 7.
- **Calidad básica:** linter + formateador, y CI en GitHub Actions (pruebas + build en cada cambio; sin despliegue).
- **Excepción de Impeccable:** acotada a `.timeline`. Arreglos de UX menores: calendario y refresco del detalle.

**Criterios de aceptación**
- Pruebas nuevas para la autorización verbal (incluye: no se puede atribuir sin nota; queda separada de la evidencia OTP).
- CAPTCHA: se rechaza un token inválido o reutilizado, y el servidor valida aunque el frontend se salte el paso.
- No asistió; límites compartidos.
- CI en verde.

**Riesgo:** bajo. Las actualizaciones mayores pueden romper validaciones; se mitiga con las pruebas existentes.

### Fase 1 — Infraestructura exclusiva y entorno de pruebas (staging)

**Entregables**
- **Proyecto Supabase exclusivo de SALUTIS**, sin relación con CoreFlow ni SIZO:
  - región decidida con el área jurídica;
  - copias de seguridad/PITR y un simulacro de restauración;
  - certificado CA en `DB_SSL_CA`;
  - migraciones 001–005 aplicadas a **staging** (nunca a producción en esta fase).
- **Entornos y hosting:**
  - entornos separados (desarrollo / staging / producción) con secretos fuera del repositorio;
  - hosting de la API con proceso continuo; propuesta a decidir entre una plataforma de contenedores o Vercel con límites y cola en la BD;
  - dominio y HTTPS.
- **`TRUST_PROXY`:** fijado al número real de saltos y verificado con una prueba que comprueba la IP que ve el servidor.
- **Observabilidad:** registros estructurados (sin datos personales), alertas de errores y monitoreo de salud.
- **Staging con datos ficticios.**

**Dependencias:** Sistemas (cuenta Supabase, hosting, dominio y DNS), área jurídica (región y transferencia internacional).

**Criterios de aceptación**
- Las 62+ pruebas pasan contra la base de staging (`TEST_DATABASE_URL`, desechable).
- Recorrido en navegador completo en staging.
- El servidor registra la IP real del cliente.
- Una restauración de backup probada.

**Riesgo:** medio (decisiones de terceros y región).

### Fase 2 — Motor central de agendamiento

**Entregables**
- Módulo `booking` con tres operaciones sobre la misma transacción, reglas y persistencia:
  - `solicitar()`: portal → PENDIENTE (comportamiento actual, **sin cambios** para el paciente);
  - `crearPorPersonal()`: panel (actual);
  - `reservarYConfirmar()`: WhatsApp → CONFIRMADA solo si hay disponibilidad revalidada con bloqueo, verificación requerida y confirmación expresa registrada.
- **Clave de idempotencia por reserva:** un reintento de red no crea dos citas.
- **Canal `WHATSAPP`** y origen registrado; evidencia de la confirmación expresa (mensaje y fecha).
- **Búsqueda de alternativas** ante conflicto: los N horarios libres más cercanos, para ofrecerlos al paciente.

**Criterios de aceptación**
- Concurrencia **entre canales**: WhatsApp y el personal confirman el mismo turno a la vez → solo uno.
- Reintento con la misma clave → la misma cita.
- Sin confirmación expresa → no se reserva.
- El portal sigue creando solo solicitudes pendientes (prueba explícita).

**Riesgo:** medio; se mitiga con las pruebas actuales de concurrencia.

### Fase 3 — Comunicaciones: modelo, cola y proveedores

**Entregables**
- **Modelo de datos:**
  - tablas `communications` (canal, destinatario, plantilla, paciente/cita opcionales, estado `PENDIENTE → PROCESANDO → ENVIADO → ENTREGADO` / `FALLIDO` / `REINTENTO`, clave de idempotencia, intentos, respuesta y error del proveedor, usuario que envió), `message_templates` (versionadas, por canal) y `contact_preferences` (consentimiento y canal preferido);
  - migración del `notification_outbox` actual.
- **Worker** de envío con reintentos y espera progresiva.
- **Webhooks de estado** (Meta, Twilio, Resend), cada uno con validación de firma y cuerpo crudo, exentos del filtro «solo JSON» únicamente en su ruta.
- **Proveedores:**
  - **Resend:** dominio institucional verificado (SPF, DKIM, DMARC) y remitente institucional;
  - **Twilio:** solo si se confirma la viabilidad y el costo en Colombia;
  - **WhatsApp:** plantillas de utilidad y autenticación aprobadas.
- **OTP con proveedor real** y luego `PORTAL_VERIFICATION=required` en producción.
- **Recordatorios** con tiempos administrables desde el panel.

**Criterios de aceptación**
- Nada se marca enviado sin aceptación del proveedor.
- Webhook con firma inválida → rechazado.
- Clave repetida → sin duplicado.
- Fallo del proveedor → reintento y luego `FALLIDO` visible.
- Sin consentimiento de contacto → no se envía.

**Dependencias:** cuentas de Resend, Twilio y Meta; DNS del dominio.

### Fase 4 — Centro de comunicaciones (panel)

**Entregables**
- Módulo en el panel:
  - envío individual y por cita;
  - plantillas institucionales;
  - historial por paciente y por cita;
  - filtros por canal, paciente, fecha y estado;
  - quién envió, cuándo, respuesta del proveedor, errores y reintentos.
- Permisos nuevos (`communications:read`, `communications:send`) y auditoría.

**Criterios de aceptación**
- Pruebas de permisos por rol.
- Envío y estado de entrega visibles de punta a punta en staging con números y correos del equipo.

### Fase 5 — WhatsApp Business Cloud API (sin IA)

**Entregables**
- Webhook de entrada (verificación del token de suscripción, firma `X-Hub-Signature-256`), almacenamiento de mensajes y control de la ventana de 24 horas.
- Bandeja de conversaciones en el panel para atención humana (transferencia a asesor).
- Opt-in y opt-out.

**Criterio:** conversación de prueba completa atendida por una persona desde el panel.

**Por qué antes del agente:** el agente necesita la transferencia a humano, y el canal debe funcionar y estar auditado sin IA.

### Fase 6 — Agente autónomo de WhatsApp (OpenAI API)

**Entregables**
- **Herramientas:** `consultar_servicios`, `consultar_sedes`, `consultar_profesionales`, `consultar_disponibilidad`, `verificar_identidad`, `consultar_paciente`, `crear_paciente`, `crear_reserva`, `consultar_cita`, `reprogramar_cita`, `cancelar_cita`, `enviar_comprobante`, `transferir_a_asesor`.
  - Cada una llama al **mismo motor** (Fase 2) con un usuario de sistema «agente» de permisos mínimos.
  - Ninguna puede tocar configuración, precios, permisos ni datos clínicos.
- **Identificación:**
  - el número de WhatsApp demuestra control del teléfono, **no la identidad**;
  - el agente solo actúa sobre citas de un documento cuyo teléfono confirmado coincide con el del chat;
  - en otro caso, transfiere a un asesor;
  - la autorización de datos se toma en el chat con texto versionado y queda registrada con evidencia del canal.
- **Confirmación:**
  - resumen (fecha, hora, sede, profesional, servicio) y confirmación expresa antes de `crear_reserva`;
  - el mensaje «cita confirmada» se genera **desde la respuesta exitosa del backend**, nunca como texto libre del modelo.
- **Memoria conversacional:** separada de cualquier dato clínico, con retención definida y depuración auditada.
- **Defensas:** contra la inyección de instrucciones (las herramientas validan todo en el servidor).
- **Límites:** por conversación y tope de gasto.
- **Evaluación:** banco de conversaciones de prueba que incluye intentos de suplantación y de manipulación.
- **Activación gradual:** bandera de activación; piloto con teléfonos del equipo.

**Criterios de aceptación**
- 0 confirmaciones afirmadas sin cita persistida en el banco de pruebas.
- Suplantación → transferencia a asesor.
- Conflicto de horario → alternativas.

**Dependencias:**
- Cuenta de OpenAI con límites de gasto.
- Revisión de los términos de uso y retención de datos del proveedor por el área jurídica.
- Fases 2, 3 y 5.

**Riesgo:** el más alto del plan. Por eso va al final y detrás de una bandera.

### Fase 7 — Pruebas funcionales y de seguridad integrales

**Entregables**
- Pruebas de extremo a extremo automatizadas (Playwright) sobre staging, para portal, panel y WhatsApp simulado **solo en pruebas**.
- Prueba de carga del motor de reservas.
- Revisión de accesibilidad y revisión móvil en dispositivos reales.
- Auditoría de seguridad completa (`security-audit` en modo completo, con confirmación) y pentest externo recomendado.
- Revisión jurídica final de textos, retención y Registro Nacional de Bases de Datos (si aplica).

**Criterio:** cero hallazgos altos abiertos; los medios con plan aceptado.

### Fase 8 — Despliegue controlado

**Pasos**
1. Producción con datos institucionales reales del catálogo y **sin pacientes**: lista de verificación de salida y plan de reversa.
2. Piloto interno con el personal.
3. Piloto del portal en una sede, con OTP obligatorio y CAPTCHA activos.
4. Piloto del agente de WhatsApp con un grupo limitado.
5. Ampliación.

Cada paso requiere **tu autorización explícita**, con monitoreo y criterios de reversa definidos de antemano.

### Fase 9 — Integración futura con SaludSystem12 e Infotec

**Entregables**
- Solicitud formal a INFOTEC:
  - mecanismo oficial (API, servicios web, archivo, HL7/FHIR);
  - ambiente de pruebas y homologación de códigos;
  - seguridad y SLA.
- Con esa respuesta: diseño del adaptador sobre la interfaz existente (`saludsystem12.adapter.js`).

**Hasta entonces** se mantiene el registro manual asistido. No se asume ninguna API.

### Mapa de dependencias

```
Fase 0 ─┐
        ├─► Fase 2 ─► Fase 3 ─► Fase 4
Fase 1 ─┘              │
                       └─► Fase 5 ─► Fase 6 ─► Fase 7 ─► Fase 8
Trámites externos (Meta, Twilio, dominio, jurídico, INFOTEC): iniciar ya, en paralelo ──► Fases 3, 5, 6, 8, 9
```

---

## Parte C — Recomendación técnica

1. **Implementar primero la Fase 0 completa**: autorización verbal, CAPTCHA en el servidor, «No asistió», límites persistentes, CI y actualizaciones con alertas. No depende de nadie externo y cierra los huecos de seguridad que quedan en lo que ya existe.
2. **Al mismo tiempo, arrancar la Fase 1** apenas Sistemas cree el proyecto Supabase exclusivo: sin un staging real no se debe conectar ningún proveedor.
3. **Después, la Fase 2 (motor común) antes que cualquier integración**: es el requisito para que WhatsApp confirme de forma segura, y se puede probar sin proveedores.
4. **El agente de IA al final**: es lo más vistoso y lo más riesgoso. Depende del motor, de la cola de comunicaciones y de la atención humana.

**Dependencias externas que conviene gestionar desde ya (por tiempo de aprobación):**

| Dependencia | Responsable sugerido | Para qué fase | Nota |
|---|---|---|---|
| Proyecto Supabase exclusivo + región aprobada | Sistemas + Jurídica | 1 | Bloquea todo lo demás |
| Hosting de la API y dominio institucional (DNS) | Sistemas | 1, 3 | El dominio también se necesita para Resend |
| Meta Business verificada, cuenta de WhatsApp Business y número | Comunicaciones / Gerencia | 3, 5, 6 | La verificación y las plantillas toman tiempo |
| Plantillas de WhatsApp (autenticación OTP, utilidad) | Comunicaciones | 3 | Requieren aprobación de Meta |
| Twilio: viabilidad y costo del SMS en Colombia | Sistemas | 3 | Decidir si se usa o solo WhatsApp |
| Resend con dominio verificado (SPF, DKIM, DMARC) | Sistemas | 3 | — |
| CAPTCHA (p. ej., Cloudflare Turnstile): claves | Sistemas | 0 | Gratuito en el plan básico; confirmar condiciones |
| OpenAI: organización, clave, tope de gasto y revisión de términos y retención de datos | Gerencia + Jurídica | 6 | Datos personales de pacientes pasarían por el proveedor |
| Textos legales, política de retención, Registro Nacional de Bases de Datos | Jurídica | 7, 8 | Bloquea operar con pacientes reales |
| Mecanismo oficial de integración | INFOTEC | 9 | Solicitar ya; no bloquea las demás fases |

Los costos de cada proveedor cambian con frecuencia y dependen del volumen. Se cotizarán con cada proveedor al abrir la cuenta y se documentarán antes de activar cada fase. Este documento no incluye cifras inventadas.
