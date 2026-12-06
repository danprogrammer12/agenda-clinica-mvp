-- 019 · Turnos reales de SaludSystem12 (dbo.medicoshora_variable), sin datos de pacientes.
-- Los llena el conector. Para los profesionales con turnos recientes reemplazan a «schedules» al ofrecer horarios.
-- El profesional se resuelve por professional_external_codes: desactivar o reasignar un código surte efecto de inmediato.
CREATE TABLE external_agenda_slots (
  id         BIGSERIAL PRIMARY KEY,
  code       VARCHAR(20) NOT NULL CHECK (code ~ '^[A-Za-z0-9-]{3,20}$'),
  weekday    SMALLINT    NOT NULL CHECK (weekday BETWEEN 1 AND 7),   -- 1 = lunes
  start_time TIME        NOT NULL,
  end_time   TIME        NOT NULL,
  synced_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT external_agenda_slots_order CHECK (end_time > start_time),
  CONSTRAINT external_agenda_slots_unique UNIQUE (code, weekday, start_time, end_time)
);

-- enabled=false: Salutis vuelve a «schedules». maxAgeHours: antigüedad máxima de los turnos antes de volver a «schedules».
INSERT INTO settings (key, value) VALUES ('saludsystem_agenda', '{"enabled":true,"maxAgeHours":72}')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE external_agenda_slots ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON external_agenda_slots FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON SEQUENCE external_agenda_slots_id_seq FROM anon, authenticated';
  END IF;
END $$;
