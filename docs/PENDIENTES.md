# SALUTIS — Pendientes de validación y limitaciones conocidas

Nada de lo que sigue fue inventado: donde falta una definición institucional, el sistema deja el
comportamiento **configurable** o **vacío**, y aquí se registra qué falta y quién debe decidirlo.

## 1. Definiciones institucionales pendientes

| # | Pendiente | Cómo quedó mientras tanto | Dónde se registra cuando se defina |
|---|---|---|---|
| 1 | **Catálogo definitivo de servicios odontológicos** (nombre, descripción, duración) | Sin servicios cargados. El script de demostración crea 3 marcados «(ejemplo)» | Panel → Servicios |
| 2 | **Sedes habilitadas** (nombre, dirección, teléfono, correo, horario) | Sin sedes. La landing indica que la información se publicará | Panel → Sedes |
| 3 | **Profesionales** y servicios/sedes que atiende cada uno | Sin profesionales | Panel → Profesionales |
| 4 | **Reglas de disponibilidad**: horarios semanales, festivos, días no laborables | Sin reglas ⇒ el portal no ofrece horarios. Los festivos **no** se precargan: se registran uno a uno | Panel → Profesionales (horario) y Disponibilidad |
| 5 | **¿El horario solicitado se reserva o es solo preferencia?** | **Definido (2026-11-17):** es una **preferencia**. Solo la cita confirmada ocupa el turno; al confirmar se valida la disponibilidad y, si está ocupado, el personal reprograma o rechaza. Ver `DECISIONES.md` D5 | — |
| 6 | **Proceso de aprobación**: ¿quién aprueba?, ¿hay doble revisión?, ¿tiempos de respuesta? | Cualquier usuario con permiso `appointments:manage` confirma en un paso. «Tomar para revisión» es opcional | Matriz de permisos (Usuarios y permisos) |
| 7 | **Tiempo máximo sin gestionar** una solicitud | 24 h (el asistente la señala). Variable `STALE_REQUEST_HOURS` | `server/.env` |
| 8 | **Reglas de reprogramación y cancelación** por el paciente | Permitidas hasta 2 h antes (`PATIENT_CHANGE_MIN_HOURS`). Si la cita estaba confirmada y el paciente la mueve, vuelve a requerir confirmación | `server/.env` |
| 9 | **Máximo de solicitudes activas por paciente** desde el portal | 3 (`MAX_ACTIVE_REQUESTS_PER_PATIENT`). Además se rechaza una segunda solicitud del mismo servicio para el mismo día | `server/.env` |
| 10 | **Ventana de agendamiento** | 60 días (`BOOKING_WINDOW_DAYS`) | `server/.env` |
| 11 | **Roles y permisos definitivos** | Matriz inicial sugerida para Administrador, Coordinador, Recepción, Profesional y Consulta | Migración (tabla `role_permissions`) |
| 12 | **¿Se pide fecha de nacimiento?** | No se pide (minimización de datos). El documento identifica al paciente | Si se requiere: columna + campo en el paso 1 |
| 13 | **Convenios / EPS / autorizaciones** | Fuera de alcance. No se solicitan | — |
| 14 | **«Atendida» y «no asistió»** | Existe «Atendida». Una inasistencia se registra cancelando con motivo | Si se requiere un estado propio, se agrega a la máquina de estados |

## 2. Identidad visual

| Pendiente | Estado |
|---|---|
| **Logotipo oficial** | No recibido. El portal muestra el nombre en texto; nunca un gráfico sustituto. Copiar el archivo en `web/public/brand/` (ver `LEEME.md` allí) |
| **Paleta** | Azul oscuro / verde / naranja definidos a partir de la descripción, **sin el logo a la vista**. Calibrar las variables de `web/src/styles.css` contra el logo |
| **Versión del logo para fondo oscuro** | Necesaria para el pie de página si el logo no contrasta sobre azul |
| **Tipografía institucional** | Se usa la tipografía del sistema (Segoe UI). Si existe una tipografía de marca, alojarla en el propio portal |

