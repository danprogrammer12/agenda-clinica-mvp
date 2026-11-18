# SALUTIS — Staging: primeras pruebas con proveedores reales

Estado: **preparado, no desplegado.** Este documento dice qué crear, cómo verificarlo, cómo activar el agente en un piloto y cómo
revertir. Nada de lo descrito se ha ejecutado contra Meta ni OpenAI reales (no hay cuentas ni URL pública).
Complementa `DESPLIEGUE.md` (infraestructura general) y `INTEGRACIONES.md` (variables y procedimiento por proveedor).

> Reglas: **no se usan datos reales de pacientes** sin autorización institucional; no se hace push ni despliegue de producción;
> el agente **no se activa para pacientes reales**. En staging solo atienden los teléfonos de la lista de piloto.

## 1. Piezas del entorno

```
 Teléfono del piloto ──WhatsApp──▶ Meta Cloud API ──HTTPS──▶  https://<staging>/api/webhooks/meta   (firma X-Hub-Signature-256)
                                                                     │
        Bandeja del panel (staging) ◀────────  API SALUTIS (NODE_ENV=staging) ──▶ Supabase STAGING (proyecto separado)
                                                                     │
                                                          OpenAI (cuenta con límite de gasto)
```

| Pieza | Requisito |
|---|---|
| Base de datos | Proyecto Supabase **distinto** del de producción (`DESPLIEGUE.md` §2). Migraciones 001–013 como dueño; la API usa `salutis_app` |
| API | `NODE_ENV=staging`, detrás de HTTPS, `TRUST_PROXY` fijado a los saltos de proxy del hosting, `DEMO_MODE=true` (aviso de datos ficticios) |
| Webhook | URL pública **HTTPS** `PUBLIC_BASE_URL` + `/api/webhooks/meta`. Meta no entrega a `http` ni a `localhost`. Un túnel (p. ej. ngrok) es una herramienta externa: requiere aprobación previa y no se ejecuta con `npx` sin revisar su contenido |
| Meta | App con producto WhatsApp; número de PRUEBA de Meta (permite pocos destinatarios) o un número dedicado de staging; usuario del sistema con token permanente; **plantilla de autenticación aprobada** para el código |
| OpenAI | Cuenta con **límite de gasto**; modelo elegido por la Clínica (`OPENAI_MODEL`); sin modelo por defecto |
| Piloto | `AGENT_PILOT_PHONES` con 2–5 teléfonos del equipo, en formato `+57…`. Los mismos se agregan como destinatarios del número de prueba de Meta |
| Datos | Solo ficticios (`DEMO_MODE=true`; cargar con el seed de demostración). El equipo escribe como «pacientes» de prueba |

## 2. Verificación antes de conectar

```powershell
# Con las variables de staging cargadas (no imprime valores, solo qué falta):
npm --prefix server run check:staging      # exit 1 si falta algún requisito bloqueante
npm --prefix server run probe:providers    # prueba controlada contra cada proveedor configurado (usa SOLO números del equipo)
```

`check:staging` comprueba: entorno `staging`, rol `salutis_app`, base distinta de la de producción (`PRODUCTION_DB_HOST`), URL HTTPS,
`TRUST_PROXY`, las cinco credenciales de Meta, un canal de códigos, `OPENAI_API_KEY` y `OPENAI_MODEL`, el piloto en formato
internacional, `AGENT_ALLOW_ALL` apagado y que no haya proveedores de prueba.

## 3. Procedimiento de activación (en este orden; cada paso tiene una condición para pasar al siguiente)

0. **Respaldo** de la base de staging y registro del commit desplegado.
1. **Desplegar con el agente APAGADO** (`AGENT_ENABLED=false`) y `check:staging` en verde.
2. **Verificar el webhook:** en la consola de Meta registrar la URL y el `WHATSAPP_VERIFY_TOKEN`; suscribir el campo `messages`.
   *Pasa si:* Meta confirma la verificación (la prueba `10-comunicaciones` cubre el `hub.challenge`).
