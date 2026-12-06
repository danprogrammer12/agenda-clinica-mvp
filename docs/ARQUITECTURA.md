# SALUTIS — Arquitectura técnica

Portal de citas · **Clínica Salud Divina de la Costa S.A.S.** · Consulta externa odontológica

Documentos relacionados: [SEGUIMIENTO](SEGUIMIENTO.md) · [PENDIENTES](PENDIENTES.md) · [DECISIONES](DECISIONES.md)

> Estado: código implementado sobre el prototipo anterior. **Aún no verificado contra una base de datos**
> (ver bloqueo B1 en SEGUIMIENTO). No usar con datos reales de pacientes hasta completar esa verificación,
> la revisión jurídica y la revisión de seguridad.

---

## 1. Diagnóstico del punto de partida

| Aspecto | Lo que existía | Qué se hizo |
|---|---|---|
| Stack | React 18 + Vite · Node 22 + Express · PostgreSQL (`pg`, SQL plano) | **Se conservó** |
| Alcance | Consulta externa con especialidades médicas ficticias | Reorientado a odontología; catálogo administrable, sin datos en el código |
| Flujo | Paciente reserva turno → Admisiones toma → confirma → registra en SaludSystem12 | Se conservó y se amplió: rechazar, pedir información, atender, observaciones |
| Modelo | 1 profesional = 1 especialidad; sin sedes; sin bloqueos | Sedes, profesional↔servicios↔sedes, reglas de disponibilidad |
| Roles | Admisionista, Administrador | + Coordinador, Profesional, Consulta |
| Pacientes | Sin gestión; el portal sobrescribía datos | Módulo de pacientes; el portal ya no altera registros existentes |
| Notificaciones | Cola con estado «SIMULADO» | Cola sin simulación (`SIN_CANAL`) |
| Base de datos | Proyecto Supabase | **Ya no existe** en la cuenta; no hay base disponible |
| Pruebas | 4 de extremo a extremo contra la base de trabajo | 21 unitarias + 29 de integración herméticas |
| `SALUTIS/` y `Salud Divina — Citas.html` | Prototipo visual estático anterior | Retirados del repositorio (18-nov-2026); siguen en el historial de git (commit c5b05ec) |

## 2. Arquitectura

Monolito modular: un solo servicio desplegable, organizado por módulos de dominio.

```
┌──────────────────────────────── Navegador ────────────────────────────────┐
│  SPA React (Vite)                                                          │
│   /                Portal público: landing, formulario, consulta, legales  │
│   /cita/<token>    Enlace privado del paciente                             │
│   /admisiones/*    Panel administrativo (código cargado en diferido)       │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ HTTPS · JSON · cookie httpOnly
┌──────────────────────────────────▼─────────────────────────────────────────┐
│  API Node.js + Express                                                      │
│   transversal: helmet (CSP) · límite de peticiones · sesión · permisos ·    │
│                validación (Zod) · auditoría · manejo de errores             │
│   módulos                                                                   │
│    public        solicitud del paciente, consulta de estado, enlace privado │
│    catalog       catálogo público + disponibilidad (slots.js = cálculo puro)│
│    catalog-admin servicios, sedes, profesionales, horarios, excepciones     │
│    appointments  máquina de estados, gestión, calendario, tablero           │
│    patients      búsqueda, historial, actualización                         │
│    assistant     agente de gestión (solo lectura)                           │
│    admin         usuarios, roles, consulta de auditoría                     │
│    auth          inicio y cierre de sesión                                  │
│    audit         registro de auditoría                                      │
│    integrations  notificaciones (cola) · SaludSystem12 (manual)             │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ SQL parametrizado (TLS)
┌──────────────────────────────────▼─────────────────────────────────────────┐
│  PostgreSQL — reglas de integridad en la propia base de datos               │
└─────────────────────────────────────────────────────────────────────────────┘
```

Separación de responsabilidades:

