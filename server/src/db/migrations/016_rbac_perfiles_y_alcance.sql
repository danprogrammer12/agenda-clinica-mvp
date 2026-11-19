-- =====================================================================
-- SALUTIS — 016 · RBAC, parte 2: perfiles, asignaciones y alcance
--   roles        + descripción, estado, institución dueña, sistema/protegido (perfiles personalizados)
--   user_roles   perfiles ADICIONALES de un usuario (el principal sigue siendo users.role_id; el efectivo es la unión)
--   user_scopes  alcance: institución completa, sedes y agendas de cada usuario
--   matriz       permisos de los perfiles del sistema según la matriz aprobada (el Administrador ya no ve pacientes ni solicitudes)
--   triggers     la base de datos también defiende los perfiles del sistema y la última cuenta administradora
-- Compatibilidad: users.role_id y los códigos antiguos se conservan. Los administradores existentes reciben ADEMÁS el perfil
-- Coordinador para no perder la operación que hoy tienen (auditable y retirable). Reversión: server/src/db/rollback/016_down.sql.
-- =====================================================================

ALTER TABLE roles ALTER COLUMN code TYPE VARCHAR(60);
ALTER TABLE roles
  ADD COLUMN description    VARCHAR(300),
  ADD COLUMN institution_id INT REFERENCES institutions(id),            -- NULL = perfil del sistema (global)
  ADD COLUMN is_system      BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN is_protected   BOOLEAN NOT NULL DEFAULT FALSE,             -- perfil administrativo protegido
  ADD COLUMN active         BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN created_by     INT,
  ADD COLUMN created_at     TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE roles SET is_system = TRUE;
ALTER TABLE roles ADD CONSTRAINT roles_personalizado_con_institucion CHECK (is_system OR institution_id IS NOT NULL);
UPDATE roles SET is_protected = TRUE WHERE code = 'ADMINISTRADOR';
UPDATE roles SET name = 'Administrador institucional', description = 'Administra usuarios, perfiles, catálogo y configuración. No accede a pacientes ni solicitudes por ser administrador.' WHERE code = 'ADMINISTRADOR';
UPDATE roles SET description = 'Gestiona solicitudes, agendas, profesionales, catálogo, comunicaciones y conversaciones. No administra usuarios, perfiles ni seguridad.' WHERE code = 'COORDINADOR';
UPDATE roles SET name = 'Admisiones / Recepción', description = 'Crea y gestiona solicitudes y citas, atiende conversaciones y consulta los datos de contacto necesarios.' WHERE code = 'ADMISIONISTA';
UPDATE roles SET description = 'Perfil heredado: ve y atiende solo su propia agenda.' WHERE code = 'PROFESIONAL';
UPDATE roles SET name = 'Auditor / Consulta', description = 'Consulta información operativa, historial y auditoría. No modifica nada ni ve datos personales sin permiso específico.' WHERE code = 'CONSULTA';
UPDATE roles SET description = 'Cuenta de sistema del asistente automático.' WHERE code = 'AGENTE';