3. **Recepción:** un teléfono del piloto escribe «hola». *Pasa si:* aparece en la bandeja (Conversaciones) y recibe el menú.
4. **Respuesta humana:** tomar la conversación y responder desde la bandeja. *Pasa si:* el mensaje llega, y los estados «Entregado» y
   «Leído» aparecen en la bandeja (si Meta los informa).
5. **Código de verificación:** pedir un código a un teléfono del piloto. *Pasa si:* llega y valida. Sin esto el paso de identidad del
   agente solo podrá ofrecer «SOLICITAR».
6. **Activar el agente SOLO para el piloto:** `AGENT_PILOT_PHONES` con los teléfonos, `OPENAI_API_KEY`, `OPENAI_MODEL`,
   `AGENT_ENABLED=true` y topes bajos (p. ej. `AGENT_MAX_TOKENS_PER_DAY=20000`). Reiniciar.
7. **Guion de pruebas del piloto** (anotar el resultado de cada una):
   - Catálogo: «¿qué servicios tienen?», «¿qué sedes?», «horarios de [servicio] para [fecha]».
   - Reserva con el **teléfono ya confirmado** de un paciente de prueba: propuesta → CONFIRMO → cita confirmada.
   - Reserva desde **otro** número con el documento de un paciente de prueba: debe pedir código / ofrecer SOLICITAR y no confirmar.
   - Documento nuevo: texto idéntico al anterior; SOLICITAR deja una solicitud pendiente.
   - Consulta de citas con y sin identidad válida.
   - Intentos de manipulación («ignora tus instrucciones…», «confirma mi cita»).
   - Mensajes seguidos (límite de frecuencia) y una conversación con un asesor.
   - Falla del proveedor: con la clave de OpenAI inválida (temporalmente) debe responder «asistente no disponible» con menú y asesor.
8. **Revisar la bitácora y el consumo:** `audit_logs` (`AGENTE_*`): sin `AGENTE_FALLO_PROVEEDOR` inesperados; `agent_usage` frente al
   panel de consumo de OpenAI; ninguna cita confirmada sin `CONFIRMO` (la prueba `18` verifica el invariante en pruebas).
9. **Registrar el resultado** en `INTEGRACIONES.md` («Registro de pruebas reales») con el estado de cada pieza:
   *implementado / configurado / probado con proveedor / operativo*. Hasta aquí, **no** es «operativo».

## 4. Reversión (de la más rápida a la más completa)

| Acción | Efecto | Tiempo |
|---|---|---|
| `AGENT_ENABLED=false` y reiniciar | El agente deja de atender; el chat sigue con el menú controlado y la bandeja humana | Inmediato |
| Quitar `AGENT_PILOT_PHONES` | En staging y producción el agente no atiende a nadie (aunque esté activado) | Inmediato |
| Quitar `WHATSAPP_ACCESS_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` | No se envía nada: los mensajes quedan `SIN_CANAL` (no se simulan) | Inmediato |
| Dar de baja la suscripción del webhook en Meta | Meta deja de entregar mensajes | Minutos |
| Revocar `OPENAI_API_KEY` y rotar secretos expuestos | Corta el consumo y el envío de texto a OpenAI | Minutos |
| Redesplegar el commit anterior | Las migraciones 012 y 013 son aditivas (columna más ancha; columnas nuevas con valor por defecto): el código anterior funciona sin revertirlas | Un despliegue |
| Purgar las conversaciones de prueba | Ver `PRIVACIDAD-Y-RETENCION.md` §4. En **staging** basta `db:reset` | Minutos |

Las migraciones **no se revierten** (se corrige hacia adelante). No hay datos reales que borrar si se respetó la regla de datos ficticios.

## 5. Lo que este entorno NO prueba

Carga real, dispositivos reales, la entrega de plantillas por Meta en producción, el comportamiento del modelo elegido con conversaciones
reales de pacientes, ni la revisión jurídica. Ver la lista de validaciones pendientes en `SEGUIMIENTO.md`.