| Responsabilidad | Dónde vive |
|---|---|
| Portal público | `web/src/patient/` · `server/src/modules/public`, `catalog` |
| Aplicación administrativa | `web/src/staff/` · rutas `/api/staff/*` y `/api/admin/*` |
| Servicios de negocio | `*.service.js` de cada módulo (las rutas solo validan y delegan) |
| Persistencia | `server/src/db/` (pool, migraciones) |
| Autenticación y autorización | `server/src/middleware/auth.js` |
| Notificaciones | `modules/integrations/notifications.service.js` |
| Integraciones externas | `modules/integrations/` (un adaptador por sistema) |

## 3. Estructura del proyecto

```
agenda-clinica-mvp/
├── README.md
├── docs/                      ARQUITECTURA · SEGUIMIENTO · PENDIENTES · DECISIONES
├── server/
│   ├── .env.example
│   ├── scripts/local-db.js    PostgreSQL local opcional (embedded-postgres)
│   ├── src/
│   │   ├── index.js · app.js · config.js
│   │   ├── db/                pool · migrate · status · seed (demo) · create-admin · migrations/00{1,2,3}_*.sql
│   │   ├── lib/               errors · time (America/Bogota)
│   │   ├── middleware/auth.js sesión, permisos, alcance por profesional
│   │   └── modules/           (ver diagrama)
│   └── test/
│       ├── run.js             ejecutor
│       ├── unit/              slots · status
│       └── integration/       01-flujo · 02-disponibilidad · 03-permisos · 04-pacientes
├── web/
│   ├── public/brand/          aquí va el logotipo oficial (LEEME.md)
│   └── src/
│       ├── api.js · format.js · ui.jsx · styles.css
│       ├── patient/           PatientLayout · Home · Booking · StatusLookup · ManageAppointment · Legal
│       └── staff/             StaffApp · Login · Dashboard · CalendarPage · Requests · RequestDetail ·
│                              NewAppointment · Patients · Professionals · Services · Sites ·
│                              Availability · AdminUsers · AuditLog · useCatalog
└── Salud Divina — Citas.html  material de referencia recibido
```

## 4. Modelo de datos

```
roles 1─* role_permissions *─1 permissions
roles 1─* users *─0..1 professionals                 (usuario con rol PROFESIONAL)

sites 1─* site_hours
specialties (= servicios) *─* professionals          vía professional_services
sites                     *─* professionals          vía professional_sites
professionals 1─* schedules *─1 sites                (bloque semanal: día, inicio, fin)
agenda_exceptions *─0..1 sites, *─0..1 professionals (festivo, bloqueo, ausencia, apertura extra)

patients 1─* appointments *─1 specialties
                appointments *─1 professionals
                appointments *─1 sites
                appointments *─0..1 users            (responsable)
appointments 1─* appointment_status_history *─0..1 users   (nulo = paciente)
appointments 1─* notification_outbox
appointments 1─* appointment_access_links            (hash del enlace privado)
patients 1─* consent_records *─0..1 appointments
users 0..1─* audit_logs
```

