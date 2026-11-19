# SALUTIS — Guion de demostración (5–10 min)

Datos **ficticios** (marcados «(ejemplo)» / «Demo»). Ambiente local: `npm run db:local` (base), `npm run dev` en `server/` y en `web/`;
portal en http://localhost:5173. Para la demo, en el entorno: `DEMO_MODE=true`, `CAPTCHA_MODE=off`, `MFA_ENFORCE=off`.

## Recorrido
1. **Portal del paciente** (`/`): agendar en 4 pasos (servicio → sede/profesional → fecha y hora → datos). Se obtiene un código de solicitud.
2. **Consultar estado** (`/consultar`): código + documento. Enlace privado `/cita/<token>` para ver, reprogramar o cancelar (mín. 2 h antes).
3. **Panel de Admisiones** (`/admisiones`), usuario `admision01` / `Admision01*Demo`: solicitudes pendientes, confirmar o reprogramar,
   calendario, registro manual en SaludSystem12, cita creada por teléfono/mostrador.
4. **Bandeja de conversaciones** (administrador `admin01` / `Admin01*Demo`): un asesor toma una conversación, responde y la devuelve al asistente.
5. **Vista móvil:** reducir la ventana o usar el modo dispositivo del navegador (Pixel 7).

## Qué decir con claridad (no prometer de más)
- Es un **prototipo técnico con datos ficticios**. No hay pacientes reales.
- **WhatsApp, IA y SaludSystem12 NO están conectados a servicios reales.** El agente está construido y probado en simulación, **apagado por defecto**,
  listo para un piloto controlado con teléfonos del equipo.
- Falta, y depende de la clínica: aprobación jurídica (transferencia internacional de datos), textos de autorización, cuentas de Meta y OpenAI,
  catálogo real de servicios, sedes y profesionales.
- Verificación: 41 pruebas unitarias, 166 de integración y 16 de navegador (incluye móvil), todas en verde.

## Plan de piloto (propuesta)
Staging con HTTPS → OTP por WhatsApp con un teléfono del equipo → agente solo para `AGENT_PILOT_PHONES` → evaluación con el modelo real → decisión.
Detalle en `docs/AUDITORIA-AGENTE.md`, `docs/STAGING.md` y `docs/PENDIENTES.md`.
