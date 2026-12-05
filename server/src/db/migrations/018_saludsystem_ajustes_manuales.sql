-- 018 · Citas ya registradas en SaludSystem12 que cambian en Salutis.
-- El puente no cancela ni mueve citas en citas01 (falta confirmar cómo lo representa SaludSystem12):
-- cada cambio queda como tarea para que Admisiones lo haga a mano allá. Mientras esté abierta, la cita no se reenvía.
CREATE TABLE saludsystem_manual_tasks (
  id             SERIAL PRIMARY KEY,
  appointment_id INT          NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  saludsystem_ref VARCHAR(60),                   -- número a anular; NULL = hubo un envío sin respuesta (verificar en salutis_cita_log)
  reason         VARCHAR(20)  NOT NULL CHECK (reason IN ('CANCELADA','REPROGRAMADA')),
  previous_start_at TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  resolved_at    TIMESTAMPTZ,
  resolved_by    INT          REFERENCES users(id)
);
CREATE INDEX saludsystem_manual_tasks_open_idx ON saludsystem_manual_tasks(appointment_id) WHERE resolved_at IS NULL;
ALTER TABLE saludsystem_manual_tasks ENABLE ROW LEVEL SECURITY;

-- Un disparador cubre todos los caminos (panel, enlace del paciente, WhatsApp).
CREATE FUNCTION saludsystem_track_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.saludsystem_ref IS NOT NULL OR OLD.saludsystem_sync_status = 'PENDIENTE' AND OLD.saludsystem_sync_attempts > 0
      OR OLD.saludsystem_sync_status = 'ERROR' AND OLD.saludsystem_sync_error LIKE 'Sin conexión%') AND (
       (NEW.status IN ('CANCELADA','REPROGRAMADA') AND NEW.status <> OLD.status)
       OR NEW.start_at <> OLD.start_at
       OR NEW.professional_id IS DISTINCT FROM OLD.professional_id) THEN
    INSERT INTO saludsystem_manual_tasks (appointment_id, saludsystem_ref, reason, previous_start_at)
    VALUES (OLD.id, OLD.saludsystem_ref, CASE WHEN NEW.status = 'CANCELADA' THEN 'CANCELADA' ELSE 'REPROGRAMADA' END, OLD.start_at);
    NEW.saludsystem_ref := NULL;
    NEW.saludsystem_reg_at := NULL;
    NEW.saludsystem_reg_by := NULL;
    NEW.saludsystem_sync_status := 'NO_APLICA';
    NEW.saludsystem_sync_attempts := 0;
    NEW.saludsystem_sync_error := NULL;
    NEW.saludsystem_next_try_at := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER appointments_saludsystem_change BEFORE UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION saludsystem_track_change();

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON saludsystem_manual_tasks FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON SEQUENCE saludsystem_manual_tasks_id_seq FROM anon, authenticated';
  END IF;
END $$;
