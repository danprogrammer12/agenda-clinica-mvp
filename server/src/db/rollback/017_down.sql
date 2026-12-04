-- Reversión de la migración 017 (NO se ejecuta sola; solo con autorización y respaldo previo).
-- Pierde: códigos de SaludSystem12 de los profesionales, CUPS de los servicios, EPS, la EPS de cada cita y la cola de envío.
-- Después: DELETE FROM schema_migrations WHERE name = '017_integracion_saludsystem12.sql';
BEGIN;
DROP TABLE IF EXISTS external_busy_slots;
DROP INDEX IF EXISTS appointments_sync_queue_idx;
ALTER TABLE appointments
  DROP COLUMN IF EXISTS saludsystem_locked_until, DROP COLUMN IF EXISTS saludsystem_next_try_at,
  DROP COLUMN IF EXISTS saludsystem_sync_error, DROP COLUMN IF EXISTS saludsystem_sync_attempts,
  DROP COLUMN IF EXISTS saludsystem_sync_status, DROP COLUMN IF EXISTS authorization_no, DROP COLUMN IF EXISTS payer_id;
DROP TABLE IF EXISTS payers;
ALTER TABLE specialties DROP COLUMN IF EXISTS saludsystem_cups_control, DROP COLUMN IF EXISTS saludsystem_cups_first;
DROP TABLE IF EXISTS professional_external_codes;
DELETE FROM settings WHERE key IN ('assignment', 'saludsystem_sync');
COMMIT;