| Tabla | Contenido |
|---|---|
| `sites`, `site_hours` | Sedes, contacto y horario de atención |
| `specialties` | **Catálogo de servicios**: nombre, descripción, duración (`slot_minutes`), intervalo opcional, si pide motivo, activo |
| `professionals` | Profesionales (nombre, activo) |
| `professional_services`, `professional_sites` | Qué servicios presta y en qué sedes atiende cada profesional |
| `schedules` | Horario semanal: profesional + sede + día + rango |
| `agenda_exceptions` | `FESTIVO`, `NO_LABORABLE`, `BLOQUEO`, `AUSENCIA` (cierran) y `APERTURA_EXTRA` (abre) |
| `patients` | Identificación y contacto. **Sin datos clínicos** |
| `appointments` | Solicitud/cita: paciente, servicio, profesional, sede, inicio, fin, estado, canal, contacto de la solicitud |
| `appointment_status_history` | Historial funcional: acción, estado anterior y nuevo, autor, nota, cambio de horario |
| `consent_records` | Autorizaciones otorgadas: tipo, versión del texto, canal, fecha, IP y verificación del teléfono que la respalda (obligatoria si el canal es el portal) |
| `communications` | Cola y registro de cada mensaje: canal, destinatario, plantilla, texto, estado, intentos, respuesta del proveedor |
| `communication_events` | Eventos de los proveedores (estados de entrega, mensajes entrantes), sin duplicados |
| `message_templates` | Plantillas versionadas por evento y canal |
| `communication_optouts` | Destinatarios que no quieren recibir mensajes |
| `settings` | Ajustes administrables (horas de recordatorio, canales automáticos, horas de silencio y `whatsapp_contact`: el canal público de atención por WhatsApp). Hoy es una sola institución; para varias se pasará a `institution_settings(institution_id, key, value)` cambiando solo `getSettings`/`updateSettings` |
| `idempotency_keys` | Claves de idempotencia por operación (alcance + clave + huella de los datos + respuesta) |
| `phone_verifications` | Códigos OTP: documento, teléfono (E.164), canal, hash HMAC del código, intentos, vencimiento, estado, comprobante de un solo uso (hash), proveedor y respuesta |
| `notification_outbox` | Cola de eventos a notificar |
| `appointment_access_links` | Enlaces privados (solo el hash del token) |
| `users`, `roles`, `permissions`, `role_permissions` | Personal y control de acceso |
| `audit_logs` | Bitácora técnica: quién, qué, sobre qué, resultado, IP, cuándo |

Reglas en la base de datos:
- `patients (document_type, document_number)` único → no hay pacientes duplicados.
- `appointments.code` único por secuencia (`SOL-000001`).
- Índice único parcial `(professional_id, start_at)` para estados que ocupan turno.
- `CHECK` de estados válidos, tipos de documento, orden de horas y alcance de las excepciones.
- RLS activado y permisos revocados a los roles públicos de Supabase.

## 5. Estados de una solicitud

```
                      ┌── solicitar información ──► INFO_SOLICITADA ──┐
 (paciente envía)     │                                               │ tomar / confirmar / rechazar
   PENDIENTE ─ tomar ─► EN_GESTION                                    ▼
      │                    │                                     (vuelve al flujo)
      ├────── confirmar ───┴──────────────► CONFIRMADA ── registrar ──► REGISTRADA_EN_SALUDSYSTEM12
      │                                       │   ▲                         │
      │                          reprogramar  ▼   │ confirmar               │
      ├── reprogramar ───────────────────► REPROGRAMADA ◄── reprogramar ────┤
      ├── rechazar ──► RECHAZADA                                            │
      └── cancelar ──► CANCELADA  ◄──────── cancelar (desde cualquier activo)
                                    CONFIRMADA / REGISTRADA ── atender ──► ATENDIDA
```

| Estado | Para el paciente | ¿Ocupa turno? |
|---|---|---|
| `PENDIENTE` | Solicitud recibida, pendiente de revisión | Sí (provisional) |
| `EN_GESTION` | En revisión | Sí |
| `INFO_SOLICITADA` | La Clínica pidió información adicional | Sí |
| `CONFIRMADA` | **Cita confirmada** | Sí |
| `REGISTRADA_EN_SALUDSYSTEM12` | Cita confirmada (ya digitada en SaludSystem12) | Sí |
| `REPROGRAMADA` | Cambió de horario; debe reconfirmarse | Sí |
| `ATENDIDA` | Atendida | — (final) |
| `RECHAZADA` | No fue posible atenderla | No (final) |
| `CANCELADA` | Cancelada | No (final) |

