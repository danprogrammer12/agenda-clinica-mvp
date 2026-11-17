-- =====================================================================
-- SALUTIS — ampliación del modelo para el portal institucional de citas.
-- Agrega sedes, relación profesional↔servicio↔sede, reglas de disponibilidad,
-- nuevos estados de la solicitud, consentimientos y roles.
-- Sigue sin contener información clínica.
--
-- Nota de nombres: la tabla `specialties` es el CATÁLOGO DE SERVICIOS. Se conserva el
-- nombre original para no romper lo que ya funcionaba (ver docs/DECISIONES.md).
-- =====================================================================

-- ---------- Sedes ----------
CREATE TABLE sites (
  id          SERIAL PRIMARY KEY,
  code        VARCHAR(30)  NOT NULL UNIQUE,
  name        VARCHAR(120) NOT NULL,
  address     VARCHAR(200),
  city        VARCHAR(80),
  phone       VARCHAR(30),
  email       VARCHAR(120),
  active      BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Horario de atención de la sede. weekday: 1 = lunes ... 7 = domingo (ISO).
CREATE TABLE site_hours (
  id          SERIAL PRIMARY KEY,
  site_id     INT      NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  weekday     SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  open_time   TIME     NOT NULL,
  close_time  TIME     NOT NULL,
  CONSTRAINT site_hours_time_order CHECK (close_time > open_time)
);
CREATE INDEX site_hours_site_idx ON site_hours(site_id, weekday);

-- ---------- Servicios (tabla specialties) ----------
ALTER TABLE specialties
  ADD COLUMN description      VARCHAR(500),
  ADD COLUMN interval_minutes SMALLINT,          -- cada cuánto inicia un turno; NULL = igual a la duración
  ADD COLUMN updated_at       TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE specialties DROP CONSTRAINT IF EXISTS specialties_slot_minutes_check;
ALTER TABLE specialties
  ADD CONSTRAINT specialties_slot_minutes_check CHECK (slot_minutes BETWEEN 5 AND 240),
  ADD CONSTRAINT specialties_interval_minutes_check CHECK (interval_minutes IS NULL OR interval_minutes BETWEEN 5 AND 240);

-- ---------- Profesionales: varios servicios y varias sedes ----------
CREATE TABLE professional_services (
  professional_id INT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
  specialty_id    INT NOT NULL REFERENCES specialties(id)   ON DELETE CASCADE,
  PRIMARY KEY (professional_id, specialty_id)
);
CREATE INDEX professional_services_specialty_idx ON professional_services(specialty_id);

CREATE TABLE professional_sites (
  professional_id INT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
  site_id         INT NOT NULL REFERENCES sites(id)         ON DELETE CASCADE,
  PRIMARY KEY (professional_id, site_id)
);

INSERT INTO professional_services (professional_id, specialty_id)
  SELECT id, specialty_id FROM professionals;
ALTER TABLE professionals DROP COLUMN specialty_id;
ALTER TABLE professionals ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- ---------- Agenda: cada bloque semanal pertenece a una sede ----------
ALTER TABLE schedules    ADD COLUMN site_id INT REFERENCES sites(id);
ALTER TABLE appointments ADD COLUMN site_id INT REFERENCES sites(id);

-- Datos anteriores a SALUTIS (si los hay) no tenían sede: se agrupan en una sede marcada
-- explícitamente como "por definir" para que un administrador la corrija. No se inventa una sede real.
DO $$
DECLARE legacy_site INT;
BEGIN
  IF EXISTS (SELECT 1 FROM schedules) OR EXISTS (SELECT 1 FROM appointments) THEN
    INSERT INTO sites (code, name)
      VALUES ('SEDE-POR-DEFINIR', 'Sede por definir (datos anteriores a SALUTIS)')
      RETURNING id INTO legacy_site;
    UPDATE schedules    SET site_id = legacy_site;
    UPDATE appointments SET site_id = legacy_site;
    INSERT INTO professional_sites (professional_id, site_id) SELECT id, legacy_site FROM professionals;
  END IF;
END $$;

ALTER TABLE schedules    ALTER COLUMN site_id SET NOT NULL;
ALTER TABLE appointments ALTER COLUMN site_id SET NOT NULL;
CREATE INDEX schedules_site_idx    ON schedules(site_id);
CREATE INDEX appointments_site_idx ON appointments(site_id);

-- Bloqueos, festivos, ausencias y aperturas extraordinarias.
--   FESTIVO / NO_LABORABLE / BLOQUEO / AUSENCIA  → cierran agenda en el rango indicado.
--     site_id NULL y professional_id NULL = aplica a toda la clínica.
--   APERTURA_EXTRA → abre agenda fuera del horario semanal (exige profesional y sede).
CREATE TABLE agenda_exceptions (
  id              SERIAL PRIMARY KEY,
  kind            VARCHAR(20)  NOT NULL
                    CHECK (kind IN ('FESTIVO','NO_LABORABLE','BLOQUEO','AUSENCIA','APERTURA_EXTRA')),
  site_id         INT          REFERENCES sites(id)         ON DELETE CASCADE,
  professional_id INT          REFERENCES professionals(id) ON DELETE CASCADE,
  start_at        TIMESTAMPTZ  NOT NULL,
  end_at          TIMESTAMPTZ  NOT NULL,
  reason          VARCHAR(200),
  created_by      INT          REFERENCES users(id),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT agenda_exceptions_time_order CHECK (end_at > start_at),
  CONSTRAINT agenda_exceptions_extra_scope CHECK (
    kind <> 'APERTURA_EXTRA' OR (site_id IS NOT NULL AND professional_id IS NOT NULL)),
  CONSTRAINT agenda_exceptions_absence_scope CHECK (kind <> 'AUSENCIA' OR professional_id IS NOT NULL)
);
CREATE INDEX agenda_exceptions_range_idx ON agenda_exceptions(start_at, end_at);

-- ---------- Solicitudes: nuevos estados y contacto propio de la solicitud ----------
-- contact_*: datos de contacto digitados en ESTA solicitud. El portal público no modifica el
-- registro de un paciente ya existente (evita que un tercero que conozca un documento cambie
-- su teléfono); el personal autorizado actualiza el registro del paciente si corresponde.
ALTER TABLE appointments
  ADD COLUMN contact_name  VARCHAR(120),
  ADD COLUMN contact_phone VARCHAR(20),
  ADD COLUMN contact_email VARCHAR(120);

UPDATE appointments a
   SET contact_name = p.full_name, contact_phone = p.phone, contact_email = p.email
  FROM patients p WHERE p.id = a.patient_id;

ALTER TABLE appointments DROP CONSTRAINT appointments_status_valid;
ALTER TABLE appointments ADD CONSTRAINT appointments_status_valid CHECK (status IN (
  'PENDIENTE','EN_GESTION','INFO_SOLICITADA','CONFIRMADA','REPROGRAMADA',
  'REGISTRADA_EN_SALUDSYSTEM12','ATENDIDA','RECHAZADA','CANCELADA'));

-- Una solicitud rechazada o cancelada no ocupa el turno.
DROP INDEX appointments_no_double_booking;
CREATE UNIQUE INDEX appointments_no_double_booking
  ON appointments(professional_id, start_at) WHERE status NOT IN ('CANCELADA','RECHAZADA');
CREATE INDEX appointments_professional_range_idx ON appointments(professional_id, start_at, end_at);

-- ---------- Pacientes ----------
ALTER TABLE patients
  ADD COLUMN first_names VARCHAR(60),
  ADD COLUMN last_names  VARCHAR(60);

-- Cada autorización otorgada queda registrada por separado (tipo, versión del texto, canal).
-- Aceptar el tratamiento de datos NO equivale a los demás consentimientos.
CREATE TABLE consent_records (
  id              BIGSERIAL PRIMARY KEY,
  patient_id      INT          NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  appointment_id  INT          REFERENCES appointments(id) ON DELETE SET NULL,
  consent_type    VARCHAR(40)  NOT NULL CHECK (consent_type IN ('TRATAMIENTO_DATOS','CONTACTO_NOTIFICACIONES')),
  granted         BOOLEAN      NOT NULL,
  text_version    VARCHAR(20)  NOT NULL,
  channel         VARCHAR(20)  NOT NULL,           -- PORTAL | ADMISIONES (autorización verbal registrada por el personal)
  recorded_by     INT          REFERENCES users(id),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX consent_records_patient_idx ON consent_records(patient_id, created_at);

-- ---------- Notificaciones: sin canal configurado no hay envío ni simulación ----------
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS notification_outbox_status_check;
UPDATE notification_outbox SET status = 'SIN_CANAL' WHERE status = 'SIMULADO';
ALTER TABLE notification_outbox ALTER COLUMN status SET DEFAULT 'SIN_CANAL';
ALTER TABLE notification_outbox ADD CONSTRAINT notification_outbox_status_check
  CHECK (status IN ('SIN_CANAL','PENDIENTE','ENVIADO','FALLIDO'));
ALTER TABLE notification_outbox
  ADD COLUMN sent_at TIMESTAMPTZ,
  ADD COLUMN error   VARCHAR(300);

-- ---------- Usuarios, roles y permisos ----------
-- Un usuario con rol PROFESIONAL se vincula a su registro de profesional: solo ve su propia agenda.
ALTER TABLE users ADD COLUMN professional_id INT REFERENCES professionals(id) ON DELETE SET NULL;

INSERT INTO permissions (code, description) VALUES
  ('appointments:read',   'Ver solicitudes y citas'),
  ('appointments:manage', 'Gestionar solicitudes (confirmar, rechazar, reprogramar, cancelar, pedir información)'),
  ('appointments:attend', 'Marcar citas como atendidas'),
  ('calendar:read',       'Ver calendario y disponibilidad'),
  ('patients:read',       'Consultar pacientes y su historial de solicitudes'),
  ('patients:manage',     'Actualizar datos de identificación y contacto de pacientes'),
  ('catalog:manage',      'Administrar servicios, sedes y profesionales'),
  ('availability:manage', 'Administrar horarios, bloqueos, festivos y ausencias'),
  ('reports:read',        'Ver indicadores y resumen operativo'),
  ('users:manage',        'Administrar usuarios del personal'),
  ('audit:read',          'Consultar el registro de auditoría')
ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description;

INSERT INTO roles (code, name) VALUES
  ('ADMINISTRADOR', 'Administrador'),
  ('COORDINADOR',   'Coordinador'),
  ('ADMISIONISTA',  'Recepción / Admisiones'),
  ('PROFESIONAL',   'Profesional'),
  ('CONSULTA',      'Consulta')
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name;

-- Matriz de permisos inicial (sugerida; pendiente de validación institucional).
DELETE FROM role_permissions;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r CROSS JOIN permissions p WHERE r.code = 'ADMINISTRADOR';
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id
    FROM (VALUES
      ('COORDINADOR',  'appointments:read'), ('COORDINADOR',  'appointments:manage'),
      ('COORDINADOR',  'appointments:attend'), ('COORDINADOR', 'calendar:read'),
      ('COORDINADOR',  'patients:read'), ('COORDINADOR',  'patients:manage'),
      ('COORDINADOR',  'catalog:manage'), ('COORDINADOR', 'availability:manage'),
      ('COORDINADOR',  'reports:read'), ('COORDINADOR',   'audit:read'),
      ('ADMISIONISTA', 'appointments:read'), ('ADMISIONISTA', 'appointments:manage'),
      ('ADMISIONISTA', 'appointments:attend'), ('ADMISIONISTA', 'calendar:read'),
      ('ADMISIONISTA', 'patients:read'), ('ADMISIONISTA', 'patients:manage'),
      ('ADMISIONISTA', 'reports:read'),
      ('PROFESIONAL',  'appointments:read'), ('PROFESIONAL', 'appointments:attend'),
      ('PROFESIONAL',  'calendar:read'),
      ('CONSULTA',     'appointments:read'), ('CONSULTA', 'calendar:read'), ('CONSULTA', 'reports:read')
    ) AS m(role_code, perm_code)
    JOIN roles r ON r.code = m.role_code
    JOIN permissions p ON p.code = m.perm_code;

-- ---------- Endurecimiento para Supabase (igual que en 001) ----------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['sites','site_hours','professional_services','professional_sites',
    'agenda_exceptions','consent_records']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
  END IF;
END $$;
