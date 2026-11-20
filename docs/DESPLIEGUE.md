# SALUTIS — Infraestructura y despliegue

Estado: **preparado, no desplegado.** Ningún entorno compartido existe todavía. Este documento dice qué crear, en qué
orden y cómo verificarlo. Nada de lo descrito se ha ejecutado contra un proveedor real, salvo que se indique.

> Regla: no se despliega a producción ni se cargan datos reales de pacientes sin la autorización explícita del
> responsable del proyecto y de las áreas jurídica y de Sistemas (ver la lista de verificación de la fase 8).

## 1. Entornos

| Entorno | Base de datos | Datos | Quién accede | Variables clave |
|---|---|---|---|---|
| **Desarrollo** | PostgreSQL local (`npm run db:local`, puerto 54329) | Ficticios (`db:reset`) | El equipo | `DEMO_MODE=true`, `CAPTCHA_MODE=off`, `MFA_ENFORCE=off` |
| **Pruebas automatizadas** | PostgreSQL temporal (embedded-postgres), se borra al terminar | Ficticios | CI | Las fija `server/test/run.js` |
| **Staging** | Proyecto Supabase de SALUTIS, **base separada de producción** (otro proyecto o rama) | Ficticios | Equipo + validadores | Igual que producción, con `DEMO_MODE=true` y proveedores en modo de prueba |
| **Producción** | Proyecto Supabase exclusivo de SALUTIS | Reales (solo con autorización) | Personal autorizado | `npm run check:prod` sin bloqueantes |

**Nunca** se usan los proyectos Supabase de CoreFlow ni de SIZO, ni sus credenciales.

## 2. Base de datos (Supabase exclusivo de SALUTIS)

### 2.1 Decisión pendiente: región

La región del proyecto determina dónde se guardan los datos personales. **La elección requiere aprobación jurídica**
(transferencia internacional de datos, Ley 1581 de 2012). Mientras no esté aprobada, no se crea el proyecto de
producción ni se migra ningún dato. Registrar la decisión en `docs/DECISIONES.md` cuando se tome.

### 2.2 Crear el proyecto (lo hace Sistemas)

1. Organización de Supabase propia de la Clínica (no la de CoreFlow ni SIZO).
2. Proyecto `salutis-staging` y, cuando se apruebe la región, `salutis-prod`. Contraseña del dueño larga y aleatoria,
   guardada en el gestor de secretos de la Clínica (nunca en el repositorio ni en chats).
3. **Data API (PostgREST):** SALUTIS no la usa. Recomendado desactivarla o, como mínimo, verificar que las tablas no
   aparecen: todas tienen RLS y los roles `anon` y `authenticated` no tienen permisos (migraciones 001–006 y la prueba 08).
4. **Supabase Auth:** no se usa (el personal se autentica contra la API, con doble factor propio; ver D18).
5. **Storage:** no se usa (SALUTIS no guarda archivos). Si en el futuro se necesitara, bucket **privado** con políticas.
6. Certificado: *Project Settings → Database → SSL* → descargar el CA y configurarlo como `DB_SSL_CA`.
7. Copias de seguridad: confirmar en el plan contratado las copias diarias y, si está disponible, **PITR**
   (recuperación a un punto en el tiempo). Ver §6.

### 2.3 Dos credenciales: dueño y aplicación

| Credencial | Variable | Uso | Privilegios |
|---|---|---|---|
| Dueño (`postgres`) | `DATABASE_ADMIN_URL` | Migraciones, `db:app-role`, `db:create-admin` | Todo. **No** la usa la API |
| `salutis_app` | `DATABASE_URL` | La API en ejecución | Leer/escribir datos; sin DDL; sin editar ni borrar auditoría, historial ni autorizaciones; RLS con política propia; `statement_timeout` de 15 s |

Orden de preparación (con las variables del entorno cargadas):

```powershell
# 1. Migraciones (como dueño)
$env:DATABASE_ADMIN_URL = "postgresql://postgres....:...@...pooler.supabase.com:5432/postgres"
npm --prefix server run db:migrate
# 2. Rol de la aplicación (contraseña aleatoria ≥ 24 caracteres, guardada en el gestor de secretos)
$env:APP_DB_PASSWORD = "<aleatoria>"
npm --prefix server run db:app-role
# 3. Primer administrador
# Pide la contraseña oculta; exige --institution; rechaza usuarios existentes (no los modifica). Muestra el destino y pide confirmar.
npm --prefix server run db:create-admin -- --institution=principal --username=<usuario> --full-name="<Nombre Apellido>"
# 4. La API usa la cadena de salutis_app como DATABASE_URL
```