Garantías (definidas en `appointments/status.js`, cubiertas por pruebas unitarias):
1. Toda solicitud del portal nace en `PENDIENTE`.
2. Confirmar exige el permiso `appointments:manage`; ninguna acción del paciente lleva a un estado confirmado.
3. Los estados finales no admiten cambios.

## 6. Reglas de disponibilidad

Para un servicio y una fecha (opcionalmente una sede y un profesional), `getAvailability`:

1. Toma el servicio si está **activo** (duración e intervalo).
2. Reúne las **ventanas de atención**: bloques semanales de ese día de profesionales activos, asociados al servicio, en sedes activas; más las aperturas extraordinarias de esa fecha.
3. Divide cada ventana en turnos (`slots.js`, función pura): inicio cada *intervalo*, duración del servicio, y el turno debe caber completo.
4. Descarta los turnos pasados, los que se cruzan con un **cierre** (festivo, no laborable, bloqueo, ausencia; global, por sede o por profesional) y los que se cruzan con una **cita activa** del profesional (por intervalo).

Sin reglas configuradas el resultado es vacío: el portal lo informa y no inventa horarios.

**Excepción: turnos reales de SaludSystem12 (D36).** Para un profesional con turnos recientes en `external_agenda_slots`, los pasos 2 y 3 se sustituyen por esos turnos tal cual (inicio y fin), siempre que quepan en el horario de la sede. El paso 4 se aplica igual.

Al **registrar** se impiden conflictos así:
- Un bloque semanal no puede cruzarse con otro del mismo profesional ese día (en ninguna sede) y debe quedar dentro del horario de la sede, si está configurado.
- Una solicitud pendiente es una **preferencia**: no ocupa el turno. Al **confirmar**, `validateForConfirmation` bloquea la fila del profesional y vuelve a validar la disponibilidad dentro de la transacción (tres confirmaciones simultáneas del mismo horario: una gana, las otras reciben 409 con la cita que ocupa el turno). Respaldo en la base: índice único parcial sobre citas confirmadas (migración 004).
- Historial de estados, consentimientos y bitácora son de **solo inserción** y las solicitudes no se borran (triggers de la migración 004, que actúan aun con acceso directo a la base).
- Cada usuario tiene `session_version`: cerrar sesión o cambiar la contraseña invalida en el servidor todas sus sesiones abiertas.
- Un cierre no cancela citas: informa cuántas afecta y el asistente las lista.

## 7. API

Base `/api`. Todas las mutaciones exigen `Content-Type: application/json`. Errores: `{ error, details? }`.

**Público (sin sesión)**

| Método y ruta | Uso |
|---|---|
| `GET /health` | Estado del servicio |
| `GET /public/config` | Modo demostración, versión de textos, reglas visibles |
| `GET /catalog/services[?bookable=true]` | Servicios habilitados |
| `GET /catalog/sites[?specialtyId=]` | Sedes habilitadas con horario |
| `GET /catalog/professionals[?specialtyId=&siteId=]` | Profesionales habilitados |
| `GET /catalog/availability?specialtyId=&date=[&siteId=&professionalId=]` | Turnos libres |
| `POST /public/verifications` | Enviar código OTP al teléfono (`{documentType, documentNumber, phone, channel}`) |
| `POST /public/verifications/check` | Validar el código → comprobante de un solo uso |
| `POST /public/requests` | Enviar solicitud → `PENDIENTE` (con `verificationToken` opcional; sin él queda `SIN_VERIFICAR`) |
| `POST /public/requests/lookup` | Consultar estado (código + documento) |
| `POST /public/manage/{view,reschedule,cancel}` | Enlace privado (token + documento) |

**Centro de comunicaciones** (`/staff/communications`): `GET /` (historial) · `GET /:id` · `POST /` (envío manual) · `POST /:id/retry` · `GET|PATCH /templates` · `GET|PUT /settings` — permisos `communications:read|send|manage`

**Webhooks de proveedores** (cuerpo crudo y firma validada; sin sesión): `GET/POST /webhooks/meta` · `POST /webhooks/twilio` · `POST /webhooks/resend`

