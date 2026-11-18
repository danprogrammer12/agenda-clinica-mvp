-- =====================================================================
-- SALUTIS — 013 · Fase 6: el agente llama a OpenAI FUERA de la transacción
--   agent_pending_message_id  mensaje del paciente cuya respuesta del agente está en curso
--   agent_pending_at          desde cuándo (un barrido recupera las que quedaron atascadas)
--   agent_version             contador: cada mensaje del paciente lo incrementa, y una respuesta tardía solo se aplica si su versión sigue vigente
-- Sin datos de pacientes.
-- =====================================================================
ALTER TABLE conversations
  ADD COLUMN agent_pending_message_id BIGINT,
  ADD COLUMN agent_pending_at         TIMESTAMPTZ,
  ADD COLUMN agent_version            INT NOT NULL DEFAULT 0;