CREATE TABLE user_roles (
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id     INT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,     -- un perfil asignado no se puede eliminar
  assigned_by INT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX user_roles_role_idx ON user_roles(role_id);

CREATE TABLE user_scopes (
  id              BIGSERIAL PRIMARY KEY,
  user_id         INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_type      VARCHAR(12) NOT NULL CHECK (scope_type IN ('INSTITUCION', 'SEDE', 'AGENDA')),
  site_id         INT REFERENCES sites(id) ON DELETE CASCADE,
  professional_id INT REFERENCES professionals(id) ON DELETE CASCADE,
  created_by      INT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT user_scopes_forma CHECK (
    (scope_type = 'INSTITUCION' AND site_id IS NULL AND professional_id IS NULL)
    OR (scope_type = 'SEDE' AND site_id IS NOT NULL AND professional_id IS NULL)
    OR (scope_type = 'AGENDA' AND professional_id IS NOT NULL AND site_id IS NULL))
);
CREATE UNIQUE INDEX user_scopes_unico ON user_scopes (user_id, scope_type, COALESCE(site_id, 0), COALESCE(professional_id, 0));
CREATE INDEX user_scopes_user_idx ON user_scopes(user_id);

-- ---------- Compatibilidad con los usuarios existentes ----------
-- Los administradores conservan su operación actual con el perfil Coordinador adicional.
INSERT INTO user_roles (user_id, role_id)
  SELECT u.id, (SELECT id FROM roles WHERE code = 'COORDINADOR')
    FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'ADMINISTRADOR';
-- Alcance actual: todos ven toda la institución, salvo quien está vinculado a una agenda (rol Profesional).
INSERT INTO user_scopes (user_id, scope_type, professional_id)
  SELECT u.id, 'AGENDA', u.professional_id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'PROFESIONAL' AND u.professional_id IS NOT NULL;
INSERT INTO user_scopes (user_id, scope_type)
  SELECT u.id, 'INSTITUCION' FROM users u JOIN roles r ON r.id = u.role_id
   WHERE NOT (r.code = 'PROFESIONAL' AND u.professional_id IS NOT NULL);

-- Copia de la matriz anterior: solo sirve para la reversión (rollback/016_down.sql); la API no la usa.
CREATE TABLE role_permissions_pre016 AS SELECT * FROM role_permissions;

-- ---------- Matriz de los perfiles del sistema (aprobada) ----------
DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code IN ('ADMINISTRADOR', 'COORDINADOR', 'ADMISIONISTA', 'CONSULTA', 'PROFESIONAL'));
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM (VALUES
    ('ADMINISTRADOR', 'users:read'), ('ADMINISTRADOR', 'users:manage'), ('ADMINISTRADOR', 'roles:read'), ('ADMINISTRADOR', 'roles:manage'),
    ('ADMINISTRADOR', 'settings:read'), ('ADMINISTRADOR', 'settings:manage'), ('ADMINISTRADOR', 'catalog:read'), ('ADMINISTRADOR', 'catalog:manage'),
    ('ADMINISTRADOR', 'professionals:read'), ('ADMINISTRADOR', 'professionals:manage'), ('ADMINISTRADOR', 'schedules:read'),
    ('ADMINISTRADOR', 'communications:manage'), ('ADMINISTRADOR', 'audit:read'), ('ADMINISTRADOR', 'audit:security_read'),

    ('COORDINADOR', 'appointments:read'), ('COORDINADOR', 'appointments:create'), ('COORDINADOR', 'appointments:update'),
    ('COORDINADOR', 'appointments:confirm'), ('COORDINADOR', 'appointments:reschedule'), ('COORDINADOR', 'appointments:cancel'),
    ('COORDINADOR', 'appointments:mark_absent'), ('COORDINADOR', 'appointments:attend'),
    ('COORDINADOR', 'patients:read'), ('COORDINADOR', 'patients:create'), ('COORDINADOR', 'patients:update'), ('COORDINADOR', 'consents:manage'),
    ('COORDINADOR', 'schedules:read'), ('COORDINADOR', 'schedules:manage'), ('COORDINADOR', 'professionals:read'), ('COORDINADOR', 'professionals:manage'),
    ('COORDINADOR', 'catalog:read'), ('COORDINADOR', 'catalog:manage'),
    ('COORDINADOR', 'communications:read'), ('COORDINADOR', 'communications:send'), ('COORDINADOR', 'communications:manage'), ('COORDINADOR', 'communications:manual_notice'),
    ('COORDINADOR', 'conversations:read'), ('COORDINADOR', 'conversations:reply'), ('COORDINADOR', 'conversations:assign'), ('COORDINADOR', 'conversations:close'),
    ('COORDINADOR', 'audit:read'), ('COORDINADOR', 'reports:read'),

    ('ADMISIONISTA', 'appointments:read'), ('ADMISIONISTA', 'appointments:create'), ('ADMISIONISTA', 'appointments:update'),
    ('ADMISIONISTA', 'appointments:confirm'), ('ADMISIONISTA', 'appointments:reschedule'), ('ADMISIONISTA', 'appointments:cancel'),
    ('ADMISIONISTA', 'appointments:mark_absent'), ('ADMISIONISTA', 'appointments:attend'),
    ('ADMISIONISTA', 'patients:read'), ('ADMISIONISTA', 'patients:create'), ('ADMISIONISTA', 'patients:update'), ('ADMISIONISTA', 'consents:manage'),
    ('ADMISIONISTA', 'schedules:read'), ('ADMISIONISTA', 'catalog:read'),
    ('ADMISIONISTA', 'communications:read'), ('ADMISIONISTA', 'communications:send'), ('ADMISIONISTA', 'communications:manual_notice'),
    ('ADMISIONISTA', 'conversations:read'), ('ADMISIONISTA', 'conversations:reply'), ('ADMISIONISTA', 'conversations:assign'), ('ADMISIONISTA', 'conversations:close'),
    ('ADMISIONISTA', 'reports:read'),

    ('CONSULTA', 'appointments:read'), ('CONSULTA', 'schedules:read'), ('CONSULTA', 'catalog:read'), ('CONSULTA', 'audit:read'), ('CONSULTA', 'reports:read'),

    ('PROFESIONAL', 'appointments:read'), ('PROFESIONAL', 'appointments:attend'), ('PROFESIONAL', 'appointments:mark_absent'), ('PROFESIONAL', 'schedules:read')
  ) AS m(role_code, perm_code)
  JOIN roles r ON r.code = m.role_code
  JOIN permissions p ON p.code = m.perm_code;

