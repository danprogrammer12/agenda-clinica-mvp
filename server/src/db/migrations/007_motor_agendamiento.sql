-- =====================================================================
-- SALUTIS — 007 · Fase 2: motor común de agendamiento (portal, panel y WhatsApp)
-- 1. Canal WHATSAPP: reserva y confirmación automática SOLO con evidencia de la confirmación expresa.
-- 2. Niveles de verificación de WhatsApp (el número que escribe es el teléfono verificado; no prueba identidad).
-- 3. Claves de idempotencia: un reintento de red no crea dos citas.
-- 4. Usuario de sistema para el agente de WhatsApp (sin acceso al panel).
-- =====================================================================

-- ---------- 1. Canal WhatsApp ----------
ALTER TABLE appointments DROP CONSTRAINT appointments_channel_valid;
ALTER TABLE appointments ADD CONSTRAINT appointments_channel_valid CHECK (channel IN ('PORTAL','ADMISIONES','WHATSAPP'));

-- Confirmación expresa del paciente (identificador y texto del mensaje, fecha): obligatoria en las citas por WhatsApp.
ALTER TABLE appointments ADD COLUMN confirmation_evidence JSONB;
ALTER TABLE appointments ADD CONSTRAINT appointments_whatsapp_con_confirmacion
  CHECK (channel <> 'WHATSAPP' OR confirmation_evidence IS NOT NULL);

-- ---------- 2. Niveles de verificación ----------
ALTER TABLE appointments DROP CONSTRAINT appointments_verification_check;
ALTER TABLE appointments ADD CONSTRAINT appointments_verification_check CHECK (verification IN (
  'PERSONAL','OTP_TITULAR','OTP_OTRO_TELEFONO','WHATSAPP_TITULAR','WHATSAPP_OTRO_TELEFONO','SIN_VERIFICAR'));

ALTER TABLE patients DROP CONSTRAINT patients_phone_verification_method_check;
ALTER TABLE patients ADD CONSTRAINT patients_phone_verification_method_check
  CHECK (phone_verification_method IN ('OTP_WHATSAPP','OTP_SMS','PERSONAL','WHATSAPP'));

-- Autorización aceptada en la conversación de WhatsApp: debe citar el mensaje que la respalda.
ALTER TABLE consent_records ADD CONSTRAINT consent_records_whatsapp_con_evidencia
  CHECK (channel <> 'WHATSAPP' OR evidence_note IS NOT NULL) NOT VALID;

-- ---------- 3. Idempotencia ----------
CREATE TABLE idempotency_keys (
  scope         VARCHAR(40)  NOT NULL,          -- p. ej. portal-solicitud, whatsapp-reserva
  key           VARCHAR(80)  NOT NULL,
  request_hash  CHAR(64)     NOT NULL,          -- SHA-256 de los datos: la misma clave con otros datos se rechaza
  response      JSONB,                          -- resultado (sin secretos: el enlace privado no se guarda)
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys(created_at);
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;

-- ---------- 4. Usuario de sistema del agente ----------
-- No puede iniciar sesión (inactivo y sin contraseña utilizable). Sus acciones quedan auditadas a su nombre.
INSERT INTO roles (code, name) VALUES ('AGENTE', 'Agente automático (sistema)') ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'appointments:read' WHERE r.code = 'AGENTE'
ON CONFLICT DO NOTHING;
INSERT INTO users (username, full_name, password_hash, role_id, active)
  SELECT 'agente_whatsapp', 'Agente de WhatsApp (sistema)', '!sin-acceso', id, FALSE FROM roles WHERE code = 'AGENTE'
ON CONFLICT (username) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
  END IF;
END $$;
