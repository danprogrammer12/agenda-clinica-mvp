-- Reversión de la migración 015 (NO se ejecuta sola; solo con autorización y respaldo previo). Hágala DESPUÉS de 016_down.sql.
-- Después: DELETE FROM schema_migrations WHERE name = '015_rbac_instituciones_y_catalogo.sql';
BEGIN;
DROP TABLE permission_implications;
DELETE FROM permissions WHERE code IN ('users:read','roles:read','roles:manage','appointments:create','appointments:update','appointments:confirm',
  'appointments:reschedule','appointments:cancel','appointments:mark_absent','patients:create','patients:update','schedules:read','schedules:manage',
  'professionals:read','professionals:manage','communications:manual_notice','conversations:assign','conversations:close','audit:security_read',
  'settings:read','settings:manage','catalog:read');
ALTER TABLE permissions DROP COLUMN module, DROP COLUMN privileged, DROP COLUMN legacy, DROP COLUMN sort_order;
ALTER TABLE sites DROP COLUMN institution_id;
ALTER TABLE users DROP COLUMN institution_id;
ALTER TABLE specialties DROP COLUMN institution_id;
ALTER TABLE professionals DROP COLUMN institution_id;
DROP TABLE institutions;
COMMIT;
