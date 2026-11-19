-- Reversión de la migración 016 (NO se ejecuta sola; solo con autorización y respaldo previo).
-- Restaura la matriz anterior, quita perfiles personalizados (deben estar sin usuarios), asignaciones y alcance.
-- users.role_id nunca se tocó: ningún usuario pierde su perfil principal. Después: DELETE FROM schema_migrations WHERE name = '016_rbac_perfiles_y_alcance.sql';
BEGIN;
DROP TRIGGER IF EXISTS user_roles_conservar_administrador ON user_roles;
DROP TRIGGER IF EXISTS users_conservar_administrador ON users;
DROP TRIGGER IF EXISTS role_permissions_proteger ON role_permissions;
DROP TRIGGER IF EXISTS roles_proteger ON roles;
DROP FUNCTION IF EXISTS salutis_conservar_administrador();
DROP FUNCTION IF EXISTS salutis_proteger_permisos_de_rol();
DROP FUNCTION IF EXISTS salutis_proteger_roles();
DELETE FROM role_permissions;
INSERT INTO role_permissions SELECT * FROM role_permissions_pre016;
DROP TABLE role_permissions_pre016;
DROP TABLE user_scopes;
DROP TABLE user_roles;
DELETE FROM roles WHERE NOT is_system;            -- falla si algún usuario usa un perfil personalizado: reasígnelo antes
ALTER TABLE roles DROP CONSTRAINT roles_personalizado_con_institucion,
  DROP COLUMN description, DROP COLUMN institution_id, DROP COLUMN is_system, DROP COLUMN is_protected,
  DROP COLUMN active, DROP COLUMN created_by, DROP COLUMN created_at;
UPDATE roles SET name = 'Administrador' WHERE code = 'ADMINISTRADOR';
UPDATE roles SET name = 'Recepción / Admisiones' WHERE code = 'ADMISIONISTA';
UPDATE roles SET name = 'Consulta' WHERE code = 'CONSULTA';
COMMIT;
