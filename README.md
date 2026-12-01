# SALUTIS — Portal de citas

**Clínica Salud Divina de la Costa S.A.S.** · Consulta externa odontológica · Proyecto del Área de Sistemas

Dos entornos sobre una misma API:

- **Portal público** (`/`): el paciente consulta los servicios, diligencia el formulario y envía una **solicitud** de cita.
- **Panel administrativo** (`/admisiones`): el personal autorizado revisa cada solicitud y la confirma, reprograma, rechaza o pide información.

> **Regla central:** el paciente no reserva ni confirma. Toda solicitud nace *Pendiente de revisión* y solo se
> convierte en cita cuando un usuario administrativo la confirma.

> ⚠️ **Estado actual:** prototipo publicado como entorno de pruebas (staging). Probado con bases de datos temporales y
> datos ficticios; sin proveedores reales de mensajería ni aprobación jurídica de los textos. No usar con datos reales
> de pacientes. Detalle en [`docs/PENDIENTES.md`](docs/PENDIENTES.md) y [`docs/DESPLIEGUE.md`](docs/DESPLIEGUE.md).

| Documento | Contenido |
|---|---|
| [`docs/SEGUIMIENTO.md`](docs/SEGUIMIENTO.md) | Fases, tareas, estado, bloqueos y criterios de aceptación |
| [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md) | Arquitectura, modelo de datos, estados, disponibilidad, API, roles, seguridad, despliegue |
| [`docs/PENDIENTES.md`](docs/PENDIENTES.md) | Definiciones institucionales pendientes y limitaciones conocidas |
| [`docs/DECISIONES.md`](docs/DECISIONES.md) | Decisiones técnicas y su motivo |

---

## 1. Requisitos

- Node.js 22 o superior.
- PostgreSQL 14 o superior. Opciones:
  - un proyecto de **Supabase** (Connect → *Session pooler*), o
  - cualquier PostgreSQL propio, o
  - para desarrollo, un PostgreSQL local sin instalar nada en el equipo:
    `npm --prefix server install --save-dev embedded-postgres` y luego `npm run db:local`.

## 2. Instalación

```powershell
npm run install:all
Copy-Item server/.env.example server/.env      # y completar DATABASE_URL y JWT_SECRET
```

`JWT_SECRET`: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

El frontend no conoce la base de datos ni ningún secreto: solo el backend tiene la cadena de conexión.

## 3. Base de datos

```powershell
npm run db:status        # solo lectura: migraciones aplicadas y registros por tabla
npm run db:migrate       # crea o actualiza las tablas, roles y permisos
```

**Ambiente real (sin datos ficticios):** crear el primer administrador y registrar todo desde el panel.

```powershell
# La contraseña se pide oculta (dos veces). No se acepta como argumento ni como variable de entorno.
# Solo CREA: si el usuario ya existe se rechaza y no se modifica nada. La institución es obligatoria.
npm run db:create-admin -- --institution=principal --username=<usuario> --full-name="<Nombre Apellido>"
```
Sin terminal (automatización): `--password-stdin --yes` y la contraseña por la entrada estándar. Ver `docs/DESPLIEGUE.md`.

**Ambiente de demostración:** recrea las tablas y carga datos ficticios marcados como «(ejemplo)» / «Demo».
Borra todo lo anterior y no se ejecuta en producción.

```powershell
npm run db:reset         # y en server/.env: DEMO_MODE=true para mostrar el aviso en el portal
```

## 4. Ejecución

```powershell
npm run dev:api          # API en http://localhost:4000
npm run dev:web          # interfaz en http://localhost:5173 (otra terminal)
```

Un solo proceso (demostración o producción): `npm run build` y luego `npm start` → http://localhost:4000

| URL | Uso |
|---|---|
| `/` | Landing institucional |
| `/agendar` | Formulario de solicitud de cita |
| `/consultar` | Consultar el estado de una solicitud (código + documento) |
| `/cita/<enlace>` | Enlace privado del paciente: ver, cambiar o cancelar |
| `/privacidad`, `/terminos` | Aviso de privacidad y términos (borradores) |
| `/admisiones` | Panel administrativo |

## 5. Pruebas

```powershell
npm test
```

- **Unitarias (37)**: cálculo de turnos, máquina de estados, TOTP (vectores del RFC 6238), cifrado y registros. No necesitan base de datos.
- **Integración (91)**: flujo de solicitud, disponibilidad, permisos, pacientes, enlace privado, trazabilidad y sesiones,
  verificación del teléfono por código (OTP) con los escenarios de suplantación, CAPTCHA, límites compartidos, «No asistió»,
  autorización verbal, doble factor y bloqueo de cuentas. Usan una base
  **desechable**: `TEST_DATABASE_URL` o un PostgreSQL temporal si está instalado `embedded-postgres`. Nunca usan
  `DATABASE_URL`. Si no hay ninguna, se omiten y el ejecutor lo dice (con `REQUIRE_INTEGRATION=true`, falla).

### Verificación del teléfono y suplantación (hallazgo de seguridad 2026-11-17)

Quien solo conocía el documento de un paciente podía agotar su cupo de solicitudes y dejar autorizaciones de datos a su nombre.
Desde la migración 005:

