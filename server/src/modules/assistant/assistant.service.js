import { config } from '../../config.js';
import { query } from '../../db/pool.js';
import { notificationChannelStatus } from '../integrations/notifications.service.js';
import { FINAL_SQL } from '../appointments/status.js';
import { scopedAppointmentsSql } from '../security/scope.js';

/**
 * Agente de gestión de citas — apoyo al personal administrativo.
 *
 * Es de SOLO LECTURA: analiza los datos con reglas determinísticas y devuelve hallazgos con una
 * acción sugerida. Nunca confirma, cancela ni modifica solicitudes: esas acciones las ejecuta
 * siempre una persona autorizada desde el panel (y quedan auditadas a su nombre).
 *
 * Arquitectura preparada para crecer: cada regla es una función independiente que devuelve
 * `{ key, severity, title, suggestion, items }`. Un futuro agente con modelo de lenguaje puede
 * consumir este mismo resumen como contexto, sin acceso de escritura a la base de datos.
 */
const ITEM = `a.id, a.code, a.status, a.start_at AS "startAt", a.created_at AS "createdAt",
              pa.full_name AS "patientName", sp.name AS "specialtyName", pr.full_name AS "professionalName"`;
const FROM = `FROM __APPTS__ a
              JOIN patients pa ON pa.id = a.patient_id
              JOIN specialties sp ON sp.id = a.specialty_id
              JOIN professionals pr ON pr.id = a.professional_id
              JOIN sites si ON si.id = a.site_id`;
const OPEN = `a.status NOT IN ${FINAL_SQL}`;
const UNRESOLVED = "a.status IN ('PENDIENTE','EN_GESTION','INFO_SOLICITADA','REPROGRAMADA')";
const BLOCKING = "('CONFIRMADA','REGISTRADA_EN_SALUDSYSTEM12','ATENDIDA')";

