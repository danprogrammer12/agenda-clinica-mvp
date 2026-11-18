-- =====================================================================
-- SALUTIS — 010 · Fase 6: agente de WhatsApp (límites y propuesta pendiente por conversación)
--   agent_turns / agent_tokens  consumo del agente en la conversación (tope por conversación)
--   agent_state                 propuesta de reserva que espera la confirmación expresa del paciente.
-- Sin datos clínicos: solo la propuesta (servicio, sede, profesional, fecha, hora y datos de identificación que escribió el paciente).
-- =====================================================================
ALTER TABLE conversations
  ADD COLUMN agent_turns  INT   NOT NULL DEFAULT 0,
  ADD COLUMN agent_tokens INT   NOT NULL DEFAULT 0,
  ADD COLUMN agent_state  JSONB NOT NULL DEFAULT '{}';
