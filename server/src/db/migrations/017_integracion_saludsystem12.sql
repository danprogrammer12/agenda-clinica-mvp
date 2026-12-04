-- 017 · Integración con SaludSystem12 y asignación equitativa de odontólogo.
-- Todo lo que depende de SaludSystem12 (cédulas de médicos, códigos CUPS, EPS, turnos ocupados, cola de envío)
-- queda como DATO administrable; ningún valor está escrito en el código.

-- ---------- Códigos del profesional en SaludSystem12 ----------
-- Un mismo doctor puede tener varias agendas en SaludSystem12 (p. ej. 37745731, 377457311, 377457312).
CREATE TABLE professional_external_codes (
  id              SERIAL PRIMARY KEY,
  professional_id INT         NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
  system          VARCHAR(20) NOT NULL DEFAULT 'SALUDSYSTEM12' CHECK (system IN ('SALUDSYSTEM12')),
  code            VARCHAR(20) NOT NULL CHECK (code ~ '^[A-Za-z0-9-]{3,20}$'),   -- citas01.codigo_Med
  is_primary      BOOLEAN     NOT NULL DEFAULT FALSE,                          -- agenda en la que se registran las citas nuevas
  active          BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT professional_external_codes_unique UNIQUE (system, code)
);
CREATE UNIQUE INDEX professional_external_codes_primary_idx
  ON professional_external_codes(professional_id) WHERE is_primary AND active;
CREATE INDEX professional_external_codes_prof_idx ON professional_external_codes(professional_id);

-- ---------- CUPS del servicio ----------
ALTER TABLE specialties
  ADD COLUMN saludsystem_cups_first   VARCHAR(20) CHECK (saludsystem_cups_first   ~ '^[A-Za-z0-9-]{4,20}$'),  -- consulta de primera vez
  ADD COLUMN saludsystem_cups_control VARCHAR(20) CHECK (saludsystem_cups_control ~ '^[A-Za-z0-9-]{4,20}$');  -- consulta de control

-- ---------- EPS / convenios ----------
CREATE TABLE payers (
  id                     SERIAL PRIMARY KEY,
  institution_id         INT          NOT NULL REFERENCES institutions(id) DEFAULT 1,
  name                   VARCHAR(120) NOT NULL,
  saludsystem_admin      VARCHAR(20)  NOT NULL CHECK (saludsystem_admin ~ '^[A-Za-z0-9-]{1,20}$'),  -- citas01.admin
  active                 BOOLEAN      NOT NULL DEFAULT TRUE,
  portal_bookable        BOOLEAN      NOT NULL DEFAULT TRUE,    -- FALSE: no se ofrece en el portal; solo admisiones
  requires_authorization BOOLEAN      NOT NULL DEFAULT FALSE,   -- admisiones debe registrar la autorización antes de confirmar
  manual_review          BOOLEAN      NOT NULL DEFAULT FALSE,   -- la solicitud nunca se registra sola en SaludSystem12
  created_at             TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT payers_admin_unique UNIQUE (institution_id, saludsystem_admin)
);
CREATE INDEX payers_institution_idx ON payers(institution_id);

ALTER TABLE appointments
  ADD COLUMN payer_id           INT REFERENCES payers(id),
  ADD COLUMN authorization_no   VARCHAR(30);

-- ---------- Cola de envío a SaludSystem12 ----------
-- NO_APLICA: aún no confirmada. PENDIENTE: lista para enviar. PROCESANDO: tomada por el puente.
-- ENVIADO: registrada en citas01 (saludsystem_ref). ERROR: agotó reintentos; admisiones debe resolver.
ALTER TABLE appointments
  ADD COLUMN saludsystem_sync_status   VARCHAR(12) NOT NULL DEFAULT 'NO_APLICA'
    CHECK (saludsystem_sync_status IN ('NO_APLICA','PENDIENTE','PROCESANDO','ENVIADO','ERROR')),
  ADD COLUMN saludsystem_sync_attempts INT         NOT NULL DEFAULT 0,
  ADD COLUMN saludsystem_sync_error    VARCHAR(300),
  ADD COLUMN saludsystem_next_try_at   TIMESTAMPTZ,
  ADD COLUMN saludsystem_locked_until  TIMESTAMPTZ;
CREATE INDEX appointments_sync_queue_idx ON appointments(saludsystem_next_try_at)
  WHERE saludsystem_sync_status IN ('PENDIENTE','PROCESANDO');

-- ---------- Turnos ocupados en SaludSystem12 (espejo de citas01, solo lectura) ----------
-- Lo llena el puente. Evita ofrecer en el portal un horario que admisiones ya ocupó directamente en SaludSystem12.
CREATE TABLE external_busy_slots (
  id              BIGSERIAL PRIMARY KEY,
  professional_id INT          NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
  start_at        TIMESTAMPTZ  NOT NULL,
  end_at          TIMESTAMPTZ  NOT NULL,
  source_ref      VARCHAR(40)  NOT NULL UNIQUE,      -- citas01.numero
  synced_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT external_busy_slots_order CHECK (end_at > start_at)
);
CREATE INDEX external_busy_slots_range_idx ON external_busy_slots(professional_id, start_at, end_at);

-- ---------- Ajustes administrables ----------
INSERT INTO settings (key, value) VALUES
  ('assignment', '{"mode":"EQUITATIVO","keepSameProfessionalOnControl":true}'),
  ('saludsystem_sync', '{"enabled":false,"intervalSeconds":90,"maxAttempts":6,"saludsystemUser":"SALUTIS"}')
ON CONFLICT (key) DO NOTHING;

-- ---------- Endurecimiento ----------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['professional_external_codes','payers','external_busy_slots'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
  END IF;
END $$;