**Sesión**: `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` · `POST /auth/password`

**Panel** (sesión + permiso)

| Ruta | Permiso |
|---|---|
| `GET /staff/dashboard` · `GET /staff/appointments` · `GET /staff/appointments/:id` | `appointments:read` |
| `GET /staff/calendar` | `calendar:read` |
| `GET /staff/assistant/summary` | `reports:read` |
| `POST /staff/appointments` (cita creada por el personal) | `appointments:manage` |
| `POST /staff/appointments/:id/{take,confirm,request-info,reject,reschedule,cancel,notes,patient-link,register-saludsystem12}` | `appointments:manage` |
| `POST /staff/appointments/:id/attend` | `appointments:attend` |
| `GET /staff/patients` · `GET /staff/patients/:id` | `patients:read` |
| `PATCH /staff/patients/:id` | `patients:manage` |
| `GET /staff/patients/lookup` | `appointments:manage` |
| `GET /staff/catalog/{services,sites,professionals,exceptions}` | `catalog:manage` o `availability:manage` |
| `POST/PATCH /staff/catalog/{services,sites,professionals}` | `catalog:manage` |
| `PUT /staff/catalog/sites/:id/hours` · `POST /staff/catalog/professionals/:id/schedules` · `DELETE /staff/catalog/schedules/:id` · `POST/DELETE /staff/catalog/exceptions` | `availability:manage` |
| `GET/POST/PATCH /admin/users` · `GET /admin/roles` | `users:manage` |
| `GET /admin/audit-logs` | `audit:read` |

## 8. Roles, permisos y alcance (RBAC)

Decisión D30 (`DECISIONES.md`). Propuesta y justificación de tablas: `PROPUESTA-RBAC.md`.

### 8.1 Modelo

```
Institución ──< Sede ──< Agenda (profesional)           institutions → sites / users / specialties / professionals (institution_id)
Usuario ──< user_roles >── Perfil (roles) ──< role_permissions >── Permiso ──< permission_implications
Usuario ──< user_scopes   (INSTITUCION | SEDE | AGENDA)
```

- **Perfil** (`roles`): clave estable (`code`, no el nombre). Del sistema (`is_system`, institución nula) o **personalizado** (de una institución). `is_protected` marca el perfil administrativo protegido. El perfil principal sigue en `users.role_id` (compatibilidad y política de MFA); los adicionales van en `user_roles`. Los permisos efectivos son la **unión** de todos los perfiles activos más las **implicaciones**.
- **Permiso** (`permissions`): catálogo cerrado, definido solo por migración. Campos `module`, `privileged` (protegido: nunca se delega), `legacy` (heredado: se conserva y se expande a los finos). Nadie crea ni edita permisos desde la API.
- **Implicaciones** (`permission_implications`): `appointments:manage` ⇒ `appointments:create/update/confirm/reschedule/cancel` + `communications:manual_notice`; `availability:manage` ⇒ `schedules:manage/read`; `patients:manage` ⇒ `patients:create/update`; `catalog:manage` ⇒ `catalog:read`, `professionals:manage`; un permiso de gestión implica su lectura. No se escala entre módulos.
- **Alcance** (`user_scopes`): institución completa, sedes concretas y/o agendas concretas (varias a la vez). **Sin asignaciones no hay acceso operativo.** El perfil heredado PROFESIONAL queda siempre limitado a su agenda.

### 8.2 Jerarquía de autorización (siempre en el servidor, en cada petición)

1. Autenticación y sesión vigente (`sv`). 2. Usuario activo y perfiles activos (se releen de la base: **no hay caché que invalidar**, todo cambio vale en la siguiente petición). 3. **Permiso** (`requirePermission`, un permiso por operación). 4. **Alcance**, derivado solo de la sesión (`req.accessContext.scope`): institución primero y luego sede/agenda, en la consulta SQL (`security/scope.js`) y, para ids que envía el cliente (servicio, sede, profesional, solicitud), con `security/targets.js`. 5. Condiciones de la operación (estado, no autoeditarse, última cuenta administradora). Sin permiso: **403**. Fuera de alcance: **404** (no se revela que existe).

