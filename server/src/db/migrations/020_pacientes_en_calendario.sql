-- 020 · Datos del paciente de las citas programadas en SaludSystem12, para mostrarlos en el calendario del personal.
-- Se guardan cifrados (AES-256-GCM, DATA_ENCRYPTION_KEY) en una sola columna: nombre, documento, teléfono y convenio.
-- enabled=false: el servidor ignora lo que llegue y el calendario vuelve a mostrar solo el turno ocupado.
ALTER TABLE external_busy_slots ADD COLUMN patient_sealed TEXT;

INSERT INTO settings (key, value) VALUES ('saludsystem_patient_data', '{"enabled":true}')
ON CONFLICT (key) DO NOTHING;