## 3. Legal y privacidad (requieren al área jurídica)

1. **Aviso de privacidad y términos**: publicados como **borrador visible**, con los datos del responsable marcados como pendientes (NIT, domicilio, canal para ejercer derechos).
2. **Textos de autorización** del formulario: redacción provisional. Cada aceptación guarda la versión del texto (`CONSENT_VERSION`); al aprobar el texto definitivo se debe cambiar la versión.
3. **Política de retención y eliminación**: no definida. No hay proceso automático de depuración.
4. **Transferencia internacional de datos**: si la base queda en Supabase u otra nube fuera de Colombia, evaluar contrato de transmisión y región.
5. **Registro Nacional de Bases de Datos (SIC)**, si aplica.
6. **Menores de edad y representación**: el formulario acepta TI y RC, pero no hay flujo para identificar al acudiente.
7. **Normativa de historia clínica**: no aplica al alcance actual (el portal no guarda información clínica). Reevaluar si eso cambia.

## 4. Integraciones (ninguna está simulada)

| Integración | Estado | Qué falta |
|---|---|---|
| **WhatsApp** | Preparada: cada evento queda en `notification_outbox` en estado `SIN_CANAL`. No se envía ni se simula ningún mensaje | Cuenta de WhatsApp Business Platform o BSP, número, plantillas aprobadas por Meta, política de notificaciones y recordatorios, presupuesto |
| **SaludSystem12** | Registro **manual asistido**: el personal digita la cita en SaludSystem12 y deja constancia aquí | Con INFOTEC: mecanismo oficial (API, servicios web, archivo, HL7/FHIR), ambiente de pruebas, homologación de códigos |
| **Infotec** | Sin integración | Mismas definiciones que la fila anterior |
| **Correo electrónico / SMS** | Sin integración | Proveedor y política |

## 5. Limitaciones conocidas

1. **Verificado solo contra PostgreSQL local temporal** (`embedded-postgres`, 2026-11-17): las 4 migraciones y las 31 pruebas de integración pasan. Falta el proyecto Supabase exclusivo de SALUTIS y el recorrido manual del panel en navegador.
2. **Identidad del paciente**: la consulta de estado pide código + documento, y el enlace privado pide el documento. Quien tenga ambos puede cancelar o mover una solicitud. Para producción se recomienda un código de un solo uso al teléfono registrado.
3. **Abuso del portal**: hay límite por IP, por paciente y detección de duplicados, pero no CAPTCHA ni verificación del teléfono.
4. **Sin doble factor** para el personal ni bloqueo de cuenta por intentos fallidos (solo límite por IP).
5. **El paciente no puede cambiar de sede** desde su enlace privado (sí de fecha, hora y profesional).
6. **Cambiar el horario de una sede** no revisa los horarios de profesionales ya registrados fuera del nuevo horario.
7. **Vista móvil** implementada pero no revisada en un dispositivo real.
8. **Sin pruebas automatizadas de interfaz**, de accesibilidad formal ni de carga.
9. **Sin reportes exportables** ni exportación de auditoría.
10. Nombres técnicos heredados: la tabla `specialties` es el catálogo de servicios y la ruta del panel es `/admisiones` (ver `DECISIONES.md`).

## 6. Habilidades (skills) solicitadas

No existen como skills instalados en este entorno `brand-guidelines`, `healthcare-privacy`, `secure-development`,
`database-design`, `software-architecture`, `qa-testing`, `accessibility` ni `deployment`. **No se simula su
ejecución**: se aplicaron sus principios directamente en el código y quedan documentados aquí y en `ARQUITECTURA.md`.
Sí están disponibles y pueden ejecutarse cuando se pida: revisión de seguridad (`security-audit`, `/security-review`)
y revisión de código (`/code-review`). La auditoría de seguridad completa no se ejecutó (tiene costo y conviene
hacerla con el sistema ya corriendo contra una base de datos).
