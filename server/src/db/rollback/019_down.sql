-- Reversión de la migración 019 (NO se ejecuta sola). Solo se pierden datos copiados de SaludSystem12 y el ajuste.
-- Ejecutar solo después de volver al código anterior.
BEGIN;
DROP TABLE IF EXISTS external_agenda_slots;
DELETE FROM settings WHERE key = 'saludsystem_agenda';
DELETE FROM schema_migrations WHERE name = '019_agenda_real_saludsystem12.sql';
COMMIT;
