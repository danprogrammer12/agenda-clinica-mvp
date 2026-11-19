-- =====================================================================
-- SALUTIS — 015 · RBAC, parte 1: instituciones y catálogo de permisos
--   institutions            la institución dueña de los datos (se siembra UNA, la actual)
--   sites/users/specialties/professionals.institution_id   aislamiento por institución (todo lo demás lo hereda por la sede de la cita)
--   permissions             + módulo, privilegiado, heredado, orden; + los permisos finos nuevos
--   permission_implications un permiso antiguo implica el conjunto fino equivalente (compatibilidad)
-- Aditiva y reversible: ver server/src/db/rollback/015_down.sql. No cambia ningún acceso por sí sola.
-- =====================================================================

CREATE TABLE institutions (
  id         SERIAL PRIMARY KEY,
  key        VARCHAR(40)  NOT NULL UNIQUE,                 -- clave estable
  name       VARCHAR(120) NOT NULL,
  active     BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);
INSERT INTO institutions (key, name) VALUES ('principal', 'Institución principal');

DO $$
DECLARE
  inst INT;
  t TEXT;
BEGIN
  SELECT id INTO inst FROM institutions WHERE key = 'principal';
  FOREACH t IN ARRAY ARRAY['sites', 'users', 'specialties', 'professionals'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN institution_id INT REFERENCES institutions(id)', t);
    EXECUTE format('UPDATE %I SET institution_id = %s', t, inst);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN institution_id SET NOT NULL', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN institution_id SET DEFAULT %s', t, inst);   -- el código siempre lo indica; el valor por defecto solo cubre cargas antiguas
    EXECUTE format('CREATE INDEX %I ON %I(institution_id)', t || '_institution_idx', t);
  END LOOP;
END $$;

-- ---------- Catálogo de permisos ----------
ALTER TABLE permissions
  ADD COLUMN module     VARCHAR(30) NOT NULL DEFAULT 'general',
  ADD COLUMN privileged BOOLEAN     NOT NULL DEFAULT FALSE,   -- protegido: nunca se concede a perfiles personalizados
  ADD COLUMN legacy     BOOLEAN     NOT NULL DEFAULT FALSE,   -- permiso antiguo: se conserva y se expande a los finos
  ADD COLUMN sort_order INT         NOT NULL DEFAULT 0;
UPDATE permissions SET module = split_part(code, ':', 1);

INSERT INTO permissions (code, description) VALUES
  ('users:read',                   'Consultar los usuarios del personal'),
  ('roles:read',                   'Consultar perfiles, permisos y alcances'),
  ('roles:manage',                 'Crear y editar perfiles personalizados y asignar permisos'),
  ('appointments:create',          'Crear solicitudes y citas'),
  ('appointments:update',          'Editar solicitudes: tomar, pedir información, rechazar, observaciones y enlace privado'),
  ('appointments:confirm',         'Confirmar citas'),
  ('appointments:reschedule',      'Reprogramar citas'),
  ('appointments:cancel',          'Cancelar citas'),
  ('appointments:mark_absent',     'Registrar inasistencias'),
  ('patients:create',              'Registrar pacientes'),
  ('patients:update',              'Actualizar datos de identificación y contacto de pacientes'),
  ('schedules:read',               'Consultar agendas y disponibilidad'),
  ('schedules:manage',             'Administrar agendas: horarios, bloqueos, festivos y ausencias'),
  ('professionals:read',           'Consultar profesionales'),
  ('professionals:manage',         'Administrar profesionales'),
  ('communications:manual_notice', 'Registrar constancias de avisos manuales al paciente'),
  ('conversations:assign',         'Tomar y devolver conversaciones de WhatsApp'),
  ('conversations:close',          'Cerrar conversaciones de WhatsApp'),
  ('audit:security_read',          'Consultar la auditoría de seguridad: accesos, usuarios, perfiles y permisos'),
  ('settings:read',                'Consultar la configuración institucional'),
  ('settings:manage',              'Administrar la configuración institucional'),
  ('catalog:read',                 'Consultar sedes y servicios');

-- Los antiguos se conservan (no se borra ninguno) y quedan marcados.
UPDATE permissions SET legacy = TRUE
 WHERE code IN ('appointments:manage', 'availability:manage', 'patients:manage', 'calendar:read');
-- Protegidos: administración de seguridad, de perfiles y de la institución.
UPDATE permissions SET privileged = TRUE
 WHERE code IN ('users:read', 'users:manage', 'roles:read', 'roles:manage', 'settings:manage', 'audit:security_read');
-- Orden de presentación por módulo (la interfaz agrupa por módulo).
UPDATE permissions SET sort_order = CASE module
  WHEN 'users' THEN 10 WHEN 'roles' THEN 20 WHEN 'appointments' THEN 30 WHEN 'patients' THEN 40 WHEN 'consents' THEN 45
  WHEN 'schedules' THEN 50 WHEN 'availability' THEN 51 WHEN 'calendar' THEN 52 WHEN 'professionals' THEN 60 WHEN 'catalog' THEN 70
  WHEN 'communications' THEN 80 WHEN 'conversations' THEN 90 WHEN 'audit' THEN 100 WHEN 'settings' THEN 110 WHEN 'reports' THEN 120 ELSE 999 END;

-- ---------- Implicaciones (compatibilidad) ----------
-- Quien tiene el permiso de la izquierda tiene también los de la derecha. Un permiso antiguo sigue funcionando, y un permiso de
-- gestión implica su lectura. No hay cadenas circulares.
CREATE TABLE permission_implications (
  permission_code VARCHAR(60) NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  implied_code    VARCHAR(60) NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (permission_code, implied_code),
  CHECK (permission_code <> implied_code)
);
INSERT INTO permission_implications (permission_code, implied_code) VALUES
  ('appointments:manage',  'appointments:create'),
  ('appointments:manage',  'appointments:update'),
  ('appointments:manage',  'appointments:confirm'),
  ('appointments:manage',  'appointments:reschedule'),
  ('appointments:manage',  'appointments:cancel'),
  ('appointments:manage',  'communications:manual_notice'),
  ('appointments:attend',  'appointments:mark_absent'),
  ('availability:manage',  'schedules:read'),
  ('availability:manage',  'schedules:manage'),
  ('calendar:read',        'schedules:read'),
  ('patients:manage',      'patients:create'),
  ('patients:manage',      'patients:update'),
  ('catalog:manage',       'catalog:read'),
  ('catalog:manage',       'professionals:manage'),
  ('professionals:manage', 'professionals:read'),
  ('schedules:manage',     'schedules:read'),
  ('users:manage',         'users:read'),
  ('roles:manage',         'roles:read'),
  ('settings:manage',      'settings:read'),
  ('audit:security_read',  'audit:read'),
  ('conversations:reply',  'conversations:assign'),
  ('conversations:reply',  'conversations:close');

-- ---------- Endurecimiento (igual que en 001) ----------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['institutions', 'permission_implications'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON institutions, permission_implications FROM anon, authenticated';
  END IF;
END $$;
