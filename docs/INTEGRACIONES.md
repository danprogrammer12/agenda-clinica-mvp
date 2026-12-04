# SALUTIS — Integraciones con proveedores

Última actualización: 2026-11-17. Este documento es la fuente de verdad sobre **qué está conectado y qué no**.

## Cómo leer el estado

Cada integración pasa por cuatro estados, en este orden. **Nunca se salta uno.**

| Estado | Significa | Cómo se demuestra |
|---|---|---|
| **1. Implementada** | El código existe y cumple la documentación pública del proveedor | Pruebas automáticas contra un servidor **simulado** (qué enviamos, cómo interpretamos las respuestas) |
| **2. Configurada** | Hay cuenta y credenciales cargadas en el entorno | `npm run probe:providers` (solo lectura, no envía nada) |
| **3. Conexión probada** | Se envió y se recibió algo **real** de punta a punta en staging, con datos ficticios | Evidencia anotada abajo (fecha, quién, resultado) |
| **4. Operativa** | Se usa en producción, con autorización institucional | Despliegue autorizado |

Los servidores simulados verifican nuestro código, **no** que el proveedor se comporte como creemos. Hasta el estado 3, la
integración **no se considera funcional**.

### Resumen (2026-11-17)

| Integración | Implementada | Configurada | Conexión probada | Operativa |
|---|:-:|:-:|:-:|:-:|
| WhatsApp Cloud API (mensajes de plantilla y código OTP) | ✅ | ⬜ | ⬜ | ⬜ |
| WhatsApp: webhook de estados y mensajes entrantes | ✅ | ⬜ | ⬜ | ⬜ |
| Twilio SMS (mensajes y código OTP) | ✅ | ⬜ | ⬜ | ⬜ |
| Twilio: webhook de estados | ✅ | ⬜ | ⬜ | ⬜ |
| Resend (correo) | ✅ | ⬜ | ⬜ | ⬜ |
| Resend: webhook de estados | ✅ | ⬜ | ⬜ | ⬜ |
| Cloudflare Turnstile (CAPTCHA) | ✅ | ⬜ | ⬜ | ⬜ |
| Supabase exclusivo de SALUTIS | ✅ (scripts, rol, RLS, migraciones) | ⬜ | ⬜ | ⬜ |
| OpenAI (agente; activación en SEGUIMIENTO, fase 6) | ✅ (apagado; servidor simulado) | ⬜ | ⬜ | ⬜ |
| WhatsApp: conversaciones con atención humana | ✅ (bandeja, menú, BAJA/ALTA; servidor simulado) | ⬜ | ⬜ | ⬜ |
| SaludSystem12 / Infotec | ⬜ (fase 9; hoy registro manual) | ⬜ | ⬜ | ⬜ |

## Cómo funcionan las comunicaciones

```
Evento de una cita ─► cola (communications) ─► procesador ─► proveedor ─► webhook ─► ENTREGADO / FALLIDO
(confirmar, cancelar…)   PENDIENTE / SIN_CANAL     reintentos      acepta o      firma       (estado real)
                         / OMITIDO (con motivo)    con espera      rechaza       validada
```

- Los mensajes se crean **en la misma transacción** que el cambio de estado de la cita.
- **Estados:** `PENDIENTE` → `PROCESANDO` → `ENVIADO` (el proveedor lo aceptó) → `ENTREGADO` (el proveedor lo confirmó). Fallos:
  `REINTENTO` (temporal, con espera de 1, 2, 4… min, tope 6 h) y `FALLIDO` (definitivo o intentos agotados).
  `SIN_CANAL` (no hay credenciales) y `OMITIDO` (no corresponde enviarlo: sin destinatario, sin autorización de contacto,
  sin plantilla o con baja; siempre con el motivo). **Nada se marca enviado sin la aceptación del proveedor.**
- **Autorización:** se envía solo si la última decisión del paciente sobre «contacto» fue autorizar, y se vuelve a comprobar
  al enviar. Una solicitud sin verificar nunca genera mensajes (el teléfono puede no ser del paciente).