Conexión: para un servidor de proceso continuo, *Session pooler* (puerto 5432, IPv4) o conexión directa.
Usuario en el pooler de Supabase: `salutis_app.<referencia-del-proyecto>`.

## 3. Hosting de la API

La API es un proceso Node continuo que además sirve el frontend compilado (`web/dist`). Requisitos:

- Proceso persistente (no funciones de corta vida): la API tendrá un **worker** de comunicaciones y recordatorios
  (fase 3) y webhooks de proveedores.
- HTTPS en el dominio institucional y redirección de HTTP a HTTPS.
- Variables de entorno cifradas en la plataforma (no archivos `.env` en el servidor).
- Comprobación de salud: `GET /api/health/ready` (responde 503 si no alcanza la base de datos).
- Cierre ordenado con `SIGTERM` (ya implementado).

**Decisión pendiente:** plataforma de hosting (contenedores administrados, VM de la Clínica u otra). El `Dockerfile` del
repositorio sirve para cualquier plataforma de contenedores. **No se ha construido** (no hay Docker en el equipo de
desarrollo): debe construirse y probarse en staging.

### 3.1 TRUST_PROXY (obligatorio en producción)

Detrás de un balanceador o proxy, la API ve la IP del proxy, no la del cliente. Sin configurarlo, todos los límites por
IP se vuelven globales (un atacante puede bloquear el ingreso del personal); configurado de más, la cabecera
`X-Forwarded-For` se puede falsificar y los límites se evaden.

Calibración en staging:

1. Desplegar con `TRUST_PROXY=1` (un proxy delante, lo más común).
2. Iniciar sesión como administrador y abrir `GET /api/admin/diagnostics/request`.
3. Comparar `ip` con la IP pública real del equipo (cualquier servicio «cuál es mi IP»).
   - Coinciden → correcto.
   - `ip` es una IP privada o del proveedor → hay más saltos: probar `TRUST_PROXY=2`.
   - `forwardedForHops` es 0 → no hay proxy: `TRUST_PROXY=false`.
4. Probar que una cabecera `X-Forwarded-For` inventada **no** cambia `ip`.
5. Anotar el valor y la fecha en `docs/DECISIONES.md`.

## 4. Variables de entorno

Referencia completa y comentada: `server/.env.example`. Validación: `npm --prefix server run check:prod`
(sale con error si falta algún requisito bloqueante). Las claves de proveedores (Meta, Twilio, Resend, OpenAI,
Turnstile) se agregan con cada fase; ver `docs/INTEGRACIONES.md`.

## 5. Monitoreo, registros y alertas

- **Registros:** la API escribe una línea JSON por evento en stdout/stderr (`lib/logger.js`), sin datos personales,
  con `requestId`. La plataforma de hosting los recoge; conservarlos según la política de retención.
- **Disponibilidad:** un monitor externo consulta `/api/health/ready` cada minuto; alerta si falla dos veces seguidas.
- **Alertas sugeridas** (sobre los registros):
  - errores 5xx (`"level":"error"`) por encima de un umbral;
  - `limite_excedido` en ráfaga (posible ataque o `TRUST_PROXY` mal calibrado);
  - `captcha_no_disponible`, `error_no_controlado`;
  - en la bitácora de auditoría: `LOGIN` con resultado `FALLO` repetido, `ACCESO_DENEGADO`, `MFA_DESACTIVAR`.
- **Bitácora funcional:** `audit_logs` (consultable en el panel) es independiente de los registros técnicos.

## 6. Copias de seguridad y recuperación

| Mecanismo | Estado | Cómo |
|---|---|---|
| Copias automáticas de Supabase | **Por confirmar** según el plan | Panel de Supabase → Database → Backups |
| PITR | **Por confirmar** (según plan) | Restaurar a un instante anterior a un incidente |
| Copia lógica propia (adicional) | Documentada, **no probada** (no hay `pg_dump` en el equipo de desarrollo) | `pg_dump --format=custom --no-owner "$DATABASE_ADMIN_URL" -f salutis-AAAAMMDD.dump`, cifrada y guardada fuera de Supabase |

**Simulacro de restauración** (obligatorio antes de producción, en staging):

1. Tomar una copia (automática o `pg_dump`).
2. Restaurarla en un proyecto o base **nueva** (`pg_restore --no-owner --dbname=... salutis-AAAAMMDD.dump`).
3. Ejecutar `npm --prefix server run db:migrate` (debe decir «Migraciones al día»: las sumas coinciden).
4. Ejecutar `npm --prefix server run db:app-role` y apuntar una API de prueba a la base restaurada.
5. Verificar: ingreso del personal, conteos por tabla (`npm run db:status`), una solicitud de punta a punta.
6. Registrar fecha, duración y resultado en `docs/SEGUIMIENTO.md`.