Permiso y alcance son independientes: tener `appointments:read` no abre solicitudes de otra sede ni de otra institución. Los ids de institución, sede o agenda del cuerpo de una petición **nunca** definen el alcance.

### 8.3 Perfiles iniciales (claves estables)

| Permiso | `ADMINISTRADOR` | `COORDINADOR` | `ADMISIONISTA` | `CONSULTA` | `PROFESIONAL` (heredado) |
|---|:-:|:-:|:-:|:-:|:-:|
| Nombre visible | Administrador institucional | Coordinador | Admisiones / Recepción | Auditor / Consulta | Profesional |
| `users:*`, `roles:*`, `settings:*`, `audit:security_read` | ✅ | — | — | — | — |
| `catalog:manage`, `professionals:manage` | ✅ | ✅ | — | — | — |
| `schedules:manage` | — | ✅ | — | — | — |
| `appointments:read` | — | ✅ | ✅ | ✅ | ✅ *(su agenda)* |
| `appointments:create/update/confirm/reschedule/cancel/mark_absent` | — | ✅ | ✅ | — | `mark_absent` |
| `patients:read/create/update` | — | ✅ | ✅ | — | — |
| `communications:read/send/manual_notice` | — | ✅ | ✅ | — | — |
| `communications:manage` | ✅ | ✅ | — | — | — |
| `conversations:read/reply/assign/close` | — | ✅ | ✅ | — | — |
| `audit:read` | ✅ | ✅ | — | ✅ | — |
| `schedules:read`, `catalog:read`, `reports:read` | según perfil: lectura de agendas y catálogo en todos los operativos | | | | |

El **Administrador institucional no accede a pacientes, solicitudes ni contacto por ser administrador**: necesita un perfil con esos permisos. Los administradores que ya existían reciben, al migrar, el perfil Coordinador adicional (auditable y retirable) para no perder la operación.

### 8.4 Reglas de seguridad de la cuenta

Nadie modifica sus propios perfiles, alcance ni estado (intento auditado `AUTOMODIFICACION_DENEGADA`). Perfiles personalizados: solo permisos del catálogo que no sean protegidos ni heredados; no se editan ni eliminan los perfiles del sistema; un perfil con usuarios asignados no se elimina ni se desactiva. El perfil protegido solo lo asigna o modifica quien ya lo tiene. No se desactiva ni se le quita el perfil a la última cuenta administradora activa de la institución. Estas reglas viven en el servidor **y** en la base de datos (triggers `salutis_proteger_*`, `salutis_conservar_administrador`) para que el rol `salutis_app` no pueda saltárselas aunque el código fallara. Todo cambio queda en la auditoría de seguridad (`module = security|admin|auth`, con antes y después); `audit:read` ve la operativa y `audit:security_read` ambas.

### 8.5 Alcance derivado de las solicitudes (decisión aprobada)

Pacientes, comunicaciones y conversaciones no tienen sede propia: se ven si pertenecen a una solicitud dentro del alcance. Con alcance limitado, una conversación se ve solo si está asignada al propio usuario o su paciente tiene solicitudes en su alcance; una sin paciente ni asignación solo la ve el alcance completo. **Límite conocido:** el registro de pacientes y las conversaciones son globales y se aíslan por derivación; con varias instituciones reales conviene añadir `institution_id` a esas tablas (ver riesgos en D30).

### 8.6 Matriz anterior (histórica, hasta la migración 016)

