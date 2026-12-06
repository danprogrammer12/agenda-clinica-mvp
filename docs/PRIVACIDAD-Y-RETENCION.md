# SALUTIS — Privacidad y retención de las conversaciones de WhatsApp

Inventario de qué información se guarda, dónde, por cuánto tiempo, quién puede verla y qué hace (y qué no hace) la purga.
**El plazo de conservación NO está definido y no se fija por decisión técnica:** `CONVERSATION_RETENTION_DAYS=0` (sin purga) hasta que
la Clínica lo apruebe institucionalmente (área jurídica y responsable de datos). Este documento es el insumo para esa decisión.

## 1. Inventario

| Dato | Dónde | Qué contiene | Retención hoy | ¿La purga lo borra? | Quién lo ve |
|---|---|---|---|---|---|
| Mensajes de la conversación | `conversation_messages.body` | Texto del paciente (puede incluir documento, nombres y datos que él escriba), respuestas del sistema y del asesor | Indefinida | **Sí**, si la conversación está CERRADA y vencida | `conversations:read`: Administrador, Coordinador, Admisionista. Cada apertura queda en la bitácora (`VER_CONVERSACION`) |
| Conversación | `conversations` | Teléfono (completo en el detalle, enmascarado en la lista), paciente asociado, estado, asesor | Indefinida | **Sí**, si CERRADA y vencida | Igual |
| Estado del agente | `conversations.agent_state` | Propuesta de cita pendiente: documento, nombres, servicio, sede, fecha; etapa y verificación | Mientras dura la propuesta (15 min); un barrido borra las vencidas | Sí (con la conversación) y por barrido al vencer | Solo servidor (no se expone en la API) |
| Mensajes enviados | `communications.body`, `recipient`, `variables`, `provider_response` | Texto enviado, teléfono, respuesta del proveedor | Indefinida | **Se vacía** (`[eliminado…]`); la fila se conserva para estadísticas | `communications:read`: Administrador, Coordinador, Admisionista |
| Eventos de Meta | `communication_events.payload` | Carga cruda: **texto del paciente y su teléfono**, estados de entrega | Indefinida | **Se reemplaza** por `{"redacted":true}` (entrantes vencidos y los de los envíos purgados) | Solo servidor y propietario de la base |
| Evidencia de confirmación | `appointments.confirmation_evidence` | `messageId` de Meta, la palabra `CONFIRMO` y la hora | Con la cita | **No** (es evidencia de la cita; no contiene el texto libre del paciente) | Quien ve la cita |
| Evidencia de autorización | `consent_records.evidence_note` | Referencia al mensaje de aceptación (id, versión del texto) | Con el registro | **No** (registro histórico, de solo inserción) | Quien ve al paciente |
| Bitácora | `audit_logs` | Acciones (`VER_CONVERSACION`, `AGENTE_*`…): solo identificadores y cantidades, **sin contenido** | Indefinida | **No** (de solo inserción) | `audit:read`: Administrador, Coordinador |
| Verificaciones de teléfono | `phone_verifications` | Teléfono, documento, resumen del código | Indefinida | **No** — *pendiente de decidir* | Solo servidor |
| Pacientes de SaludSystem12 en el calendario | `external_busy_slots.patient_sealed` | Nombre, documento, teléfono y convenio de citas futuras, cifrados | Se reemplaza en cada envío; se borra al cancelarse o pasar la cita | Interruptor `saludsystem_patient_data` | `appointments:read` dentro de su alcance; consulta auditada |
| Consumo del agente | `agent_usage` | Tokens y llamadas por día; sin datos de pacientes | Indefinida | No aplica | `audit:read`/propietario |
| Contadores de frecuencia | `rate_limits` | Clave con **resumen** del teléfono (no el número) | Minutos; se limpian al vencer | Barrido | Solo servidor |
| Texto enviado a OpenAI | Fuera de SALUTIS | Los últimos mensajes de la conversación (hasta 10, 500 caracteres c/u) y resultados de consultas de catálogo. **No** se envía el teléfono ni identificadores internos | **Según los términos de OpenAI** | No | OpenAI. **Pendiente: revisión jurídica** |
| Mensajes en WhatsApp/Meta | Fuera de SALUTIS | Los mensajes viajan por Meta | Según Meta | No | Meta |