**Recuperación ante incidente:** detener la API (o ponerla en mantenimiento), restaurar a la última copia buena o al
punto PITR, aplicar `db:migrate` y `db:app-role`, verificar con el paso 5, reanudar y documentar el incidente.

## 7. Despliegue controlado

La lista de verificación previa, el plan de reversión y las validaciones posteriores están en la sección
«Despliegue controlado» (fase 8) de este documento, que se completa en esa fase.

## Vercel (staging) — desplegado el 2026-11-18

URL pública: https://agenda-clinica-mvp.vercel.app (proyecto `agenda-clinica-mvp` en la cuenta personal de Vercel; despliegue con `vercel deploy --prod` desde la carpeta, sin enlace a GitHub).

- **Cómo corre**: Vercel construye el `Dockerfile` del repositorio (contenedor: API + frontend compilado, `node server/src/index.js`). No se usa función sin servidor ni `api/` (se probó y se retiró: no empaquetaba las dependencias de `server/`). `vercel.json` solo declara el cron.
- **Entorno**: `APP_ENV=staging` (tiene prioridad sobre `NODE_ENV`, que el contenedor fija en production). Cookies `Secure` en staging y producción.
- **Base de datos**: Supabase de SALUTIS por el **Transaction pooler** (6543) con `DB_POOL_MAX=1`; migraciones por el Session pooler (5432) con `npm run db:migrate`. SSL sin validar el certificado (solo staging con datos ficticios; producción exige `DB_SSL_CA`).
- **Variables en Vercel (producción)**: DATABASE_URL, JWT_SECRET, DATA_ENCRYPTION_KEY, CRON_SECRET, APP_ENV=staging, DEMO_MODE=true, CAPTCHA_MODE=off, MFA_ENFORCE=off, DB_POOL_MAX=1, TRUST_PROXY=1, WEB_ORIGIN, PUBLIC_BASE_URL.
- **Cron**: `GET /api/cron/comunicaciones` con `Authorization: Bearer $CRON_SECRET` (sin secreto: 503; secreto incorrecto: 401). El plan Hobby solo permite cron **diario**.
- **Estado de los datos**: base con las 14 migraciones y SIN datos (catálogo vacío, sin usuarios). No se cargó la demostración porque trae usuarios con claves conocidas y el sitio es público. Falta crear el primer administrador (`npm run db:create-admin`) y cargar servicios, sede y profesionales desde el panel.
- **Antes de activar WhatsApp/agente aquí**: comprobar que el webhook de Meta recibe el cuerpo crudo intacto (firma `x-hub-signature-256`), y decidir si el procesamiento de mensajes entrantes corre en el contenedor (`WORKER_INPROCESS=true`) o por un disparador frecuente.
- **Producción real**: no usar este entorno; exige `NODE_ENV=production` sin `APP_ENV`, rol `salutis_app`, `DB_SSL_CA`, doble factor y CAPTCHA (`npm run check:prod`).

## Tipografía: alojamiento local antes de producción

Hoy `web/index.html` carga **Manrope** (títulos) y **Atkinson Hyperlegible Next/Mono** (texto) desde Google Fonts. Es cómodo en la demostración, pero en producción conviene alojarlas en el propio sitio porque:

- cada visita envía la IP del paciente a un tercero (Google), algo que el aviso de privacidad no declara;
- si Google Fonts no responde, el portal cae a la fuente del sistema y cambia su aspecto;
- evita la dependencia externa en la política de seguridad de contenido (CSP).

Alternativa recomendada (`@fontsource`, sin descargar archivos a mano):

1. En `web/`: `npm i @fontsource-variable/manrope @fontsource/atkinson-hyperlegible-next @fontsource/atkinson-hyperlegible-mono`.
2. En `web/src/main.jsx`, importar los pesos usados: Manrope 600–800; Atkinson Next 400, 500, 600 y 700; Atkinson Mono 400 y 600.
3. Quitar de `web/index.html` los `<link>` a `fonts.googleapis.com` / `fonts.gstatic.com`.
4. Los nombres de familia en `styles.css` (`--font-sans`, `--font-mono`, `--font-display`) no cambian; comprobar que coincidan con los que registra cada paquete.
5. Si se activa una CSP, no hace falta permitir dominios de fuentes externos.

Verificar después con `npm run build`, las pruebas e2e y una captura del portal para confirmar que la tipografía no cambió.
