-- =====================================================================
-- SALUTIS — 006 · Fase 0: seguridad y estabilización
-- 1. Límites de peticiones persistidos en la BD (válidos con varias instancias).
-- 2. Estado «No asistió».
-- 3. Autorización verbal registrada desde el panel, con responsable y evidencia declarada.
-- 4. Doble factor (TOTP) y bloqueo temporal de cuentas del personal.
-- =====================================================================

-- ---------- 1. Límites de peticiones ----------
CREATE TABLE rate_limits (
  key        VARCHAR(200) PRIMARY KEY,         -- "<limitador>:<ip>"
  hits       INT          NOT NULL,
  reset_at   TIMESTAMPTZ  NOT NULL
);
CREATE INDEX rate_limits_reset_idx ON rate_limits(reset_at);

-- ---------- 2. Estado «No asistió» ----------
ALTER TABLE appointments DROP CONSTRAINT appointments_status_valid;
ALTER TABLE appointments ADD CONSTRAINT appointments_status_valid CHECK (status IN (
  'PENDIENTE','EN_GESTION','INFO_SOLICITADA','CONFIRMADA','REPROGRAMADA',
  'REGISTRADA_EN_SALUDSYSTEM12','ATENDIDA','NO_ASISTIO','RECHAZADA','CANCELADA'));

-- ---------- 3. Autorización verbal ----------
-- channel VERBAL = el paciente autorizó de palabra (llamada, presencial…) y una persona del personal lo registra.
-- No hay prueba técnica de identidad: se guarda quién la registró, cómo ocurrió y una nota obligatoria.
ALTER TABLE consent_records
  ADD COLUMN purpose        VARCHAR(200),
  ADD COLUMN evidence_type  VARCHAR(20)
    CHECK (evidence_type IN ('LLAMADA','PRESENCIAL','VIDEOLLAMADA','MENSAJE_ESCRITO')),
  ADD COLUMN evidence_note  VARCHAR(500);
ALTER TABLE consent_records ADD CONSTRAINT consent_records_verbal_con_responsable
  CHECK (channel <> 'VERBAL' OR (recorded_by IS NOT NULL AND evidence_type IS NOT NULL
                                 AND purpose IS NOT NULL AND char_length(evidence_note) >= 10)) NOT VALID;

INSERT INTO permissions (code, description) VALUES
  ('consents:manage', 'Registrar autorizaciones verbales de pacientes')
ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'consents:manage'
   WHERE r.code IN ('ADMINISTRADOR','COORDINADOR','ADMISIONISTA')
ON CONFLICT DO NOTHING;

-- ---------- 4. Doble factor y bloqueo de cuenta ----------
ALTER TABLE users
  ADD COLUMN mfa_secret_enc        TEXT,          -- secreto TOTP cifrado (AES-256-GCM); nunca en claro
  ADD COLUMN mfa_pending_enc       TEXT,          -- secreto en proceso de activación
  ADD COLUMN mfa_enabled_at        TIMESTAMPTZ,
  ADD COLUMN mfa_recovery_hashes   TEXT[]  NOT NULL DEFAULT '{}',  -- códigos de recuperación (bcrypt), un solo uso
  ADD COLUMN mfa_last_step         BIGINT,        -- último intervalo TOTP aceptado (impide reutilizar un código)
  ADD COLUMN failed_logins         INT     NOT NULL DEFAULT 0,
  ADD COLUMN locked_until          TIMESTAMPTZ;

-- ---------- Endurecimiento para Supabase ----------
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
  END IF;
END $$;