| Permiso | Administrador | Coordinador | Recepción | Profesional | Consulta |
|---|:-:|:-:|:-:|:-:|:-:|
| `appointments:read` | ✅ | ✅ | ✅ | ✅ *(solo su agenda)* | ✅ |
| `appointments:manage` | ✅ | ✅ | ✅ | — | — |
| `appointments:attend` | ✅ | ✅ | ✅ | ✅ *(solo su agenda)* | — |
| `calendar:read` | ✅ | ✅ | ✅ | ✅ *(solo su agenda)* | ✅ |
| `patients:read` / `patients:manage` | ✅ | ✅ | ✅ | — | — |
| `catalog:manage` | ✅ | ✅ | — | — | — |
| `availability:manage` | ✅ | ✅ | — | — | — |
| `reports:read` | ✅ | ✅ | ✅ | — | ✅ |
| `audit:read` | ✅ | ✅ | — | — | — |
| `users:manage` | ✅ | — | — | — | — |

- El código interno del rol Recepción es `ADMISIONISTA` (heredado).
- El paciente no tiene cuenta: solo usa las rutas públicas.
- Los permisos se leen de la base de datos en **cada petición**: desactivar un usuario o cambiar su rol tiene efecto inmediato.
- La interfaz oculta lo que el usuario no puede hacer, pero la protección real está en la API.

## 9. Flujos de usuario

**Paciente** — Inicio → *Solicitar cita* → (1) datos → (2) servicio → (3) sede y profesional → (4) fecha y horario → (5) resumen y autorizaciones → comprobante con código, fecha de recepción y enlace privado → *Consultar mi solicitud* con código + documento.

**Personal** — Inicio (pendientes, agenda del día, asistente) → Calendario o Solicitudes → abrir una solicitud → aprobar y confirmar / reprogramar / pedir información / rechazar / cancelar / observación → (el día de la cita) marcar atendida.

**Configuración inicial** — Sedes (+ horario) → Servicios → Profesionales (servicios, sedes, horario semanal) → Disponibilidad (festivos, ausencias) → Usuarios.

## 10. Seguridad y privacidad

| Riesgo | Control |
|---|---|
| Acceso no autorizado | Sesión JWT en cookie `httpOnly` + `SameSite=Strict` (+ `Secure` en producción); permiso verificado en cada ruta; alcance por profesional |
| Fuerza bruta | Límite de intentos de inicio de sesión por IP; respuesta de tiempo uniforme; fallos auditados |
| Contraseñas | bcrypt (costo 12); mínimo 10 caracteres con mayúsculas, minúsculas y números; nunca en texto plano ni en respuestas |
| Inyección SQL | Consultas 100 % parametrizadas |
| XSS | React escapa todo el contenido; CSP `default-src 'self'`, sin scripts en línea; nombres validados (solo letras) |
| CSRF | `SameSite=Strict` + exigencia de `Content-Type: application/json` en toda mutación |
| Fuga por URL o cabeceras | Datos personales solo en el cuerpo de las peticiones; `Referrer-Policy: no-referrer` (el enlace privado no viaja en `Referer`) |
| Enumeración | Mismo mensaje si falla el código o el documento; nombre enmascarado en la consulta pública; el id interno no se expone |
| Suplantación de contacto | El portal no modifica los datos confirmados de un paciente (D7, D16) |
| Suplantación de solicitudes y autorizaciones | Verificación del teléfono por OTP; nivel de verificación por solicitud; cupos separados; autorización solo con evidencia (D16) |
| OTP | Código de 6 dígitos guardado como HMAC; vence en 10 min; 5 intentos; espera entre reenvíos; topes por documento y teléfono en la BD; comprobante de un solo uso ligado a documento + teléfono; validación solo en el servidor |
| Abuso del portal | Límite por IP (corto y diario), campo trampa contra robots, máximo de solicitudes, detección de duplicados. Sin CAPTCHA (pendiente) |
| Errores | Mensajes genéricos al cliente; detalle solo en el registro del servidor |
| Trazabilidad | Historial por solicitud + bitácora: accesos a datos personales, cambios, accesos denegados, sesiones |
| Minimización | Sin datos clínicos; sin fecha de nacimiento; la bitácora de cambios de pacientes guarda qué campos cambiaron, no los valores |
| Consentimiento | Autorización de tratamiento obligatoria y de contacto opcional, separadas, con versión del texto |
| Datos en tránsito | TLS a la base de datos (certificado validado obligatoriamente en producción); HTTPS en el despliegue |
| Base de datos | RLS + revocación a roles públicos de Supabase; el frontend nunca recibe credenciales |

