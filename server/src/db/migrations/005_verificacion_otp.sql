-- =====================================================================
-- SALUTIS — 005 · Verificación del teléfono por código de un solo uso (OTP)
-- Cierra el hallazgo de seguridad del 2026-11-17 (ver docs/SEGUIMIENTO.md):
-- quien solo conoce el documento de un paciente no puede agotar su cupo, alterar sus datos
-- de contacto ni dejar registrada a su nombre una autorización de tratamiento de datos.
--
-- Tres conceptos separados:
--   1. phone_verifications: prueba de que quien solicita controla un teléfono (NO prueba identidad).
--   2. appointments.verification: nivel de confianza de cada solicitud (estado diferenciado).
--   3. consent_records: la autorización del titular solo se registra con evidencia de verificación.
-- =====================================================================

-- ---------- 1. Verificaciones del teléfono ----------
CREATE TABLE phone_verifications (
  id                  BIGSERIAL PRIMARY KEY,
  public_id           VARCHAR(32)  NOT NULL UNIQUE,          -- identificador opaco que ve el portal
  document_type       VARCHAR(3)   NOT NULL,
  document_number     VARCHAR(20)  NOT NULL,
  phone               VARCHAR(20)  NOT NULL,                  -- formato E.164 (+57…)
  channel             VARCHAR(10)  NOT NULL CHECK (channel IN ('WHATSAPP','SMS')),
  code_hash           CHAR(64)     NOT NULL,                  -- HMAC-SHA256: el código nunca se guarda en claro
  status              VARCHAR(12)  NOT NULL DEFAULT 'CREADA'
                        CHECK (status IN ('CREADA','ENVIADA','NO_ENVIADA','REEMPLAZADA','BLOQUEADA','VERIFICADA','USADA')),
  attempts            INT          NOT NULL DEFAULT 0,
  max_attempts        INT          NOT NULL,
  expires_at          TIMESTAMPTZ  NOT NULL,
  verified_at         TIMESTAMPTZ,
  token_hash          CHAR(64)     UNIQUE,                    -- comprobante de verificación (un solo uso)
  token_expires_at    TIMESTAMPTZ,
  used_at             TIMESTAMPTZ,
  appointment_id      INT          REFERENCES appointments(id) ON DELETE RESTRICT,
  provider            VARCHAR(20),
  provider_message_id VARCHAR(100),
  send_error          VARCHAR(200),
  ip                  VARCHAR(45),
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX phone_verifications_document_idx ON phone_verifications(document_type, document_number, created_at);
CREATE INDEX phone_verifications_phone_idx ON phone_verifications(phone, created_at);

-- ---------- 2. Pacientes: el teléfono registrado tiene un origen verificable ----------
-- Un paciente creado desde una solicitud sin verificar NO tiene autorización registrada.
ALTER TABLE patients ALTER COLUMN data_consent_at DROP NOT NULL;
ALTER TABLE patients ALTER COLUMN consent_version DROP NOT NULL;
ALTER TABLE patients
  ADD COLUMN phone_verified_at          TIMESTAMPTZ,
  ADD COLUMN phone_verification_method  VARCHAR(20)
    CHECK (phone_verification_method IN ('OTP_WHATSAPP','OTP_SMS','PERSONAL'));
-- Datos existentes: el teléfono de quien tuvo una cita creada por el personal se considera confirmado por el personal.
UPDATE patients p SET phone_verified_at = p.created_at, phone_verification_method = 'PERSONAL'
 WHERE EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = p.id AND a.channel = 'ADMISIONES');

-- ---------- 3. Solicitudes: nivel de verificación (estado diferenciado) ----------
--   PERSONAL              creada por el personal, que habló con el paciente
--   OTP_TITULAR           código verificado en el teléfono registrado del paciente (o primer registro)
--   OTP_OTRO_TELEFONO     código verificado en un teléfono DISTINTO del registrado
--   SIN_VERIFICAR         sin código: no consume el cupo del paciente ni registra autorización a su nombre
ALTER TABLE appointments
  ADD COLUMN verification VARCHAR(20) NOT NULL DEFAULT 'SIN_VERIFICAR'
    CHECK (verification IN ('PERSONAL','OTP_TITULAR','OTP_OTRO_TELEFONO','SIN_VERIFICAR')),
  ADD COLUMN phone_verification_id BIGINT REFERENCES phone_verifications(id) ON DELETE RESTRICT,
  -- Versión del texto que aceptó QUIEN ENVIÓ una solicitud no atribuible al titular (no es la autorización del titular).
  ADD COLUMN declared_consent_version VARCHAR(20);
UPDATE appointments SET verification = 'PERSONAL' WHERE channel = 'ADMISIONES';
CREATE INDEX appointments_patient_verification_idx ON appointments(patient_id, verification);

-- ---------- 4. Autorizaciones con evidencia ----------
-- Toda autorización recibida por el portal debe estar respaldada por una verificación del teléfono.
-- NOT VALID: se exige a los registros nuevos; los históricos (solo inserción) no se modifican.
ALTER TABLE consent_records ADD COLUMN phone_verification_id BIGINT REFERENCES phone_verifications(id) ON DELETE RESTRICT;
ALTER TABLE consent_records ADD COLUMN ip VARCHAR(45);
ALTER TABLE consent_records ADD CONSTRAINT consent_records_portal_requiere_verificacion
  CHECK (channel <> 'PORTAL' OR phone_verification_id IS NOT NULL) NOT VALID;

-- Autorizaciones históricas del portal (antes de la 005) no tienen evidencia de que las diera el titular.
-- No se borran (registro de solo inserción): el panel las muestra como «sin evidencia de verificación».
-- La fecha de autorización vigente del paciente solo se conserva si tiene alguna autorización con evidencia.
UPDATE patients p SET data_consent_at = NULL, consent_version = NULL
 WHERE data_consent_at IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM consent_records c
                    WHERE c.patient_id = p.id AND c.consent_type = 'TRATAMIENTO_DATOS' AND c.granted
                      AND (c.channel <> 'PORTAL' OR c.phone_verification_id IS NOT NULL));

-- ---------- Endurecimiento para Supabase (igual que en 001, 003 y 004) ----------
ALTER TABLE phone_verifications ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
  END IF;
END $$;