const RULES = [
  {
    key: 'sin_gestionar',
    severity: 'alta',
    title: (n) => `${n} solicitud(es) pendiente(s) sin gestionar hace más de ${config.staleRequestHours} horas`,
    suggestion: 'Revíselas y confírmelas, rechácelas o solicite información al paciente.',
    sql: `SELECT ${ITEM} ${FROM}
           WHERE a.status = 'PENDIENTE' AND a.created_at < now() - make_interval(hours => $1)
           ORDER BY a.created_at LIMIT 50`,
    params: () => [config.staleRequestHours],
  },
  {
    key: 'fecha_vencida',
    severity: 'alta',
    title: (n) => `${n} solicitud(es) sin resolver cuya fecha solicitada ya pasó`,
    suggestion: 'Reprográmelas con el paciente o ciérrelas (rechazar o cancelar) indicando el motivo.',
    sql: `SELECT ${ITEM} ${FROM}
           WHERE a.status IN ('PENDIENTE','EN_GESTION','INFO_SOLICITADA','REPROGRAMADA') AND a.start_at < now()
           ORDER BY a.start_at LIMIT 50`,
  },
  {
    key: 'conflicto_agenda',
    severity: 'alta',
    title: (n) => `${n} cita(s) activa(s) en conflicto con la agenda`,
    suggestion: 'El profesional, el servicio o la sede están inactivos, o hay un bloqueo, festivo o ausencia en ese horario. Reprograme o cancele.',
    sql: `SELECT ${ITEM},
                 CASE WHEN NOT pr.active THEN 'Profesional inactivo'
                      WHEN NOT sp.active THEN 'Servicio inactivo'
                      WHEN NOT si.active THEN 'Sede inactiva'
                      ELSE 'Bloqueo, festivo o ausencia en ese horario' END AS detail
            ${FROM}
           WHERE ${OPEN} AND a.start_at > now()
             AND (NOT pr.active OR NOT sp.active OR NOT si.active OR EXISTS (
                   SELECT 1 FROM agenda_exceptions e
                    WHERE e.kind <> 'APERTURA_EXTRA' AND e.start_at < a.end_at AND e.end_at > a.start_at
                      AND (e.site_id IS NULL OR e.site_id = a.site_id)
                      AND (e.professional_id IS NULL OR e.professional_id = a.professional_id)))
           ORDER BY a.start_at LIMIT 50`,
  },
  {
    key: 'horario_ocupado',
    severity: 'alta',
    title: (n) => `${n} solicitud(es) sin confirmar cuyo horario preferido ya fue ocupado por una cita confirmada`,
    suggestion: 'No podrán confirmarse en ese horario: reprográmelas con el paciente eligiendo otra alternativa, o rechácelas.',
    sql: `SELECT ${ITEM}, 'Ocupado por ' || COALESCE((SELECT v.code FROM __APPTS__ v WHERE v.id = b.id), 'una cita de otra sede') AS detail
            ${FROM}
            JOIN appointments b ON b.professional_id = a.professional_id AND b.id <> a.id
                 AND b.status IN ${BLOCKING} AND b.start_at < a.end_at AND b.end_at > a.start_at
           WHERE ${UNRESOLVED} AND a.start_at > now()
           ORDER BY a.start_at LIMIT 50`,
  },
  {
    key: 'misma_preferencia',
    severity: 'media',
    title: (n) => `${n} solicitud(es) sin confirmar que piden el mismo horario que otra`,
    suggestion: 'Solo una podrá confirmarse en ese horario. Al confirmar una, ofrezca otra alternativa a las demás.',
    sql: `SELECT ${ITEM}, 'Mismo horario que ' || b.code AS detail
            ${FROM}
            JOIN __APPTS__ b ON b.professional_id = a.professional_id AND b.id <> a.id
                 AND b.status IN ('PENDIENTE','EN_GESTION','INFO_SOLICITADA','REPROGRAMADA')
                 AND b.start_at < a.end_at AND b.end_at > a.start_at
           WHERE ${UNRESOLVED} AND a.start_at > now()
             AND NOT EXISTS (SELECT 1 FROM appointments c WHERE c.professional_id = a.professional_id
                  AND c.status IN ${BLOCKING} AND c.start_at < a.end_at AND c.end_at > a.start_at)
           ORDER BY a.start_at, a.created_at LIMIT 50`,
  },
  {
    key: 'solapadas',
    severity: 'alta',
    title: (n) => `${n} cita(s) confirmada(s) que se cruzan con otra confirmada del mismo profesional`,
    suggestion: 'No debería ocurrir (control de integridad): reprograme una de las dos citas e informe al Área de Sistemas.',
    sql: `SELECT ${ITEM}, 'Se cruza con ' || COALESCE((SELECT v.code FROM __APPTS__ v WHERE v.id = b.id), 'una cita de otra sede') AS detail
            ${FROM}
            JOIN appointments b ON b.professional_id = a.professional_id AND b.id <> a.id
                 AND b.status IN ${BLOCKING} AND b.start_at < a.end_at AND b.end_at > a.start_at
           WHERE a.status IN ${BLOCKING} AND a.start_at > now()
           ORDER BY a.start_at LIMIT 50`,
  },
  {
    key: 'posibles_duplicados',
    severity: 'media',
    title: (n) => `${n} solicitud(es) posiblemente duplicada(s)`,
    suggestion: 'El mismo paciente tiene más de una solicitud activa del mismo servicio. Verifique con el paciente y cierre la que sobre.',
    sql: `SELECT ${ITEM}, 'También tiene ' || b.code AS detail
            ${FROM}
            JOIN __APPTS__ b ON b.patient_id = a.patient_id AND b.specialty_id = a.specialty_id AND b.id < a.id
                 AND b.status NOT IN ${FINAL_SQL} AND b.end_at > now()
           WHERE ${OPEN} AND a.end_at > now()
           ORDER BY a.created_at LIMIT 50`,
  },
  {
    key: 'reprogramadas',
    severity: 'media',
    title: (n) => `${n} cita(s) reprogramada(s) por reconfirmar`,
    suggestion: 'Confirme con el paciente la nueva fecha y hora.',
    sql: `SELECT ${ITEM} ${FROM} WHERE a.status = 'REPROGRAMADA' AND a.start_at >= now() ORDER BY a.start_at LIMIT 50`,
  },
  {
    key: 'info_pendiente',
    severity: 'media',
    title: (n) => `${n} solicitud(es) esperando información del paciente`,
    suggestion: 'Si el paciente ya respondió, retome la solicitud; si no, contáctelo de nuevo.',
    sql: `SELECT ${ITEM} ${FROM} WHERE a.status = 'INFO_SOLICITADA' AND a.start_at >= now() ORDER BY a.updated_at LIMIT 50`,
  },
  {
    key: 'sin_cerrar',
    severity: 'baja',
    title: (n) => `${n} cita(s) confirmada(s) de días anteriores sin marcar como atendida`,
    suggestion: 'Marque la cita como atendida o cancélela si el paciente no asistió.',
    sql: `SELECT ${ITEM} ${FROM}
           WHERE a.status IN ('CONFIRMADA','REGISTRADA_EN_SALUDSYSTEM12') AND a.end_at < now() - interval '12 hours'
           ORDER BY a.start_at DESC LIMIT 50`,
  },
];

export async function operationalSummary(scope = null) {
  const apptsSql = scopedAppointmentsSql(scope);
  const findings = [];
  for (const rule of RULES) {
    const { rows } = await query(rule.sql.replaceAll("__APPTS__", apptsSql), rule.params?.() ?? []);
    if (rows.length) {
      findings.push({
        key: rule.key, severity: rule.severity, title: rule.title(rows.length), suggestion: rule.suggestion, items: rows,
      });
    }
  }

  const { rows: setup } = await query(
    `SELECT (SELECT count(*)::int FROM specialties WHERE active) AS services,
            (SELECT count(*)::int FROM sites WHERE active) AS sites,
            (SELECT count(*)::int FROM professionals WHERE active) AS professionals,
            (SELECT count(*)::int FROM schedules) AS schedules`,
  );
  const missing = [];
  if (!setup[0].sites) missing.push('sedes');
  if (!setup[0].services) missing.push('servicios');
  if (!setup[0].professionals) missing.push('profesionales');
  if (!setup[0].schedules) missing.push('horarios de atención');

  return {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    findings,
    // Sin esta configuración el portal no puede ofrecer horarios a los pacientes.
    setupPending: missing,
    notificationChannel: notificationChannelStatus(),
  };
}
