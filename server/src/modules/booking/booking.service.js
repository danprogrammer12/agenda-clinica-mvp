import crypto from 'node:crypto';
import { config } from '../../config.js';
import { withTransaction } from '../../db/pool.js';
import { badRequest, conflict, HttpError } from '../../lib/errors.js';
import { addDays, localDate, localTime, toInstant } from '../../lib/time.js';
import { audit } from '../audit/audit.service.js';
import { assertBookingTargetInScope } from '../security/targets.js';
import { assertBookableDate, assertPublicDate, getAvailability, getPublicMinDate, reserveSlot } from '../catalog/availability.service.js';
import { enqueueNotification, NotificationEvent } from '../integrations/notifications.service.js';
import { toE164 } from '../integrations/otp-channels.js';
import { issuePatientLink } from '../patient-links/patient-links.service.js';
import { FINAL_SQL, Status } from '../appointments/status.js';
import { lockVerification, markVerificationUsed } from '../verification/verification.service.js';

/**
 * MOTOR COMÚN DE AGENDAMIENTO — portal web, panel administrativo y WhatsApp usan estas funciones;
 * ningún canal implementa reglas propias de disponibilidad, pacientes, cupos, duplicados ni autorizaciones.
 *
 * Reglas por canal (D17):
 *  - Portal: crea una SOLICITUD (PENDIENTE). Nunca confirma.
 *  - Panel: el personal crea la cita (CONFIRMADA o EN_GESTION) y gestiona todas.
 *  - WhatsApp: reserva y CONFIRMA solo si (1) el turno sigue libre al confirmar (bloqueo + revalidación),
 *    (2) la solicitud es atribuible al titular (el número que escribe es el teléfono confirmado del paciente,
 *    o el paciente es nuevo) y (3) hay evidencia de la confirmación expresa del paciente.
 *  - Comunes: idempotencia opcional (un reintento no duplica) y la respuesta de éxito solo se entrega
 *    después de COMMIT: «cita confirmada» significa que ya está persistida.
 */

// Niveles de verificación que se atribuyen al titular (cuentan en su cupo y registran su autorización).
const ATTRIBUTABLE = ['PERSONAL', 'OTP_TITULAR', 'WHATSAPP_TITULAR'];
const NOT_ATTRIBUTABLE = ['SIN_VERIFICAR', 'OTP_OTRO_TELEFONO', 'WHATSAPP_OTRO_TELEFONO'];
const sqlList = (arr) => `(${arr.map((v) => `'${v}'`).join(',')})`;

const isUniqueViolation = (err) => err.code === '23505';
const hashRequest = (obj) => crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');

/** Clave de idempotencia válida (la genera el cliente o el webhook del proveedor). */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{16,80}$/;

/**
 * Reserva la clave dentro de la transacción. Si ya se usó con los mismos datos devuelve la respuesta
 * guardada; con otros datos, 409. Dos peticiones simultáneas con la misma clave se serializan en la PK.
 */
async function claimIdempotency(db, scope, key, requestHash) {
  if (!key) return null;
  const { rows } = await db.query(
    `INSERT INTO idempotency_keys (scope, key, request_hash) VALUES ($1, $2, $3)
     ON CONFLICT (scope, key) DO NOTHING RETURNING key`,
    [scope, key, requestHash],
  );
  if (rows.length) return null;
  const { rows: [prev] } = await db.query('SELECT request_hash, response FROM idempotency_keys WHERE scope = $1 AND key = $2', [scope, key]);
  if (prev.request_hash !== requestHash) throw conflict('La clave de idempotencia ya se usó con otros datos.');
  if (!prev.response) throw conflict('La operación con esta clave aún se está procesando. Intente de nuevo.');
  return prev.response;
}

/**
 * Núcleo único: crea una solicitud o cita en UNA transacción (paciente sin duplicar, nivel de verificación,
 * cupos, duplicados, turno con bloqueo, autorizaciones con evidencia, historial, notificación, auditoría).
 */