## 2. Qué hace la purga (`npm run db:purge-conversations`)

- Se ejecuta con las credenciales del **propietario** de la base: la API (rol de mínimo privilegio) no puede borrar historial.
- Con `CONVERSATION_RETENTION_DAYS=N>0` procesa por lotes las conversaciones **CERRADAS hace más de N días**. Con 0 no hace nada.
- Borra los mensajes y la conversación; vacía el texto, el destinatario y la respuesta del proveedor de los envíos; reemplaza la carga
  cruda de los eventos. La bitácora guarda solo cantidades. Está probada (`15-retencion-y-lectura`).

## 3. Lo que la purga NO alcanza (decisiones pendientes de la Clínica)

1. **Las conversaciones abiertas nunca se cierran solas**, así que la purga no las alcanza. Hace falta decidir una regla de
   cierre por inactividad (p. ej. «sin mensajes durante N días») o que el personal las cierre. No se implementó para no fijar un plazo.
2. `phone_verifications` (teléfono y documento) no tiene purga: decidir su plazo.
3. La evidencia de confirmación, las autorizaciones y la bitácora **no se purgan por diseño** (solo inserción). Confirmar con jurídica
   que conservar identificadores sin el texto libre es compatible con la política.
4. La conservación del lado de **OpenAI** y de **Meta** no la controla SALUTIS.
5. Quién programa la purga (cron del servidor) y cada cuánto.

## 4. Purgar conversaciones de prueba

- **Staging:** `npm --prefix server run db:reset` (datos ficticios; recrea la base) o cerrar las conversaciones y ejecutar la purga con un
  plazo corto **solo en esa base** (`CONVERSATION_RETENTION_DAYS=1`).
- **Producción:** no se purga hasta que exista un plazo aprobado; cualquier purga se ejecuta con aprobación y queda en la bitácora.

## Botón «Contactar por WhatsApp»
El mensaje precargado solo contiene el **código de la solicitud**. Nunca documento, teléfono, nombre, fecha, servicio ni el enlace privado `/cita/<token>`; las plantillas que los incluyan se rechazan al guardarlas y se vuelven a validar cada vez que se muestra el botón. Al abrir WhatsApp el paciente comparte su número con la institución por su propia cuenta de WhatsApp; Salutis no recibe nada de ese contacto salvo lo que Meta entregue por el webhook ya configurado.

## Autorización de contacto y aviso manual
En el portal la autorización de contacto es obligatoria (el servidor la exige) y se limita a informar del estado de la solicitud y de la cita y a enviar recordatorios, por los medios que el paciente registró. Se conserva cuándo, desde dónde y con qué versión del texto se dio (bitácora; y registro de consentimiento si el teléfono se verificó). El aviso manual por WhatsApp usa solo el código, la nueva fecha, la hora y la sede, y exige una autorización aplicable. El texto de la autorización y el apartado 4 del aviso de privacidad están **pendientes de aprobación jurídica** (versión `borrador-2026-11b`).

## La autorización de contacto no prueba la titularidad del teléfono
Autorizar el contacto y ser titular del teléfono son hechos distintos y se validan por separado. Un aviso automático solo sale con autorización vigente (una revocación lo impide), teléfono verificado del paciente (código o confirmación del personal) y un destino idéntico, en formato internacional, al teléfono verificado. Escribir el documento de otra persona con otro número no hereda su autorización. Los motivos de omisión que se guardan no incluyen teléfonos, correos ni documentos. Los textos de autorización siguen **pendientes de aprobación jurídica**.
