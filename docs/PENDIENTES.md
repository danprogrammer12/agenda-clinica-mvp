# SALUTIS — Pendientes de validación y limitaciones conocidas

Nada de lo que sigue fue inventado: donde falta una definición institucional, el sistema deja el
comportamiento **configurable** o **vacío**, y aquí se registra qué falta y quién debe decidirlo.
La columna «Cómo quedó mientras tanto» describe una instalación nueva; el entorno de pruebas publicado
puede tener un catálogo cargado desde el panel.

## 1. Definiciones institucionales pendientes

| # | Pendiente | Cómo quedó mientras tanto | Dónde se registra cuando se defina |
|---|---|---|---|
| 1 | **Catálogo definitivo de servicios odontológicos** (nombre, descripción, duración) | Sin servicios cargados. El script de demostración crea 3 marcados «(ejemplo)» | Panel → Servicios |
| 2 | **Sedes habilitadas** (nombre, dirección, teléfono, correo, horario) | Sin sedes. La landing indica que la información se publicará | Panel → Sedes |
| 3 | **Profesionales** y servicios/sedes que atiende cada uno | Sin profesionales | Panel → Profesionales |
| 4 | **Reglas de disponibilidad**: horarios semanales, festivos, días no laborables | Sin reglas ⇒ el portal no ofrece horarios. Los festivos **no** se precargan: se registran uno a uno o en lote (Disponibilidad → «Registrar varios festivos», D35). **La Clínica debe aprobar el calendario y para qué sedes aplica** | Panel → Profesionales (horario) y Disponibilidad |
| 5 | **¿El horario solicitado se reserva o es solo preferencia?** | **Definido (2026-11-17):** es una **preferencia**. Solo la cita confirmada ocupa el turno; al confirmar se valida la disponibilidad y, si está ocupado, el personal reprograma o rechaza. Ver `DECISIONES.md` D5 | — |
| 6 | **Proceso de aprobación**: ¿quién aprueba?, ¿hay doble revisión?, ¿tiempos de respuesta? | Cualquier usuario con permiso `appointments:confirm` confirma en un paso. «Tomar para revisión» es opcional | Matriz de permisos (Usuarios y permisos) |
| 7 | **Tiempo máximo sin gestionar** una solicitud | 24 h (el asistente la señala). Variable `STALE_REQUEST_HOURS` | `server/.env` |
| 8 | **Reglas de reprogramación y cancelación** por el paciente | Permitidas hasta 2 h antes (`PATIENT_CHANGE_MIN_HOURS`). Si la cita estaba confirmada y el paciente la mueve, vuelve a requerir confirmación | `server/.env` |
| 9 | **Máximo de solicitudes activas por paciente** desde el portal | 3 (`MAX_ACTIVE_REQUESTS_PER_PATIENT`). Además se rechaza una segunda solicitud del mismo servicio para el mismo día | `server/.env` |
| 10 | **Ventana de agendamiento** | 365 días (`BOOKING_WINDOW_DAYS`); el público ve citas desde `settings.booking_window.minDate` (D38) | `server/.env` |
| 11 | **Roles y permisos definitivos** | Matriz inicial sugerida para Administrador, Coordinador, Recepción, Profesional y Consulta | Migración (tabla `role_permissions`) |
| 12 | **¿Se pide fecha de nacimiento?** | No se pide (minimización de datos). El documento identifica al paciente | Si se requiere: columna + campo en el paso 1 |
| 13 | **Convenios / EPS / autorizaciones** | Fuera de alcance. No se solicitan | — |
| 14 | **«Atendida» y «no asistió»** | Existen ambas acciones. Falta que la Clínica defina quién las registra y en qué plazo | Matriz de permisos |

## 2. Identidad visual

| Pendiente | Estado |
|---|---|
| **Logotipo oficial** | ✅ Recibido: `web/public/brand/logo.png` (confirmado por el usuario el 2026-11-17) |
| **Paleta** | ✅ Calibrada contra `logo.png` (2026-11-18) |
| **Versión del logo para fondo oscuro** | Pendiente de la versión oficial en blanco |
| **Tipografía institucional** | El portal usa tipografías incluidas en el proyecto (paquetes `@fontsource`). Si existe una tipografía de marca, falta recibirla |

## 3. Legal y privacidad (requieren al área jurídica)