- **Contenido mínimo:** código de la solicitud, fecha, hora y sede. Sin nombre, documento ni datos clínicos.
- **Duplicados:** clave de idempotencia por evento + cita + canal; Resend además recibe la suya.
- **Limitación conocida:** si el proceso muere después de que Meta o Twilio aceptan el mensaje y antes de guardarlo, el
  reintento puede enviarlo dos veces (estos proveedores no ofrecen clave de idempotencia).
- **Procesador:** `npm run worker` (recomendado como proceso aparte) o `WORKER_INPROCESS=true` dentro de la API. Es seguro con
  varias instancias.
- **Recordatorios:** a las horas configuradas (por defecto 24 h y 2 h antes), solo citas confirmadas, no en horas de silencio
  (por defecto 21:00–07:00), una vez por cita y horario.

## Procedimiento de activación (igual para los tres proveedores)

1. Crear la cuenta y guardar las credenciales en el gestor de secretos de la Clínica (nunca en el repositorio ni en chats).
2. Cargarlas como variables de entorno de **staging** (tabla de cada proveedor).
3. `npm --prefix server run probe:providers` → debe mostrar ✔ para el proveedor (solo lectura; no envía nada).
4. Configurar el webhook en el proveedor y comprobar que responde.
5. **Prueba controlada con datos ficticios:** crear una solicitud con un teléfono o correo del equipo, aceptando el contacto;
   confirmar la cita desde el panel; comprobar en el detalle de la cita `ENVIADO` y luego `ENTREGADO`; provocar un fallo
   (número inválido) y comprobar `FALLIDO` con su motivo.
6. Anotar la evidencia en la sección «Registro de pruebas reales» de este documento (fecha, persona, resultado).
7. Repetir en producción solo con autorización institucional y `npm run check:prod` sin bloqueantes.

---

## 1. WhatsApp Business Platform — Cloud API (Meta)

| | |
|---|---|
| **Cuenta requerida** | Meta Business verificada, cuenta de WhatsApp Business (WABA) y un número de teléfono dedicado |
| **Servicio** | Plantillas aprobadas (código OTP, notificaciones) y, en la fase 5, conversaciones |
| **Credenciales** | Token de acceso permanente (usuario del sistema), id del número, secreto de la app, token de suscripción del webhook |
| **Variables** | `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_OTP_TEMPLATE`, `WHATSAPP_TEMPLATE_LANG` (es), `WHATSAPP_API_VERSION`, `WHATSAPP_OTP_TEMPLATE_BUTTON`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` |
| **Webhook** | `GET/POST {PUBLIC_BASE_URL}/api/webhooks/meta`. Suscribir el campo `messages`. Verificación: `WHATSAPP_VERIFY_TOKEN`. Firma: cabecera `X-Hub-Signature-256` con `WHATSAPP_APP_SECRET` |
| **Permisos del token** | `whatsapp_business_messaging` y `whatsapp_business_management` (verificar los nombres vigentes en la documentación de Meta) |
| **Plantillas** | Una de **autenticación** (código OTP) y una por evento (`SOLICITUD_RECIBIDA`, `CITA_CONFIRMADA`, `CITA_REPROGRAMADA`, `CITA_CANCELADA`, `SOLICITUD_RECHAZADA`, `INFORMACION_SOLICITADA`, `RECORDATORIO`), con los textos de `message_templates` y variables `{{1}}…` en el orden de la columna `variables`. Tras la aprobación de Meta, registrar el **nombre aprobado** y marcarla aprobada (centro de comunicaciones, fase 4; hasta entonces, SQL). Sin aprobación el mensaje queda `FALLIDO` sin llamar a Meta |
| **Costos a verificar** | Tarifa vigente por categoría de mensaje (autenticación, utilidad…) y país (Colombia); límites de mensajes por número |
| **Prueba de conexión** | `npm run probe:providers` (consulta el número; no envía) |
| **Estado real** | Implementada y probada contra servidor simulado. **Sin cuenta, sin credenciales, sin conexión probada** |

## 2. Twilio — SMS

| | |
|---|---|
| **Cuenta requerida** | Cuenta de Twilio y un remitente habilitado para Colombia (número o servicio de mensajería) |
| **Servicio** | SMS: código OTP y notificaciones |
| **Credenciales** | Account SID, Auth Token, remitente (`From`) o Messaging Service SID |
| **Variables** | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` o `TWILIO_MESSAGING_SERVICE_SID`, `PUBLIC_BASE_URL` |
| **Webhook** | `POST {PUBLIC_BASE_URL}/api/webhooks/twilio` (formulario). Cada SMS lleva `StatusCallback` con esa URL; para las respuestas, configurarla también en el número. Firma: `X-Twilio-Signature` calculada sobre la URL **exacta** y los parámetros, con el Auth Token → `PUBLIC_BASE_URL` debe coincidir con la URL pública real |
| **Permisos** | Credenciales de la cuenta (preferible una clave API restringida cuando se adapte el cliente) |
| **Costos a verificar** | **Antes de activar:** si Twilio entrega SMS a operadores de Colombia con el remitente disponible, la tarifa por mensaje, y si hace falta registro del remitente. Si no es viable o es costoso, el código funciona solo con WhatsApp |
| **Prueba de conexión** | `npm run probe:providers` (consulta la cuenta; no envía) |
| **Estado real** | Implementada y probada contra servidor simulado. **Sin cuenta, sin credenciales, sin conexión probada. Viabilidad en Colombia sin validar** |

