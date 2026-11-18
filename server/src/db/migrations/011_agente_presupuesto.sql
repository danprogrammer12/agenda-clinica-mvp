-- =====================================================================
-- SALUTIS — 011 · Fase 6: tope diario de consumo del agente (todas las conversaciones)
--   agent_usage  tokens y llamadas a OpenAI por día (hora de Bogotá). Sin datos de pacientes ni de mensajes.
-- Complementa los topes por conversación (010): cada número nuevo abre otra conversación, así que el gasto total necesita su propio límite.
-- =====================================================================
CREATE TABLE agent_usage (
  day     DATE   PRIMARY KEY,
  tokens  BIGINT NOT NULL DEFAULT 0,
  calls   INT    NOT NULL DEFAULT 0
);
ALTER TABLE agent_usage ENABLE ROW LEVEL SECURITY;