async function createAppointment(req, input, {
  channel, status, assignedTo = null, historyNote, auditAction, auditModule, publicRules,
  idempotencyScope = null, idempotencyKey = null, requireAttributable = false,
}) {
  const { specialtyId, siteId, professionalId, date, time } = input;
  if (publicRules) await assertPublicDate(date); else assertBookableDate(date);
  const fullName = `${input.firstNames} ${input.lastNames}`.replace(/\s+/g, ' ').trim();
  const email = input.email || null;
  const userId = req.user?.id ?? null;
  const requestHash = idempotencyKey ? hashRequest({ channel, input: { ...input, verificationToken: undefined } }) : null;

  try {
    return await withTransaction(async (db) => {
      const replay = await claimIdempotency(db, idempotencyScope, idempotencyKey, requestHash);
      if (replay) return { ...replay, replayed: true };

      const { rows: serviceRows } = await db.query(
        'SELECT name, requires_reason FROM specialties WHERE id = $1 AND active', [specialtyId],
      );
      if (!serviceRows[0]) throw badRequest('El servicio seleccionado no está disponible');
      if (serviceRows[0].requires_reason && !input.reason) {
        throw badRequest('Este servicio requiere indicar el motivo de la consulta');
      }

      // Teléfono verificado por el canal: código OTP (portal) o el propio número que escribe (WhatsApp).
      let verified = null;
      if (channel === 'PORTAL' && input.verificationToken) {
        verified = await lockVerification(db, { token: input.verificationToken, ...input });
      } else if (channel === 'WHATSAPP' && input.verificationToken) {
        // Prueba fuerte: código enviado al teléfono YA REGISTRADO del paciente y escrito en el chat (el servidor eligió el destino).
        verified = await lockVerification(db, { token: input.verificationToken, ...input });
      } else if (channel === 'WHATSAPP') {
        verified = { id: null, channel: 'WHATSAPP', implicit: true }; // solo prueba que quien escribe controla ESE número de WhatsApp
      }
      if (channel === 'PORTAL' && !verified && config.portalVerification === 'required') {
        throw badRequest('Verifique su teléfono con el código que le enviamos antes de enviar la solicitud.');
      }

      // Paciente: un solo registro por tipo + número de documento (la fila queda bloqueada en la transacción).
      // Solo una verificación REAL (código OTP) o el personal confirman el teléfono de un registro nuevo. Escribir desde un número de
      // WhatsApp no lo confirma: si lo hiciera, el registro creado por un tercero valdría luego como prueba fuerte del titular.
      const phoneMethod = channel === 'ADMISIONES' ? 'PERSONAL'
        : verified && !verified.implicit ? `OTP_${verified.channel}` : null;
      const { rows: [patient] } = await db.query(
        `INSERT INTO patients (document_type, document_number, full_name, first_names, last_names, phone, email,
                               phone_verified_at, phone_verification_method)
         VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $8::varchar IS NULL THEN NULL ELSE now() END, $8::varchar)
         ON CONFLICT (document_type, document_number) DO UPDATE SET updated_at = patients.updated_at
         RETURNING id, phone, phone_verified_at, (xmax = 0) AS inserted`,
        [input.documentType, input.documentNumber, fullName, input.firstNames, input.lastNames, input.phone, email, phoneMethod],
      );

      // Nivel de verificación (D16 + D22). Verificar un teléfono no prueba la identidad, y un registro existente NUNCA lo reescribe
      // un canal público: solo el personal puede cambiar sus datos de contacto.
      //  - Portal con código: atribuible si el paciente es nuevo o si el teléfono verificado ES el que ya tiene registrado.
      //  - WhatsApp sin código: atribuible solo si el número del chat es el teléfono YA CONFIRMADO del paciente. Un documento nuevo,
      //    un teléfono sin confirmar o uno distinto NO bastan (cualquiera puede escribir un documento ajeno).
      //  - WhatsApp con código enviado al teléfono registrado: atribuible (prueba de control del teléfono del titular).
      const registeredPhone = toE164(patient.phone) === toE164(input.phone);
      let verification;
      let confirmPhoneOnly = false; // el teléfono registrado se confirma sin tocar nombres ni contacto
      if (channel === 'ADMISIONES') verification = 'PERSONAL';
      else if (!verified) verification = 'SIN_VERIFICAR';
      else if (verified.implicit) {
        verification = !patient.inserted && patient.phone_verified_at && registeredPhone ? 'WHATSAPP_TITULAR' : 'WHATSAPP_OTRO_TELEFONO';
      } else if (patient.inserted) verification = 'OTP_TITULAR';
      else if (registeredPhone) { verification = 'OTP_TITULAR'; confirmPhoneOnly = !patient.phone_verified_at; }
      else verification = 'OTP_OTRO_TELEFONO';
      const attributable = ATTRIBUTABLE.includes(verification);

      if (requireAttributable && !attributable) {
        // La transacción se revierte: tampoco queda creado el registro del paciente. El mensaje no revela si el documento existe.
        const err = new HttpError(409, 'No fue posible validar la identidad para confirmar la cita por este medio.');
        err.code = 'IDENTIDAD_NO_CONFIRMADA';
        throw err;
      }

      const patientUpdated = !patient.inserted && channel === 'ADMISIONES';
      if (patientUpdated) {
        await db.query(
          `UPDATE patients SET full_name = $2, first_names = $3, last_names = $4, phone = $5, email = $6,
                  phone_verified_at = now(), phone_verification_method = $7, updated_at = now()
            WHERE id = $1`,
          [patient.id, fullName, input.firstNames, input.lastNames, input.phone, email, phoneMethod],
        );
      } else if (confirmPhoneOnly) {
        await db.query(
          'UPDATE patients SET phone_verified_at = now(), phone_verification_method = $2, updated_at = now() WHERE id = $1',
          [patient.id, phoneMethod],
        );
      }

      // Cupos separados por nivel: lo no atribuible al titular nunca consume su cupo ni bloquea sus solicitudes.
      const bucket = `verification IN ${sqlList(attributable ? ATTRIBUTABLE : NOT_ATTRIBUTABLE)}`;
      const { rows: [active] } = await db.query(
        `SELECT count(*)::int AS n FROM appointments
          WHERE patient_id = $1 AND ${bucket} AND status NOT IN ${FINAL_SQL} AND start_at > now()`,
        [patient.id],
      );
      if (publicRules) {
        if (attributable && active.n >= config.maxActiveRequestsPerPatient) {
          throw conflict('Ya tiene el máximo de solicitudes activas. Comuníquese con la Clínica para gestionarlas.', 'MAX_ACTIVAS');
        }
        if (!attributable && active.n >= config.maxUnverifiedRequestsPerDocument) {
          throw conflict('Este documento ya tiene el máximo de solicitudes sin verificar. Verifique su teléfono con un código '
            + 'para continuar, o comuníquese con la Clínica.', 'MAX_SIN_VERIFICAR');
        }
        const { rows: dup } = await db.query(
          `SELECT 1 FROM appointments
            WHERE patient_id = $1 AND ${bucket} AND specialty_id = $2 AND status NOT IN ${FINAL_SQL}
              AND start_at >= $3 AND start_at < $4 LIMIT 1`,
          [patient.id, specialtyId, toInstant(date, '00:00'), toInstant(addDays(date, 1), '00:00')],
        );
        if (dup.length) {
          throw conflict('Ya tiene una solicitud activa de este servicio para ese día. Consulte su estado con el código que recibió.', 'SOLICITUD_DUPLICADA');
        }
      }

      // Turno: bloqueo de la fila del profesional + nueva consulta de disponibilidad (y el índice único de respaldo).
      // Continuidad: si el paciente ya fue atendido (o tiene cita) en este servicio, se prefiere el mismo profesional.
      const { rows: [prev] } = await db.query(
        `SELECT professional_id FROM appointments
          WHERE patient_id = $1 AND specialty_id = $2 AND status IN ('ATENDIDA','REGISTRADA_EN_SALUDSYSTEM12','CONFIRMADA')
          ORDER BY start_at DESC LIMIT 1`,
        [patient.id, specialtyId],
      );
      const slot = await reserveSlot(db, {
        specialtyId, siteId, professionalId: professionalId ?? null, date, time, preferredProfessionalId: prev?.professional_id ?? null,
      });

      const { rows: [appt] } = await db.query(
        `INSERT INTO appointments
           (patient_id, specialty_id, professional_id, site_id, start_at, end_at, status, reason, channel, assigned_to,
            contact_name, contact_phone, contact_email, verification, phone_verification_id, declared_consent_version,
            confirmation_evidence)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id, code, start_at, created_at`,
        [patient.id, specialtyId, slot.professionalId, slot.siteId, slot.startAt, slot.endAt, status, input.reason || null,
          channel, assignedTo, fullName, input.phone, email, verification, verified?.id ?? null,
          attributable ? null : input.consentVersion, input.confirmation ? JSON.stringify(input.confirmation) : null],
      );
      if (verified?.id) await markVerificationUsed(db, verified.id, appt.id);

      // Autorizaciones: solo con evidencia atribuible al titular. En WhatsApp se cita el mensaje de aceptación.
      if (attributable) {
        const consents = [['TRATAMIENTO_DATOS', true], ['CONTACTO_NOTIFICACIONES', Boolean(input.contactConsent)]];
        for (const [type, granted] of consents) {
          await db.query(
            `INSERT INTO consent_records
               (patient_id, appointment_id, consent_type, granted, text_version, channel, recorded_by, phone_verification_id, ip,
                purpose, evidence_type, evidence_note)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [patient.id, appt.id, type, granted, input.consentVersion, channel, userId, verified?.id ?? null,
              channel === 'PORTAL' ? req.ip ?? null : null,
              channel === 'WHATSAPP' ? 'Gestión de citas por WhatsApp' : null,
              channel === 'WHATSAPP' ? 'MENSAJE_ESCRITO' : null,
              channel === 'WHATSAPP' ? `Aceptación en la conversación de WhatsApp (mensaje ${input.consentEvidence?.messageId ?? 'sin id'})` : null],
          );
        }
        await db.query('UPDATE patients SET data_consent_at = now(), consent_version = $2 WHERE id = $1', [patient.id, input.consentVersion]);
      }

      await db.query(
        `INSERT INTO appointment_status_history (appointment_id, action, from_status, to_status, changed_by, note)
         VALUES ($1, 'CREAR', NULL, $2, $3, $4)`,
        [appt.id, status, userId, historyNote],
      );
      await enqueueNotification(db, {
        appointmentId: appt.id,
        eventType: status === Status.CONFIRMADA ? NotificationEvent.CITA_CONFIRMADA : NotificationEvent.SOLICITUD_RECIBIDA,
        payload: { code: appt.code },
      });
      await audit(req, {
        action: auditAction, module: auditModule, entity: 'appointment', entityId: appt.code,
        detail: {
          canal: channel, estado: status, verificacion: verification, pacienteNuevo: patient.inserted,
          registroPacienteActualizado: patientUpdated, solicitudesActivasPrevias: active.n,
          autorizacionRegistrada: attributable, autorizaContacto: attributable && Boolean(input.contactConsent),
          // Constancia de lo que el solicitante DECLARÓ (también sin teléfono verificado): cuándo (fecha de este registro), desde dónde (IP y canal)
          // y con qué texto (versión). Solo vale para esta solicitud: no se registra a nombre del paciente sin evidencia.
          autorizaContactoDeclarada: Boolean(input.contactConsent), versionTextoAutorizacion: input.consentVersion,
        },
      }, db);
      const managePath = await issuePatientLink(db, appt.id, userId);

      const result = {
        id: appt.id,
        code: appt.code,
        status,
        verification,
        receivedAt: appt.created_at,
        date: localDate(appt.start_at),
        time: localTime(appt.start_at),
        serviceName: serviceRows[0].name,
        professionalName: slot.professionalName,
        siteName: slot.siteName,
      };
      // El enlace privado solo viaja en esta respuesta: no se guarda con la clave de idempotencia.
      if (idempotencyKey) {
        await db.query('UPDATE idempotency_keys SET response = $3 WHERE scope = $1 AND key = $2', [idempotencyScope, idempotencyKey, JSON.stringify(result)]);
      }
      return { ...result, managePath };
    });
  } catch (err) {
    if (isUniqueViolation(err) && err.constraint !== 'idempotency_keys_pkey') {
      throw conflict('El horario seleccionado acaba de ser tomado. Por favor elija otro.', 'HORARIO_OCUPADO');
    }
    throw err;
  }
}

// ---------------------------------------------------------------- operaciones por canal

/** Portal: la solicitud queda PENDIENTE de revisión. Nunca se confirma sola (D17). */
export async function requestFromPortal(req, input, { idempotencyKey } = {}) {
  const { id: _id, ...result } = await createAppointment(req, input, {
    channel: 'PORTAL',
    status: Status.PENDIENTE,
    historyNote: 'Solicitud enviada por el paciente desde el portal',
    auditAction: 'CREAR_SOLICITUD',
    auditModule: 'portal',
    publicRules: true,
    idempotencyScope: 'portal-solicitud',
    idempotencyKey,
  });
  return result; // el id interno no se expone al portal
}

/**
 * WhatsApp sin prueba fuerte de identidad (documento nuevo, teléfono sin confirmar o distinto del confirmado, sin código válido):
 * queda una SOLICITUD pendiente de revisión, igual que en el portal. Nunca confirma ni reescribe el registro del paciente.
 */
export async function requestFromWhatsApp(req, input, { idempotencyKey } = {}) {
  if (!idempotencyKey || !IDEMPOTENCY_KEY.test(idempotencyKey)) throw badRequest('Falta una clave de idempotencia válida.');
  if (!toE164(input.phone)) throw badRequest('El número de WhatsApp no es válido.');
  const { id: _id, managePath, ...result } = await createAppointment(req, input, {
    channel: 'WHATSAPP',
    status: Status.PENDIENTE,
    historyNote: 'Solicitud enviada por el paciente desde WhatsApp (sin prueba fuerte de identidad: la confirma el personal)',
    auditAction: 'CREAR_SOLICITUD_WHATSAPP',
    auditModule: 'whatsapp',
    publicRules: true,
    idempotencyScope: 'whatsapp-solicitud',
    idempotencyKey,
  });
  return { ...result, managePath };
}

/** Panel: el personal registra una cita para un paciente que llamó o escribió (CONFIRMADA o EN_GESTION). */
export async function createByStaff(req, { confirmNow, note, ...input }, { idempotencyKey } = {}) {
  await assertBookingTargetInScope(req, input);
  return createAppointment(req, input, {
    channel: 'ADMISIONES',
    status: confirmNow ? Status.CONFIRMADA : Status.EN_GESTION,
    assignedTo: req.user.id,
    historyNote: note || 'Cita creada por el personal (llamada o mensaje del paciente)',
    auditAction: 'CREAR_CITA_ADMISIONES',
    auditModule: 'appointments',
    publicRules: false,
    idempotencyScope: 'panel-cita',
    idempotencyKey,
  });
}

/**
 * WhatsApp: reserva y CONFIRMA en una sola transacción. Exige:
 *  - `input.phone`: el número desde el que escribe el paciente (lo informa el webhook de Meta, no el paciente);
 *  - `input.confirmation`: { messageId, text, at } del mensaje en que el paciente confirmó expresamente
 *    fecha, hora, sede, profesional y servicio;
 *  - `input.consentEvidence`: { messageId } del mensaje en que aceptó la autorización (versión `consentVersion`);
 *  - `idempotencyKey`: normalmente el id del mensaje de confirmación (un reintento del webhook no duplica).
 * Si el documento tiene otro teléfono confirmado, NO confirma: 409 IDENTIDAD_NO_CONFIRMADA (pasar a un asesor).
 */
export async function bookAndConfirmWhatsApp(req, input, { idempotencyKey }) {
  if (!input.confirmation?.messageId || !input.confirmation?.text) {
    throw badRequest('Falta la evidencia de la confirmación expresa del paciente.');
  }
  if (!input.consentEvidence?.messageId) throw badRequest('Falta la evidencia de la autorización de tratamiento de datos.');
  if (!idempotencyKey || !IDEMPOTENCY_KEY.test(idempotencyKey)) throw badRequest('Falta una clave de idempotencia válida.');
  if (!toE164(input.phone)) throw badRequest('El número de WhatsApp no es válido.');
  const { id: _id, managePath, ...result } = await createAppointment(req, input, {
    channel: 'WHATSAPP',
    status: Status.CONFIRMADA,
    historyNote: `Reservada y confirmada por el paciente vía WhatsApp (confirmación expresa, mensaje ${input.confirmation.messageId})`,
    auditAction: 'CREAR_CITA_WHATSAPP',
    auditModule: 'whatsapp',
    publicRules: true,
    requireAttributable: true,
    idempotencyScope: 'whatsapp-reserva',
    idempotencyKey,
  });
  return { ...result, managePath };
}

// ---------------------------------------------------------------- transiciones (misma implementación para todos los canales)

// Confirmar, reprogramar, cancelar y los demás cambios de estado viven en appointments.service.js y ya los usan
// el panel y el enlace privado del paciente. Se exponen aquí para que WhatsApp y el agente consuman el motor por
// una sola puerta; ningún canal reimplementa la máquina de estados ni la revalidación al confirmar.
export {
  cancelAppointment, confirmAppointment, markAttended, markNoShow, rejectAppointment, rescheduleAndConfirm,
  rescheduleAppointment, requestInfo, takeAppointment,
} from '../appointments/appointments.service.js';

// ---------------------------------------------------------------- alternativas ante un conflicto

/**
 * Horarios libres más cercanos al pedido (mismo servicio; misma sede/profesional si se indicaron), en el día
 * pedido y los siguientes (hasta 14 días, dentro de la ventana de agendamiento). Nunca inventa horarios:
 * cada alternativa sale del mismo cálculo de disponibilidad que usa la reserva.
 */
export async function findAlternatives({ specialtyId, siteId = null, professionalId = null, date, time, limit = 5 }, { availability = getAvailability } = {}) {
  const target = toInstant(date, time).getTime();
  const today = localDate();
  const last = addDays(today, config.bookingWindowDays);
  const min = await getPublicMinDate();
  const found = [];
  for (let i = 0; i < 14 && found.length < limit * 3; i++) {
    const d = addDays(date, i);
    if (d < today || d > last || (min && d < min)) continue;
    const slots = await availability({ specialtyId, siteId, professionalId, date: d });
    for (const s of slots) {
      if (d === date && s.time === time && (!professionalId || s.professionalId === professionalId)) continue;
      const at = toInstant(d, s.time).getTime();
      if (at <= Date.now()) continue;
      found.push({ ...s, date: d, distance: Math.abs(at - target) });
    }
  }
  return found.sort((a, b) => a.distance - b.distance).slice(0, limit).map(({ distance: _d, ...s }) => s);
}