## 3. Resend — correo electrónico

| | |
|---|---|
| **Cuenta requerida** | Cuenta de Resend y un **dominio institucional verificado** (SPF, DKIM y, recomendado, DMARC) |
| **Servicio** | Correos transaccionales (confirmaciones, cambios, recordatorios) |
| **Credenciales** | Clave de API (acceso completo para poder consultar el dominio en `probe`; de solo envío basta para enviar) y el secreto del webhook |
| **Variables** | `RESEND_API_KEY`, `RESEND_FROM` (p. ej. `Clínica Salud Divina <citas@dominio>`), `RESEND_WEBHOOK_SECRET` (`whsec_…`) |
| **Webhook** | `POST {PUBLIC_BASE_URL}/api/webhooks/resend`. Eventos: `email.sent`, `email.delivered`, `email.bounced`, `email.complained` (y opcional `email.opened`). Firma Svix: cabeceras `svix-id`, `svix-timestamp`, `svix-signature`; se rechaza lo de hace más de 5 minutos. Una queja da de baja al destinatario |
| **Costos a verificar** | Plan, cuota mensual y límite diario de envíos |
| **Prueba de conexión** | `npm run probe:providers` (lista dominios y revisa que el del remitente esté verificado; no envía) |
| **Estado real** | Implementada y probada contra servidor simulado. **Sin cuenta, sin dominio, sin conexión probada** |

## 4. Cloudflare Turnstile — CAPTCHA

