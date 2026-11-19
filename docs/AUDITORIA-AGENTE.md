# SALUTIS — Auditoría técnica del asistente de WhatsApp (18-nov-2026)

Auditoría de solo lectura: código, documentación y pruebas locales. No se llamó a ningún servicio externo.
Estado: **construido y probado contra servidores simulados; nunca ha hablado con Meta ni con OpenAI reales.**

## 1. Resumen
No falta código de fondo. Faltan cuentas, credenciales, URL pública con HTTPS, aprobación jurídica y un piloto controlado
con teléfonos del equipo. El agente consulta el catálogo, **propone** reservas y consulta citas. No cancela ni reprograma
(eso pasa a un asesor).

## 2. Implementado y probado (solo con simuladores)
| Tema | Estado |
|---|---|
| Webhook de Meta | Verificación `hub.verify_token` y firma HMAC `x-hub-signature-256` con `timingSafeEqual` |
| Duplicados | Restricción única por proveedor + ID de mensaje |
| Ventana de 24 h | `window_expires_at`; fuera de ella solo plantillas (el asesor recibe 409 en texto libre) |
| Envío | Cola con reintentos y espera creciente (tope 6 h) y clave de idempotencia |
| Atención humana | Estados `BOT`, `ESPERA_ASESOR`, `ASESOR`, `CERRADA`; tomar, responder, devolver, cerrar; bitácora. El agente solo actúa en `BOT` |
| Herramientas del agente | 8 conectadas a la BD: `consultar_servicios`, `consultar_sedes`, `consultar_profesionales`, `consultar_disponibilidad` (datos) y `responder`, `proponer_reserva`, `consultar_mis_citas`, `transferir_a_asesor` (terminales) |
| Confirmación | La hace el servidor con la palabra fija «CONFIRMO» sobre un resumen que arma él |
| Anti prompt-injection | El modelo no redacta texto al paciente (plantillas cerradas); parámetros validados con zod; `tool_choice: required` |
| Límites | 6 msg/min y 40/h por teléfono; 12 turnos y 20.000 tokens por conversación; 200.000 tokens/día global; 6 herramientas por mensaje; concurrencia 4; 15 s |

## 3. Simulado o sin probar con proveedor real
OpenAI (sin modelo por defecto; verificar temperatura y `max_completion_tokens`), Meta Cloud API, Twilio (SMS/OTP),
Resend (correo), baja por «BAJA»/«STOP». SaludSystem12: adaptador **manual**.

## 4. Pendiente
Cancelar y reprogramar por el agente, integración con SaludSystem12, plantillas aprobadas por Meta, banco de evaluación
con el modelo real, proyecto Supabase de SALUTIS (creado, sin migrar), URL pública HTTPS, reinicio del doble factor.

## 5. Riesgos
- **CRÍTICO** — Jurídico: el mensaje del paciente viaja a OpenAI (transferencia internacional de datos); falta aprobación y texto de autorización.
- **CRÍTICO** — Identidad (D16): el teléfono no está confirmado y el documento es el único dato.
- **CRÍTICO** — Infraestructura: sin staging probado en Supabase; sin URL pública.
- **ALTO** — Filtro heurístico de afirmaciones; amplificación de consultas; modelo no elegido.
- **MEDIO** — Retención de conversaciones desactivada; vista móvil solo probada en emulación; sin pruebas de carga.

## 6. Quién puede leer conversaciones y comunicaciones (según migraciones 008 y 009)
| Rol | Conversaciones (`conversations:read/reply`) | Comunicaciones |
|---|---|---|
| Administrador | Sí | Leer, enviar y administrar |
| Coordinador | Sí | Leer, enviar y administrar |
| Admisionista (recepción) | Sí | Leer y enviar |
| Profesional, Consulta | No | No |

## 7. Costos mensuales de referencia (estimación; verificar tarifas vigentes antes de cotizar)
OpenAI con modelo pequeño: pocos USD (el tope de 200.000 tokens/día limita el peor caso). Meta: los mensajes que responden
al paciente dentro de 24 h no se cobran; las plantillas (OTP, recordatorios) sí, por mensaje. Supabase Pro ≈ 25 USD.
Hosting ≈ 5–20 USD. Resend y Turnstile: plan gratuito. Piloto: **≈ 30–60 USD/mes**.

## 8. Plan por etapas
1. **Crítico:** aprobación jurídica y texto de autorización; Supabase exclusivo de SALUTIS (migrar con datos ficticios) y staging con HTTPS.
2. **Crítico:** probar el OTP por WhatsApp con un teléfono del equipo y fijar `PORTAL_VERIFICATION=required`.
3. **Alto:** cuenta de Meta con plantillas aprobadas; cuenta de OpenAI con límite de gasto; piloto solo con `AGENT_PILOT_PHONES`.
4. **Alto:** banco de evaluación con el modelo real y cierre de los hallazgos abiertos de la fase 6.
5. **Medio:** retención, vista móvil en dispositivo real, cancelar y reprogramar por el agente.
6. **Bajo:** integración con SaludSystem12 y pruebas de carga.

## 9. Recomendación
Reutilizar todo lo existente; no reconstruir módulos. No activar el agente con pacientes reales hasta cerrar el punto 1 y
completar el piloto del punto 3.
