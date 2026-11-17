-- =====================================================================
-- SALUTIS — 008 · Fase 3: infraestructura de comunicaciones (WhatsApp, SMS, correo)
-- Reemplaza la cola mínima notification_outbox (que se conserva sin usar, sin borrar nada) por:
--   communications          cola y registro de cada mensaje, con estado real, intentos y respuesta del proveedor
--   communication_events    eventos de los proveedores (estados de entrega, mensajes entrantes), sin duplicados
--   message_templates       plantillas versionadas por evento y canal
--   communication_optouts   destinatarios que no quieren recibir mensajes
--   settings                ajustes administrables (recordatorios, canales automáticos)
-- Nada se marca como enviado sin la aceptación del proveedor; nada se envía sin autorización de contacto.
-- =====================================================================

-- ---------- Cola y registro de comunicaciones ----------
CREATE TABLE communications (
  id                  BIGSERIAL PRIMARY KEY,
  channel             VARCHAR(10)  NOT NULL CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
  kind                VARCHAR(12)  NOT NULL CHECK (kind IN ('AUTOMATICA','RECORDATORIO','MANUAL')),
  event_type          VARCHAR(40),
  patient_id          INT REFERENCES patients(id) ON DELETE RESTRICT,
  appointment_id      INT REFERENCES appointments(id) ON DELETE RESTRICT,
  recipient           VARCHAR(160) NOT NULL,                 -- teléfono en E.164 o correo
  template_code       VARCHAR(40),
  template_version    INT,
  variables           JSONB        NOT NULL DEFAULT '{}',
  subject             VARCHAR(200),
  body                TEXT         NOT NULL,                 -- texto tal como se envió (o se enviaría)
  body_html           TEXT,
  status              VARCHAR(12)  NOT NULL CHECK (status IN
                        ('PENDIENTE','PROCESANDO','REINTENTO','ENVIADO','ENTREGADO','FALLIDO','OMITIDO','SIN_CANAL')),
  provider            VARCHAR(20),
  provider_message_id VARCHAR(100),
  attempts            INT          NOT NULL DEFAULT 0,
  max_attempts        INT          NOT NULL,
  next_attempt_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  locked_until        TIMESTAMPTZ,                           -- reserva del procesador; vencida = proceso interrumpido
  last_error          VARCHAR(300),
  provider_response   JSONB,
  idempotency_key     VARCHAR(160) NOT NULL UNIQUE,
  created_by          INT REFERENCES users(id),
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
  sent_at             TIMESTAMPTZ,
  delivered_at        TIMESTAMPTZ,
  read_at             TIMESTAMPTZ,
  failed_at           TIMESTAMPTZ
);
CREATE INDEX communications_queue_idx ON communications(status, next_attempt_at) WHERE status IN ('PENDIENTE','REINTENTO');
CREATE INDEX communications_patient_idx ON communications(patient_id, created_at DESC);
CREATE INDEX communications_appointment_idx ON communications(appointment_id, created_at);
CREATE INDEX communications_provider_msg_idx ON communications(provider, provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX communications_created_idx ON communications(created_at DESC);

-- ---------- Eventos de los proveedores ----------
CREATE TABLE communication_events (
  id               BIGSERIAL PRIMARY KEY,
  provider         VARCHAR(20)  NOT NULL,
  event_id         VARCHAR(200) NOT NULL,                    -- identificador del evento: un mismo evento no se procesa dos veces
  communication_id BIGINT REFERENCES communications(id) ON DELETE RESTRICT,
  provider_message_id VARCHAR(100),                          -- mensaje al que se refiere (puede llegar antes de que se guarde)
  event_type       VARCHAR(40)  NOT NULL,                    -- ENTREGADO, LEIDO, FALLIDO, ENVIADO, QUEJA, ENTRANTE…
  occurred_at      TIMESTAMPTZ,
  applied          BOOLEAN      NOT NULL DEFAULT FALSE,      -- ya se reflejó en la comunicación (ENTRANTE: lo procesa la fase 5)
  error            VARCHAR(300),
  payload          JSONB        NOT NULL,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT communication_events_unique UNIQUE (provider, event_id)
);
CREATE INDEX communication_events_comm_idx ON communication_events(communication_id);
CREATE INDEX communication_events_pending_idx ON communication_events(provider, provider_message_id) WHERE NOT applied;

-- ---------- Plantillas ----------
CREATE TABLE message_templates (
  id                     SERIAL PRIMARY KEY,
  code                   VARCHAR(40)  NOT NULL,              -- evento: CITA_CONFIRMADA…
  channel                VARCHAR(10)  NOT NULL CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
  language               VARCHAR(5)   NOT NULL DEFAULT 'es',
  subject                VARCHAR(200),                       -- solo correo
  body                   TEXT         NOT NULL,              -- con {{variables}}
  variables              TEXT[]       NOT NULL,              -- orden de las variables (WhatsApp usa {{1}}, {{2}}… en este orden)
  provider_template_name VARCHAR(80),                        -- WhatsApp: nombre de la plantilla aprobada por Meta
  provider_approved      BOOLEAN      NOT NULL DEFAULT FALSE,
  active                 BOOLEAN      NOT NULL DEFAULT TRUE,
  version                INT          NOT NULL DEFAULT 1,
  updated_by             INT,                                -- id del usuario (sin clave foránea: los datos de arranque no deben borrarse al reiniciar los usuarios de demostración)
  updated_at             TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT message_templates_unique UNIQUE (code, channel, language)
);

-- Textos mínimos: solo lo indispensable (código de solicitud, fecha, hora, sede). Sin información clínica.
-- Los de WhatsApp quedan SIN aprobar: Meta debe aprobar cada texto y su nombre se registra en el panel.
INSERT INTO message_templates (code, channel, subject, body, variables) VALUES
  ('SOLICITUD_RECIBIDA','SMS',NULL,'Clinica Salud Divina: recibimos su solicitud {{code}}. Esta pendiente de revision; todavia no es una cita confirmada.',ARRAY['code']),
  ('SOLICITUD_RECIBIDA','WHATSAPP',NULL,'Clínica Salud Divina: recibimos su solicitud {{code}}. Está pendiente de revisión; todavía no es una cita confirmada.',ARRAY['code']),
  ('SOLICITUD_RECIBIDA','EMAIL','Clínica Salud Divina · Recibimos su solicitud {{code}}','Recibimos su solicitud {{code}}.\n\nEstá pendiente de revisión: todavía no es una cita confirmada. La Clínica la revisará y le informará.',ARRAY['code']),
  ('INFORMACION_SOLICITADA','SMS',NULL,'Clinica Salud Divina: necesitamos informacion adicional para su solicitud {{code}}. Consulte el estado en el portal.',ARRAY['code']),
  ('INFORMACION_SOLICITADA','WHATSAPP',NULL,'Clínica Salud Divina: necesitamos información adicional para su solicitud {{code}}. Consulte el estado en el portal.',ARRAY['code']),
  ('INFORMACION_SOLICITADA','EMAIL','Clínica Salud Divina · Necesitamos información sobre su solicitud {{code}}','Necesitamos información adicional para continuar con su solicitud {{code}}.\n\nConsulte el estado en el portal de citas.',ARRAY['code']),
  ('CITA_CONFIRMADA','SMS',NULL,'Clinica Salud Divina: su cita {{code}} quedo confirmada para el {{date}} a las {{time}} en {{site}}.',ARRAY['code','date','time','site']),
  ('CITA_CONFIRMADA','WHATSAPP',NULL,'Clínica Salud Divina: su cita {{code}} quedó confirmada para el {{date}} a las {{time}} en {{site}}.',ARRAY['code','date','time','site']),
  ('CITA_CONFIRMADA','EMAIL','Clínica Salud Divina · Cita confirmada {{code}}','Su cita {{code}} quedó confirmada.\n\nFecha: {{date}}\nHora: {{time}}\nSede: {{site}}',ARRAY['code','date','time','site']),
  ('CITA_REPROGRAMADA','SMS',NULL,'Clinica Salud Divina: el horario de {{code}} cambio a {{date}} a las {{time}} en {{site}}. La Clinica confirmara el nuevo horario si hace falta.',ARRAY['code','date','time','site']),
  ('CITA_REPROGRAMADA','WHATSAPP',NULL,'Clínica Salud Divina: el horario de {{code}} cambió a {{date}} a las {{time}} en {{site}}. La Clínica confirmará el nuevo horario si hace falta.',ARRAY['code','date','time','site']),
  ('CITA_REPROGRAMADA','EMAIL','Clínica Salud Divina · Cambio de horario {{code}}','El horario de {{code}} cambió.\n\nNueva fecha: {{date}}\nHora: {{time}}\nSede: {{site}}\n\nLa Clínica confirmará el nuevo horario si hace falta.',ARRAY['code','date','time','site']),
  ('CITA_CANCELADA','SMS',NULL,'Clinica Salud Divina: la cita {{code}} fue cancelada. Para solicitar otra, ingrese al portal.',ARRAY['code']),
  ('CITA_CANCELADA','WHATSAPP',NULL,'Clínica Salud Divina: la cita {{code}} fue cancelada. Para solicitar otra, ingrese al portal.',ARRAY['code']),
  ('CITA_CANCELADA','EMAIL','Clínica Salud Divina · Cita cancelada {{code}}','La cita {{code}} fue cancelada.\n\nPara solicitar otra, ingrese al portal de citas.',ARRAY['code']),
  ('SOLICITUD_RECHAZADA','SMS',NULL,'Clinica Salud Divina: no fue posible atender la solicitud {{code}}. Puede pedir otro horario en el portal.',ARRAY['code']),
  ('SOLICITUD_RECHAZADA','WHATSAPP',NULL,'Clínica Salud Divina: no fue posible atender la solicitud {{code}}. Puede pedir otro horario en el portal.',ARRAY['code']),
  ('SOLICITUD_RECHAZADA','EMAIL','Clínica Salud Divina · Solicitud {{code}}','No fue posible atender la solicitud {{code}}.\n\nPuede pedir otro horario en el portal de citas.',ARRAY['code']),
  ('RECORDATORIO','SMS',NULL,'Clinica Salud Divina: le recordamos su cita {{code}} el {{date}} a las {{time}} en {{site}}.',ARRAY['code','date','time','site']),
  ('RECORDATORIO','WHATSAPP',NULL,'Clínica Salud Divina: le recordamos su cita {{code}} el {{date}} a las {{time}} en {{site}}.',ARRAY['code','date','time','site']),
  ('RECORDATORIO','EMAIL','Clínica Salud Divina · Recordatorio de su cita {{code}}','Le recordamos su cita {{code}}.\n\nFecha: {{date}}\nHora: {{time}}\nSede: {{site}}',ARRAY['code','date','time','site']);

-- ---------- Bajas ----------
CREATE TABLE communication_optouts (
  id         SERIAL PRIMARY KEY,
  channel    VARCHAR(10)  NOT NULL CHECK (channel IN ('WHATSAPP','SMS','EMAIL')),
  recipient  VARCHAR(160) NOT NULL,
  source     VARCHAR(30)  NOT NULL,                          -- QUEJA_CORREO, RESPUESTA_PACIENTE, PERSONAL…
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT communication_optouts_unique UNIQUE (channel, recipient)
);

-- ---------- Ajustes administrables ----------
CREATE TABLE settings (
  key        VARCHAR(60) PRIMARY KEY,
  value      JSONB       NOT NULL,
  updated_by INT,                                           -- id del usuario (sin clave foránea, igual que en message_templates)
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO settings (key, value) VALUES
  ('reminder_hours', '[24, 2]'),                            -- horas antes de la cita en que se envía un recordatorio
  ('auto_channels', '["WHATSAPP"]'),                        -- canales de las notificaciones automáticas
  ('quiet_hours', '{"start": "21:00", "end": "07:00"}');   -- los recordatorios no se envían en este rango (hora de Colombia)

-- ---------- Permisos ----------
INSERT INTO permissions (code, description) VALUES
  ('communications:read',   'Consultar el historial de comunicaciones'),
  ('communications:send',   'Enviar mensajes a pacientes desde el centro de comunicaciones'),
  ('communications:manage', 'Administrar plantillas, recordatorios y canales automáticos')
ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code LIKE 'communications:%' WHERE r.code IN ('ADMINISTRADOR','COORDINADOR')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('communications:read','communications:send') WHERE r.code = 'ADMISIONISTA'
ON CONFLICT DO NOTHING;

-- ---------- Endurecimiento para Supabase ----------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['communications','communication_events','message_templates','communication_optouts','settings']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
  END IF;
END $$;
