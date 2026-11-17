-- =====================================================================
-- SALUTIS — 004
-- 1. El horario que elige el paciente es una PREFERENCIA: solo las citas confirmadas ocupan el turno.
-- 2. Historial de solicitudes y bitácora de auditoría: solo se agregan registros (no se editan ni borran).
--    Las solicitudes rechazadas o canceladas conservan todo su historial.
-- 3. Versión de sesión por usuario: cambiar la contraseña o cerrar sesión invalida las sesiones abiertas.
-- =====================================================================

-- ---------- 1. Solo las citas confirmadas ocupan el turno ----------
-- Respaldo en la base de datos de la validación que hace el backend al confirmar:
-- dos citas confirmadas no pueden empezar a la misma hora con el mismo profesional.
-- (Los cruces entre servicios de distinta duración los impide el bloqueo de fila del profesional
--  durante la confirmación: ver validateForConfirmation en availability.service.js.)
DROP INDEX IF EXISTS appointments_no_double_booking;
CREATE UNIQUE INDEX appointments_no_double_booking
  ON appointments(professional_id, start_at)
  WHERE status IN ('CONFIRMADA','REGISTRADA_EN_SALUDSYSTEM12','ATENDIDA');

-- ---------- 2. Registros históricos de solo inserción ----------
CREATE OR REPLACE FUNCTION salutis_registro_historico()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Operación no permitida: % sobre % (registro histórico de SALUTIS)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END
$$;
REVOKE ALL ON FUNCTION salutis_registro_historico() FROM PUBLIC;

-- Una solicitud nunca se borra: se rechaza o se cancela y conserva su historial.
CREATE TRIGGER appointments_sin_borrado
  BEFORE DELETE ON appointments
  FOR EACH ROW EXECUTE FUNCTION salutis_registro_historico();

CREATE TRIGGER status_history_solo_insercion
  BEFORE UPDATE OR DELETE ON appointment_status_history
  FOR EACH ROW EXECUTE FUNCTION salutis_registro_historico();

CREATE TRIGGER audit_logs_solo_insercion
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION salutis_registro_historico();

CREATE TRIGGER consent_records_solo_insercion
  BEFORE UPDATE OR DELETE ON consent_records
  FOR EACH ROW EXECUTE FUNCTION salutis_registro_historico();

-- Nota: TRUNCATE no dispara estos triggers. Solo lo usa el script de datos de demostración
-- (bloqueado en producción). Una futura política de retención y eliminación debe implementarse
-- como un procedimiento explícito, aprobado y auditado (ver docs/PENDIENTES.md).

-- consent_records.appointment_id era ON DELETE SET NULL (un UPDATE implícito que el trigger impediría);
-- como las solicitudes ya no se borran, la referencia pasa a ser restrictiva.
ALTER TABLE consent_records DROP CONSTRAINT consent_records_appointment_id_fkey;
ALTER TABLE consent_records ADD CONSTRAINT consent_records_appointment_id_fkey
  FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE RESTRICT;

-- ---------- 3. Versión de sesión ----------
ALTER TABLE users ADD COLUMN session_version INT NOT NULL DEFAULT 0;

-- ---------- Endurecimiento para Supabase (igual que en 001 y 003) ----------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION salutis_registro_historico() FROM anon, authenticated';
  END IF;
END $$;
