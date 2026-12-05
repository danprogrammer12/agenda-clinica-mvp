BEGIN;
DROP TRIGGER IF EXISTS appointments_saludsystem_change ON appointments;
DROP FUNCTION IF EXISTS saludsystem_track_change();
DROP TABLE IF EXISTS saludsystem_manual_tasks;
DELETE FROM schema_migrations WHERE name = '018_saludsystem_ajustes_manuales.sql';
COMMIT;
