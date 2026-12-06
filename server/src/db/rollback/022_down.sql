ALTER TABLE appointments DROP COLUMN IF EXISTS saludsystem_sim_result, DROP COLUMN IF EXISTS saludsystem_sim_at;
DELETE FROM settings WHERE key = 'saludsystem_outbox';