- El paciente puede verificar su teléfono con un **código de un solo uso** (WhatsApp o SMS) antes de enviar la solicitud.
- Cada solicitud tiene un **nivel de verificación**: `PERSONAL`, `OTP_TITULAR`, `OTP_OTRO_TELEFONO` o `SIN_VERIFICAR`.
  Solo `PERSONAL` y `OTP_TITULAR` cuentan en el cupo del paciente y registran su autorización de tratamiento de datos.
- Lo no atribuible al titular tiene un tope propio por documento (sin importar el teléfono) y no bloquea al titular.
- Desde el portal nadie cambia los datos de contacto ya confirmados de un paciente.
- **Verificar un teléfono no prueba la identidad del titular**; el panel lo advierte.
- Mientras no haya proveedor de WhatsApp o SMS, el portal no ofrece verificar: todas las solicitudes en línea quedan «sin verificar».

Detalle, pruebas y limitaciones: `docs/SEGUIMIENTO.md` (Revisión de seguridad) y `docs/PENDIENTES.md`.

### Otras verificaciones

```powershell
npm --prefix server run lint      # ESLint del backend
npm --prefix web run lint         # ESLint del frontend
npm --prefix web run build
npm --prefix web run test:e2e     # pruebas de interfaz (Playwright con Edge/Chrome instalados; base temporal)
npm --prefix server run check:prod  # requisitos de producción con las variables del entorno cargadas
```

La integración continua (`.github/workflows/ci.yml`) ejecuta todo lo anterior en cada cambio.

## 6. Usuarios de demostración

Solo existen después de `npm run db:reset`. Deben eliminarse en cualquier ambiente compartido.

| Rol | Usuario | Contraseña |
|---|---|---|
| Administrador | `admin01` | `Admin01*Demo` |
| Coordinador | `coord01` | `Coord01*Demo` |
| Recepción | `admision01`, `admision02` | `Admision01*Demo`, `Admision02*Demo` |
| Profesional | `prof01` | `Prof01*Demo` |
| Consulta | `consulta01` | `Consulta01*Demo` |

Pacientes ficticios: documentos `99000001` a `99000020`.

## 7. Puesta en marcha con datos reales (orden)

1. **Sedes** → crear la sede y su horario de atención.
2. **Servicios** → registrar el catálogo odontológico (nombre, descripción, duración).
3. **Profesionales** → crear, asociar servicios y sedes, y definir su horario semanal.
4. **Disponibilidad** → festivos, días no laborables, ausencias.
5. **Usuarios y permisos** → un usuario por persona.
6. Logotipo oficial: ya está en `web/public/brand/logo.png` (ver `LEEME.md` en esa carpeta para reemplazarlo o agregar la versión clara).

Mientras falte algo de lo anterior, el portal no ofrece horarios y lo indica; el Inicio del panel muestra qué falta.

## 8. Recorrido de demostración

1. `/` → *Solicitar una cita* → datos → servicio → sede y profesional → fecha y horario → enviar.
2. El comprobante muestra el código `SOL-000NNN` y el estado **Pendiente de revisión**.
3. `/consultar` con el código y el documento → sigue *Pendiente de revisión*.
4. `/admisiones` como `admision01` → la solicitud aparece en *Solicitudes pendientes de revisión* y en el **Calendario** (con trama: sin confirmar).
5. Abrirla → **Aprobar y confirmar** → ahora es *Confirmada*; el historial muestra quién y cuándo.
6. Probar *Reprogramar*, *Solicitar información*, *Rechazar*, *Cancelar* y *Observación* en otras solicitudes.
7. Como `admin01`: *Disponibilidad* → registrar un festivo y ver que el portal deja de ofrecer ese día; *Auditoría* → cada acción con su autor.
8. Como `prof01`: solo ve su propia agenda. Como `consulta01`: ve pero no modifica.

## 9. Stack

| Capa | Tecnología |
|---|---|
| Interfaz | React 18, React Router, FullCalendar 6, CSS propio |
| API | Node.js, Express, Zod, helmet, express-rate-limit |
| Autenticación | JWT en cookie `httpOnly` + `SameSite=Strict`; contraseñas con bcrypt |
| Base de datos | PostgreSQL con driver `pg` y migraciones SQL |

## 10. Integraciones

| Sistema | Estado |
|---|---|
| WhatsApp | **No integrado.** Los eventos quedan en cola (`SIN_CANAL`); no se envía ni se simula ningún mensaje |
| Comunicaciones (WhatsApp, SMS, correo) | **Implementadas y probadas contra servidores simulados; ninguna probada contra el proveedor real.** Cola con estados reales, reintentos, webhooks con firma y recordatorios. Detalle y activación: [`docs/INTEGRACIONES.md`](docs/INTEGRACIONES.md) |
| Verificación OTP (WhatsApp / SMS) | **Preparada, sin proveedor.** Adaptadores para la Cloud API de Meta y Twilio escritos pero **no probados** contra los proveedores. Sin credenciales el portal no ofrece verificar y las solicitudes quedan «sin verificar». Variables en `server/.env.example` |
| SaludSystem12 / Infotec | **No integrado.** El personal digita la cita en SaludSystem12 y deja constancia en SALUTIS |

Qué definir con INFOTEC y para WhatsApp: [`docs/PENDIENTES.md`](docs/PENDIENTES.md) §4.

## 11. Material de referencia en el repositorio

`SALUTIS/` y `Salud Divina — Citas.html` (prototipo visual estático anterior, sin backend) se retiraron del repositorio el 18-nov-2026. Siguen en el historial de git: commit `c5b05ec`.
