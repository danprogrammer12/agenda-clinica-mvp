-- =====================================================================
-- SALUTIS — 009 · Fase 5: conversaciones de WhatsApp con atención humana (sin IA)
--   conversations          una conversación abierta por contacto: estado, asesor, ventana de 24 h
--   conversation_messages  historial: entrantes del paciente y salientes (menú automático o asesor)
-- Los mensajes salientes se envían por la misma cola de comunicaciones (reintentos, estados de entrega).
-- =====================================================================

ALTER TABLE communications DROP CONSTRAINT communications_kind_check;
ALTER TABLE communications ADD CONSTRAINT communications_kind_check CHECK (kind IN ('AUTOMATICA','RECORDATORIO','MANUAL','CONVERSACION'));

CREATE TABLE conversations (
  id                 BIGSERIAL PRIMARY KEY,
  channel            VARCHAR(10)  NOT NULL DEFAULT 'WHATSAPP' CHECK (channel IN ('WHATSAPP')),
  contact            VARCHAR(20)  NOT NULL,                    -- teléfono del paciente en E.164
  contact_name       VARCHAR(120),                             -- nombre de perfil, si el proveedor lo informa (no verificado)
  patient_id         INT REFERENCES patients(id) ON DELETE RESTRICT,  -- solo si el teléfono coincide con el confirmado de UN paciente
  status             VARCHAR(14)  NOT NULL DEFAULT 'BOT'
                       CHECK (status IN ('BOT','ESPERA_ASESOR','ASESOR','CERRADA')),
  assigned_to        INT,                                      -- id del asesor (sin clave foránea; ver 008)
  assigned_at        TIMESTAMPTZ,
  flow_state         JSONB        NOT NULL DEFAULT '{}',       -- contexto del flujo automático (p. ej., intentos sin entender)
  unread_count       INT          NOT NULL DEFAULT 0,
  last_inbound_at    TIMESTAMPTZ,
  window_expires_at  TIMESTAMPTZ,                              -- hasta cuándo se puede responder con texto libre (24 h)
  last_message_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT now(),
  closed_at          TIMESTAMPTZ
);
-- Una sola conversación abierta por contacto.
CREATE UNIQUE INDEX conversations_open_contact_idx ON conversations(channel, contact) WHERE status <> 'CERRADA';
CREATE INDEX conversations_inbox_idx ON conversations(status, last_message_at DESC);
CREATE INDEX conversations_patient_idx ON conversations(patient_id);

CREATE TABLE conversation_messages (
  id                  BIGSERIAL PRIMARY KEY,
  conversation_id     BIGINT      NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,
  direction           VARCHAR(10) NOT NULL CHECK (direction IN ('ENTRANTE','SALIENTE')),
  sender              VARCHAR(10) NOT NULL CHECK (sender IN ('PACIENTE','BOT','ASESOR','SISTEMA')),
  user_id             INT,                                     -- asesor que escribió (si sender = ASESOR)
  message_type        VARCHAR(20) NOT NULL DEFAULT 'text',
  body                TEXT        NOT NULL,
  provider            VARCHAR(20),
  provider_message_id VARCHAR(100),                            -- entrantes: evita procesar dos veces el mismo mensaje
  communication_id    BIGINT REFERENCES communications(id) ON DELETE RESTRICT,   -- salientes: su estado real de envío
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT conversation_messages_provider_unique UNIQUE (provider, provider_message_id)
);
CREATE INDEX conversation_messages_conv_idx ON conversation_messages(conversation_id, created_at, id);

INSERT INTO permissions (code, description) VALUES
  ('conversations:read',  'Ver las conversaciones de WhatsApp con pacientes'),
  ('conversations:reply', 'Atender conversaciones: tomar, responder, devolver al asistente automático y cerrar')
ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code LIKE 'conversations:%'
   WHERE r.code IN ('ADMINISTRADOR','COORDINADOR','ADMISIONISTA')
ON CONFLICT DO NOTHING;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['conversations','conversation_messages']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
  END IF;
END $$;