| | |
|---|---|
| **Cuenta requerida** | Cuenta de Cloudflare (el servicio Turnstile no exige usar su CDN) |
| **Credenciales** | Clave del sitio (pública) y clave secreta |
| **Variables** | `CAPTCHA_MODE=required`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` |
| **Dominios** | Registrar los dominios del portal en el widget; la CSP ya permite `challenges.cloudflare.com` cuando está activo |
| **Prueba** | Con las claves de prueba que publica Cloudflare para desarrollo (verificar en su documentación) y luego con las reales en staging |
| **Estado real** | Implementado: el servidor valida cada ficha con Cloudflare (falla cerrado); probado con un validador en memoria. **Sin claves, sin conexión probada** |

## 5. Supabase exclusivo de SALUTIS

Ver `docs/DESPLIEGUE.md`. **Decisión pendiente:** región (aprobación jurídica). Credenciales: URL del dueño (`DATABASE_ADMIN_URL`),
certificado CA (`DB_SSL_CA`), contraseña del rol `salutis_app` (`APP_DB_PASSWORD`, solo al crearlo). Estado: scripts y RLS probados
en PostgreSQL local; **sin proyecto creado**.

## 6. OpenAI (fase 6, implementado y apagado) y SaludSystem12 / Infotec (fase 9, pendiente)

OpenAI: variables en la tabla de arriba y activación en `SEGUIMIENTO.md` (fase 6). SaludSystem12 / Infotec: pendiente; no se asumen endpoints ni capacidades.

---

## Variables de entorno de Meta y OpenAI (referencia)

Todas van en `server/.env` (ignorado por git) o en el gestor de secretos del hosting; nunca en el código. Ninguna tiene un valor real en el repositorio.

| Variable | Proveedor | Para qué sirve | Obligatoria para |
|---|---|---|---|
| `WHATSAPP_ACCESS_TOKEN` | Meta | Token de acceso (usuario del sistema, permanente) para enviar mensajes | Enviar |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta | Número desde el que se envía | Enviar |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | Meta | Cuenta de WhatsApp Business (WABA): plantillas y números. El código actual no la usa para enviar; queda registrada para administrar plantillas | Gestionar plantillas |
| `WHATSAPP_APP_SECRET` | Meta | Firma `X-Hub-Signature-256` de los webhooks (sin ella se rechazan) | Recibir |
| `WHATSAPP_VERIFY_TOKEN` | Meta | Verificación de la suscripción del webhook (`hub.verify_token`) | Recibir |
| `WHATSAPP_API_VERSION`, `META_GRAPH_BASE` | Meta | Versión de la API y URL base (por defecto v21.0 y graph.facebook.com) | — |
| `WHATSAPP_OTP_TEMPLATE`, `WHATSAPP_TEMPLATE_LANG`, `WHATSAPP_OTP_TEMPLATE_BUTTON` | Meta | Plantilla de autenticación aprobada para el código de verificación | Verificar teléfono |
| `PUBLIC_BASE_URL` | — | URL pública HTTPS de la API (el webhook de Meta apunta a `/api/webhooks/meta`) | Recibir |
| `AGENT_ENABLED` | — | Bandera del agente (por defecto apagado) | Agente |
| `OPENAI_API_KEY` | OpenAI | Clave de la API (cuenta con límite de gasto) | Agente |
| `OPENAI_MODEL` | OpenAI | Modelo; **sin valor por defecto**: lo elige la Clínica | Agente |
| `OPENAI_BASE_URL` | OpenAI | URL base (por defecto la oficial; las pruebas usan un servidor simulado) | — |
| `AGENT_PILOT_PHONES` | — | Teléfonos (E.164) que atiende el agente. **En producción es obligatorio**: sin lista el agente no atiende a nadie | Agente |
| `AGENT_MAX_TURNS`, `AGENT_MAX_TOKENS` | — | Topes por conversación (respuestas y tokens) | — |
| `AGENT_MAX_TOKENS_PER_DAY` | — | Tope diario global (tokens); al superarlo el agente se apaga solo hasta el día siguiente. Complementa, no reemplaza, el límite de gasto de la cuenta de OpenAI | — |
| `AGENT_TIMEOUT_MS`, `AGENT_TOTAL_TIMEOUT_MS` | — | Tiempo máximo por llamada y total por mensaje | — |
| `AGENT_MAX_OUTPUT_TOKENS`, `AGENT_TEMPERATURE` | OpenAI | Parámetros de generación (`max_completion_tokens`; la temperatura solo se envía si se define) | — |
| `AGENT_HISTORY_MESSAGES`, `AGENT_PROPOSAL_MINUTES` | — | Mensajes que lee el agente y vigencia del resumen que espera CONFIRMO | — |
| `CONVERSATION_RETENTION_DAYS` | — | Retención de conversaciones cerradas y memoria del agente; 0 = sin depuración. Se ejecuta con `npm run db:purge-conversations` | — |

## Registro de pruebas reales

Aquí se anota cada prueba contra un proveedor **real** (la única que cambia el estado a «Conexión probada»).

| Fecha | Proveedor | Entorno | Qué se probó | Quién | Resultado |
|---|---|---|---|---|---|
| — | — | — | Todavía no se ha ejecutado ninguna | — | — |

## Número público de atención por WhatsApp (no es una integración con Meta)
`settings.whatsapp_contact` guarda el número al que **escribe el paciente** (enlace `wa.me`). No usa `WHATSAPP_PHONE_NUMBER_ID`, el token ni el webhook, y funciona aunque la API de Meta no esté configurada. Si el número público coincide con el de la API, los mensajes entrantes llegarán a Conversaciones por el webhook; si no coincide, el personal debe atender ese número desde la aplicación de WhatsApp de la institución. Ver D28 en `DECISIONES.md`.

## Notificaciones automáticas de reprogramación (preparación; sin implementar)
**Ya existe** (cola en PostgreSQL, D25): toda reprogramación —del personal o del paciente— crea un mensaje `CITA_REPROGRAMADA` por canal automático dentro de la transacción del cambio. Estados reales: `PENDIENTE`, `PROCESANDO`, `REINTENTO`, `ENVIADO` (aceptado por el proveedor), `ENTREGADO` (solo si el proveedor lo informa por su webhook), `FALLIDO`, `OMITIDO` (con motivo) y `SIN_CANAL`. Cada mensaje guarda intentos, máximo de intentos, espera creciente entre reintentos y una `idempotency_key` que evita duplicados. Ningún estado se inventa: «enviado» solo con la aceptación del proveedor.

**Falta para activarlo** (nada de esto se hizo):
1. Cuenta, credenciales y número/remitente aprobado de uno o más proveedores (Meta Cloud API, Twilio, Resend) y plantillas aprobadas (WhatsApp exige plantilla fuera de la ventana de 24 h). Hay que probar cada adaptador contra el proveedor real (hoy solo contra simulados).
2. Que la autorización llegue a quien debe: los avisos automáticos solo salen con autorización **registrada** a nombre del paciente **y** con el teléfono verificado (código o confirmación del personal) y coincidente. Son requisitos independientes: una autorización verbal sobre un teléfono sin verificar no basta. Con el portal sin canal de verificación, las solicitudes sin verificar quedan `OMITIDO`; el aviso manual las cubre.
3. **Resuelto (D26):** la autorización registrada ya no se hereda a otros destinos. El envío automático exige autorización vigente, teléfono verificado del paciente y destino idéntico en formato E.164 (ver `DECISIONES.md`, D26). Un mensaje cuyo teléfono no cumple se omite y queda registrado con su motivo.
4. Opcional, con cambio de modelo de datos: una columna o tabla para la autorización declarada sin verificar (hoy solo `declared_consent_version` y la bitácora) y un estado de «aviso manual registrado» en `communications` para ver los avisos manuales junto a los automáticos.

**Convivencia con el aviso manual.** El panel muestra el aviso manual salvo que el aviso automático de ese cambio figure `ENVIADO` o `ENTREGADO`; si está `FALLIDO`, `OMITIDO` o `SIN_CANAL`, el manual sigue disponible. La constancia manual vive en el historial y la auditoría, no en `communications`, para no mezclarla con estados confirmados por un proveedor.

## SaludSystem12 (Infotec) — puente de agenda odontológica
Ver D31. Variables: `SALUDSYSTEM_SQL_SERVER`, `SALUDSYSTEM_SQL_DATABASE`, `SALUDSYSTEM_SQL_USER` (`salutis_puente`), `SALUDSYSTEM_SQL_PASSWORD`, `SALUDSYSTEM_SQL_PORT`, `SALUDSYSTEM_SQL_ENCRYPT`, `SALUDSYSTEM_SQL_TRUST_CERT`. Si faltan, el puente no arranca. Orden de puesta en marcha: (1) revisar y ejecutar `01_sp_salutis_crear_cita.sql` primero en una base de pruebas, (2) `03_verificacion.sql`, (3) `02_login_puente.sql` con clave definida por la Clínica, (4) cargar EPS/códigos/CUPS por la API, (5) probar con `simular`, (6) activar `saludsystem_sync.enabled`.
- `SEND_ON_WEBHOOK=true` (2026-12-04): envía las respuestas de WhatsApp dentro de la petición del webhook, para despliegues sin procesador permanente (Vercel).