Pendiente para producción: ver [PENDIENTES](PENDIENTES.md) §3 y §5 (textos legales, retención, verificación de identidad, doble factor, revisión de seguridad).

## 11. Variables de entorno

Referencia completa y comentada en [`server/.env.example`](../server/.env.example).

| Variable | Obligatoria | Uso |
|---|:-:|---|
| `DATABASE_URL` | ✅ | Conexión a PostgreSQL |
| `JWT_SECRET` | ✅ | Firma de sesiones (≥ 32 caracteres aleatorios) |
| `DB_SSL`, `DB_SSL_CA` | prod. | TLS y certificado de la base de datos |
| `NODE_ENV`, `PORT`, `WEB_ORIGIN`, `TRUST_PROXY` | — | Servidor |
| `DEMO_MODE` | — | Aviso de datos ficticios |
| `BOOKING_WINDOW_DAYS`, `MAX_ACTIVE_REQUESTS_PER_PATIENT`, `PATIENT_CHANGE_MIN_HOURS`, `STALE_REQUEST_HOURS` | — | Reglas operativas provisionales |
| `CONSENT_VERSION` | — | Versión de los textos de autorización |
| `NOTIFICATION_PROVIDER` | — | `none` (sin envíos) |
| `PORTAL_VERIFICATION`, `MAX_UNVERIFIED_REQUESTS_PER_DOCUMENT`, `OTP_*` | — | Verificación del teléfono (D16) |
| `WHATSAPP_*`, `TWILIO_*`, `RESEND_*`, `PUBLIC_BASE_URL` | — | Canales de comunicación y webhooks (vacíos = canal no disponible). Ver `docs/INTEGRACIONES.md` |
| `COMMS_*`, `WORKER_INPROCESS` | — | Cola de comunicaciones |
| `TEST_DATABASE_URL`, `TEST_DB_SSL` | — | Solo pruebas |

## 12. Integraciones

| Sistema | Estado | Punto de extensión |
|---|---|---|
| WhatsApp | Preparada, sin envío | `notifications.service.js`: registrar un proveedor en `PROVIDERS` y un proceso que consuma la cola |
| OTP por WhatsApp / SMS | Adaptadores escritos, sin probar con los proveedores | `integrations/otp-channels.js` (Meta Cloud API y Twilio) + `verification/verification.service.js` |
| SaludSystem12 / Infotec | Manual asistida | `saludsystem12.adapter.js`: implementar `register()` cuando exista un mecanismo oficial |
| Agente con IA | No implementado | Puede consumir `GET /staff/assistant/summary`; no requiere acceso de escritura |

## 13. Despliegue (preparación)

No se desplegó nada. Para un despliegue:

1. Base PostgreSQL con TLS; `DATABASE_URL`, `DB_SSL=require`, `DB_SSL_CA`.
2. `NODE_ENV=production`, `JWT_SECRET` nuevo, `WEB_ORIGIN` con el dominio real, `TRUST_PROXY` si hay proxy.
3. `npm run install:all` → `npm run build` → `npm run db:migrate` → `npm run db:create-admin` → `npm start` (un solo proceso sirve API e interfaz).
4. HTTPS obligatorio delante del servicio.
5. **No** ejecutar `db:seed` ni `db:reset` (están bloqueados en producción).
6. Antes: copias de seguridad, monitoreo, retención de registros, revisión de seguridad y aprobación jurídica.