-- ---------- Defensa en la base de datos ----------
-- La API se conecta como salutis_app. Aunque el código falle, ese rol no puede alterar perfiles del sistema, ni dar permisos
-- protegidos a un perfil personalizado, ni dejar la institución sin una cuenta administradora activa.
CREATE FUNCTION salutis_proteger_roles() RETURNS trigger AS $$
BEGIN
  IF current_user = 'salutis_app' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.is_system OR NEW.is_protected OR NEW.institution_id IS NULL THEN
        RAISE EXCEPTION 'La API solo puede crear perfiles personalizados de una institución';
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      IF OLD.is_system OR OLD.is_protected THEN RAISE EXCEPTION 'Los perfiles del sistema no se eliminan'; END IF;
    ELSE
      IF OLD.is_system THEN RAISE EXCEPTION 'Los perfiles del sistema no se modifican desde la API'; END IF;
      IF NEW.code IS DISTINCT FROM OLD.code OR NEW.is_system IS DISTINCT FROM OLD.is_system
         OR NEW.is_protected IS DISTINCT FROM OLD.is_protected OR NEW.institution_id IS DISTINCT FROM OLD.institution_id THEN
        RAISE EXCEPTION 'La clave, la institución y la protección de un perfil no se cambian';
      END IF;
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER roles_proteger BEFORE INSERT OR UPDATE OR DELETE ON roles FOR EACH ROW EXECUTE FUNCTION salutis_proteger_roles();

CREATE FUNCTION salutis_proteger_permisos_de_rol() RETURNS trigger AS $$
DECLARE r roles%ROWTYPE;
BEGIN
  IF current_user = 'salutis_app' THEN
    SELECT * INTO r FROM roles WHERE id = COALESCE(NEW.role_id, OLD.role_id);
    IF r.is_system THEN RAISE EXCEPTION 'Los permisos de los perfiles del sistema no se modifican desde la API'; END IF;
    IF TG_OP <> 'DELETE' AND EXISTS (SELECT 1 FROM permissions WHERE id = NEW.permission_id AND (privileged OR legacy)) THEN
      RAISE EXCEPTION 'Un perfil personalizado no puede recibir permisos protegidos ni heredados';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER role_permissions_proteger BEFORE INSERT OR UPDATE OR DELETE ON role_permissions FOR EACH ROW EXECUTE FUNCTION salutis_proteger_permisos_de_rol();

CREATE FUNCTION salutis_conservar_administrador() RETURNS trigger AS $$
DECLARE
  uid INT; inst INT; was_admin BOOLEAN; still_admin BOOLEAN; remaining INT;
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    uid := OLD.id; inst := OLD.institution_id;
    was_admin := OLD.active AND (
      EXISTS (SELECT 1 FROM roles r WHERE r.id = OLD.role_id AND r.is_protected AND r.active)
      OR EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = OLD.id AND r.is_protected AND r.active));
    IF TG_OP = 'UPDATE' THEN
      still_admin := NEW.active AND NEW.institution_id = OLD.institution_id AND (
        EXISTS (SELECT 1 FROM roles r WHERE r.id = NEW.role_id AND r.is_protected AND r.active)
        OR EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = NEW.id AND r.is_protected AND r.active));
    ELSE
      still_admin := FALSE;
    END IF;
  ELSE  -- user_roles
    uid := OLD.user_id;
    SELECT institution_id INTO inst FROM users WHERE id = uid;
    IF inst IS NULL THEN RETURN OLD; END IF;
    was_admin := EXISTS (SELECT 1 FROM roles r WHERE r.id = OLD.role_id AND r.is_protected AND r.active)
                 AND EXISTS (SELECT 1 FROM users u WHERE u.id = uid AND u.active);
    still_admin := FALSE;
  END IF;
  IF was_admin AND NOT still_admin THEN
    SELECT count(*) INTO remaining FROM users u
     WHERE u.institution_id = inst AND u.active AND u.id <> uid AND (
       EXISTS (SELECT 1 FROM roles r WHERE r.id = u.role_id AND r.is_protected AND r.active)
       OR EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.is_protected AND r.active));
    -- Sigue contando como administrador por su perfil principal o por otro adicional, aunque se le quite este.
    IF TG_TABLE_NAME = 'user_roles' AND EXISTS (SELECT 1 FROM users u WHERE u.id = uid AND u.active AND (
         EXISTS (SELECT 1 FROM roles r WHERE r.id = u.role_id AND r.is_protected AND r.active)
         OR EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = uid AND r.is_protected AND r.active))) THEN
      RETURN OLD;
    END IF;
    IF remaining = 0 THEN
      RAISE EXCEPTION 'No se puede dejar la institución sin una cuenta de Administrador institucional activa';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER users_conservar_administrador AFTER UPDATE OF active, role_id, institution_id OR DELETE ON users FOR EACH ROW EXECUTE FUNCTION salutis_conservar_administrador();
CREATE TRIGGER user_roles_conservar_administrador AFTER DELETE ON user_roles FOR EACH ROW EXECUTE FUNCTION salutis_conservar_administrador();

-- ---------- Endurecimiento (igual que en 001) ----------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_roles', 'user_scopes', 'role_permissions_pre016'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON user_roles, user_scopes, role_permissions_pre016 FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
  END IF;
END $$;
