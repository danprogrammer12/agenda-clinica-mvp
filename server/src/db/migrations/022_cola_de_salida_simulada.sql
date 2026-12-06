-- Cola de salida hacia SaludSystem12 (D39). Por ahora solo SIMULACIÓN: el conector valida cada cita confirmada con
-- sp_salutis_crear_cita @simular=1 y devuelve el resultado; no se escribe en citas01 ni cambia el estado de la cita.
ALTER TABLE appointments
  ADD COLUMN saludsystem_sim_result VARCHAR(300),
  ADD COLUMN saludsystem_sim_at     TIMESTAMPTZ;
INSERT INTO settings (key, value) VALUES ('saludsystem_outbox', '{"mode":"OFF"}') ON CONFLICT (key) DO NOTHING;