1. **Aviso de privacidad y términos**: publicados como **borrador visible**, con los datos del responsable marcados como pendientes (NIT, domicilio, canal para ejercer derechos).
2. **Textos de autorización** del formulario: redacción provisional. Cada aceptación guarda la versión del texto (`CONSENT_VERSION`); al aprobar el texto definitivo se debe cambiar la versión.
3. **Política de retención y eliminación**: no definida. Solo existe la depuración de conversaciones de WhatsApp, desactivada; no hay nada para datos de pacientes ni solicitudes.
4. **Transferencia internacional de datos**: si la base queda en Supabase u otra nube fuera de Colombia, evaluar contrato de transmisión y región.
5. **Registro Nacional de Bases de Datos (SIC)**, si aplica.
6. **Menores de edad y representación**: el formulario acepta TI y RC, pero no hay flujo para identificar al acudiente.
7. **Normativa de historia clínica**: no aplica al alcance actual (el portal no guarda información clínica). Reevaluar si eso cambia.

## 4. Integraciones (ninguna está simulada)

| Integración | Estado | Qué falta |
|---|---|---|
| **WhatsApp** | Envío, plantillas, bandeja de conversaciones y webhooks escritos y probados contra un servidor simulado. Sin proveedor: los mensajes quedan `SIN_CANAL` y no se envía ni se simula nada. El botón público «Contactar por WhatsApp» solo abre un enlace | Cuenta de WhatsApp Business Platform, número, plantillas aprobadas por Meta, política de notificaciones y recordatorios, presupuesto |
| **SaludSystem12** | Registro **manual asistido**: el personal digita la cita en SaludSystem12 y deja constancia aquí | Con INFOTEC: mecanismo oficial (API, servicios web, archivo, HL7/FHIR), ambiente de pruebas, homologación de códigos |
| **Infotec** | Sin integración | Mismas definiciones que la fila anterior |
| **Código de verificación (OTP)** | Lógica completa y probada con un canal de pruebas en memoria. Adaptadores para WhatsApp (Cloud API de Meta, plantilla de autenticación) y SMS (Twilio) escritos pero **no probados** contra los proveedores | Cuenta y número de WhatsApp Business o cuenta de Twilio con remitente para Colombia; plantilla de autenticación aprobada por Meta; credenciales en `server/.env`; prueba controlada con un teléfono del equipo; después `PORTAL_VERIFICATION=required` |
| **Correo electrónico / SMS** | Adaptadores de Resend y Twilio escritos y probados contra servidores simulados; sin proveedor configurado | Cuentas, dominio verificado, remitente para Colombia y política de envío |
| **Retención de conversaciones** | Implementada y **desactivada** (`CONVERSATION_RETENTION_DAYS=0`); procedimiento `npm run db:purge-conversations` con credenciales del propietario | Que la Clínica defina el plazo de conservación de las conversaciones y de la memoria del agente, y quién programa el procedimiento (cron del servidor) |
| **Agente de WhatsApp (OpenAI)** | Implementado y **apagado** (`AGENT_ENABLED=false`); probado contra un OpenAI simulado | Cuenta de OpenAI con límite de gasto, `OPENAI_API_KEY` y `OPENAI_MODEL` (sin valor por defecto), **aprobación jurídica** (los mensajes del paciente viajan a OpenAI: transferencia internacional de datos y retención del proveedor), texto de autorización aprobado, piloto con teléfonos del equipo (`AGENT_PILOT_PHONES`) y un banco de evaluación con el modelo real |

## 4b. Comunicaciones: lo que falta de configuración externa

Todo el código de WhatsApp, SMS y correo existe y está probado contra servidores simulados; **falta lo que solo ustedes pueden aportar**
(detalle por proveedor en `docs/INTEGRACIONES.md`):

1. Cuentas, números, dominio verificado y credenciales de Meta, Twilio y Resend (y la viabilidad y el costo del SMS en Colombia).
2. Plantillas de WhatsApp aprobadas por Meta (nombre aprobado registrado en el centro de comunicaciones).
3. Una prueba controlada de punta a punta por proveedor en staging, anotada en «Registro de pruebas reales».
4. Definir con la Clínica los textos finales de las plantillas, los canales automáticos y las horas de recordatorio y de silencio.
5. Definir el procedimiento de bajas: hoy solo se registran por queja del correo; la baja por respuesta del paciente («BAJA»/«STOP») ya está implementada en la bandeja de WhatsApp (fase 5) y se prueba con un servidor simulado; falta probarla con el proveedor real.

## 5. Limitaciones conocidas

