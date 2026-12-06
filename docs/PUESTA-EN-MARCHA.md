# Puesta en marcha: SaludSystem12 y WhatsApp

Estado: el código está probado contra clientes simulados. **Los scripts SQL Server nunca se han ejecutado.**

## 0. Antes de publicar esta versión
- Migración 018 (`npm run release -- --dry-run`, luego `--migrate`), con respaldo previo.

## 1. Probar los scripts (base de pruebas, nunca producción)
1. Pedir a Infotec una copia de pruebas de SDIVINA, o el script **solo de estructura** de: citas01, citas01_cancelada,
   paciente, medicos01, medicoshora_variable, procedimientos, admin.
2. Ejecutar `server/sql/saludsystem12/03_verificacion.sql`, consultas 1, 2 y 4 a 7 (solo lectura).
   **Importante:** el procedimiento rechaza (sin reintento) toda hora que no sea un `inicio` exacto de
   `medicoshora_variable`. Con la consulta 5, dejar en Salutis el horario, la duración y el intervalo de cada profesional
   iguales a esos turnos.
3. Ejecutar `01_sp_salutis_crear_cita.sql` y la consulta 3 (simulación, no escribe).
4. Con `@simular=0` y un paciente ficticio, crear una cita y verla desde SaludSystem12.
5. Ejecutar `02_login_puente.sql` con una clave propia.
6. Confirmar con Infotec cómo queda una cita cancelada (columna `estado` / citas01_cancelada).

## Primera prueba: ver en el calendario lo ya programado (solo lectura)
1. Ejecutar `server/sql/saludsystem12/00_solo_lectura.sql` (con una clave propia).
2. En el panel → SaludSystem12, poner el código de agenda de al menos un profesional.
3. En el equipo del puente (sección 2): `npm run bridge -- --check` y luego `npm run bridge -- --solo-lectura`.
4. Panel → Calendario: aparecen en gris. `--solo-lectura` nunca envía citas.
5. Para ver también al paciente (nombre, documento, teléfono y convenio): ejecutar `05_sp_salutis_citas_paciente.sql` en SSMS. El conector la usa sola en la vuelta siguiente; sin ella sigue mostrando solo el turno. Se apaga con `PUT /api/staff/saludsystem/settings {"patientData":{"enabled":false}}`.

## 2. Equipo del puente (dentro de la clínica)
El portal en la nube no alcanza el SQL Server: el puente corre en un equipo de la clínica. El puerto 1433 no se abre a internet.
1. Node 22, copia del proyecto y `npm ci` en `server/`.
2. `server/.env` (no versionado) con `DATABASE_URL` (rol `salutis_app`, crear con `npm run db:app-role`), `JWT_SECRET` (el proceso no arranca sin él), la configuración
   de base de datos que exige la API y `SALUDSYSTEM_SQL_SERVER`, `SALUDSYSTEM_SQL_DATABASE`, `SALUDSYSTEM_SQL_USER`,
   `SALUDSYSTEM_SQL_PASSWORD`.
3. `npm run bridge -- --check` hasta que todo salga con ✔.
4. `npm run bridge`, programado para arrancar con el equipo (Programador de tareas). No usar `npm run worker` allí.

## 3. En el panel → SaludSystem12
1. Registrar las EPS con su código.
2. Código de agenda de cada profesional y CUPS de cada servicio.
3. «Activar envío».

Antes de activar: en Servicios, revisar «Intervalo entre turnos» (vacío = igual a la duración) y, en Disponibilidad, cargar los festivos aprobados por la Clínica.

## 4. Operación diaria (Admisiones)
- Al confirmar una cita, asignarle la **EPS** (y autorización si aplica). Sin EPS no se envía.
- El paciente debe existir en SaludSystem12; el puente no crea pacientes.
- Revisar «Envíos con error» y «Cambios para hacer a mano»: cancelar y reprogramar **no** se replican solos.
  Mientras un cambio esté pendiente, esa cita no se vuelve a enviar.

## 5. WhatsApp (Meta)
1. Cuenta de Meta Business de la clínica, número institucional y token **permanente**.
2. Variables `WHATSAPP_*` en el hosting y URL del webhook de producción guardada en Meta.
3. Plantillas aprobadas por Meta y registradas en Comunicaciones.
4. `npm run probe:providers` y una prueba con un teléfono del equipo.
5. Publicar la app de Meta.

## Pendientes que no resuelve el código
Aviso de privacidad y autorizaciones aprobados, `TRUST_PROXY` validado y CAPTCHA activado.

## Limitaciones conocidas
- `primera_vez` se calcula con las citas de Salutis, no con el historial de SaludSystem12.
- No se envía sede ni centro de costo a citas01.