1. **Pruebas solo con PostgreSQL temporal y datos ficticios.** El proyecto de Supabase del entorno de pruebas está migrado; las pruebas automáticas no se ejecutan contra él.
2. **Identidad del paciente**: la consulta de estado pide código + documento, y el enlace privado pide el documento. Quien tenga ambos puede cancelar o mover una solicitud. El hallazgo del 2026-11-17 (un tercero con solo el documento agotaba el cupo y dejaba autorizaciones a nombre del paciente) quedó **cerrado** con la migración 005: verificación del teléfono por código, nivel de verificación por solicitud y cupos separados (ver `SEGUIMIENTO.md` y `DECISIONES.md` D16). Siguen abiertos:
   - **Verificar el teléfono no prueba la identidad.** Si el primer registro de un documento lo hace un tercero con su propio teléfono verificado, ese teléfono queda como el registrado hasta que el personal lo corrija.
   - **Sin proveedor configurado** el portal no ofrece verificar: todas las solicitudes en línea quedan «sin verificar», con un tope de 2 activas por documento.
   - Las autorizaciones del portal anteriores a la 005 se conservan marcadas «sin evidencia de verificación».
3. **Abuso del portal**: límites por IP persistidos en la BD (cortos y diarios), por documento y por teléfono, campo trampa, detección de duplicados y **CAPTCHA con validación en el servidor** (Cloudflare Turnstile). Falta crear las claves de Turnstile y activarlo (`CAPTCHA_MODE=required`).
4. **Doble factor y bloqueo de cuenta**: implementados. El bloqueo es por usuario e IP; la cuenta entera solo se bloquea con muchos fallos desde varias IP (riesgo residual: un ataque distribuido aún puede bloquearla). Cada persona puede cambiar su contraseña; no hay recuperación por correo. En producción `MFA_ENFORCE=all` es el valor por defecto. Falta definir con la Clínica el procedimiento para reiniciar el doble factor de alguien que pierde el teléfono (hoy lo hace un administrador desde el panel, con auditoría).
5. **Cambio de sede por el paciente**: resuelto en la rama (2026-12-05, sin publicar), solo hacia sedes que prestan el mismo servicio. Se rige por las mismas reglas de plazo que la reprogramación; falta que la Clínica confirme si quiere permitirlo sin restricciones.
6. **Cambiar el horario de una sede** recorta los turnos ofrecidos y avisa cuántos horarios de profesionales quedan por fuera, pero no los modifica ni revisa las citas ya confirmadas.
7. **Vista móvil**: probada con 3 pruebas de navegador en emulación Pixel 7 (portal, panel y bandeja sin desbordes, 18-nov-2026); falta revisarla en un dispositivo real.
8. **Sin pruebas de accesibilidad formal ni de carga.** Las pruebas de interfaz (Playwright) cubren los flujos principales.
9. **Reportes**: exportación CSV de citas resuelta en la rama (D34, sin publicar). Siguen sin existir la exportación de auditoría ni reportes agregados (indicadores); falta que la Clínica diga cuáles necesita y quién puede exportar datos de pacientes (hoy: quien ve citas y tiene `reports:read`).
10. Nombres técnicos heredados: la tabla `specialties` es el catálogo de servicios y la ruta del panel es `/admisiones` (ver `DECISIONES.md`).
11. **Profesionales compartidos entre sedes**: un bloqueo o ausencia registrado para el profesional (sin sede) desde una sede afecta también a las demás, igual que desactivarlo o cambiar sus servicios. Falta que la Clínica defina quién puede hacerlo.

## 6. Habilidades (skills) solicitadas

No existen como skills instalados en este entorno `brand-guidelines`, `healthcare-privacy`, `secure-development`,
`database-design`, `software-architecture`, `qa-testing`, `accessibility` ni `deployment`. **No se simula su
ejecución**: se aplicaron sus principios directamente en el código y quedan documentados aquí y en `ARQUITECTURA.md`.
Sí están disponibles y pueden ejecutarse cuando se pida: revisión de seguridad (`security-audit`, `/security-review`)
y revisión de código (`/code-review`). El 2026-11-17 se hizo una revisión de seguridad enfocada (resultado en
`SEGUIMIENTO.md`); la auditoría completa no se ejecutó (tiene costo en tokens y requiere confirmación).


## Integración SaludSystem12 (D31) — pendiente (2026-12-05)
- Probar los scripts SQL en una base de pruebas (nunca ejecutados en SQL Server). Pasos en `PUESTA-EN-MARCHA.md`.
- Cargar EPS, códigos de médico y CUPS desde el panel (pantalla lista, sin publicar).
- Cancelar/reprogramar automáticamente en citas01: hoy es tarea manual; falta que Infotec confirme el estado de una cancelada.
- `primera_vez` desde SaludSystem12 y sede/centro de costo: falta la definición de Infotec.
- Recordatorios: en Vercel Hobby la tarea programada corre una vez al día.

- **Intervalo entre turnos en producción** (turnos cada 5 minutos en servicios de 30): revisar en el panel → Servicios la columna «Intervalo entre turnos» y dejarlo vacío si dice 5. Si ya está vacío, revisar en Profesionales las horas de inicio de los horarios (ver `SEGUIMIENTO.md`, 2026-12-05).
