import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config.js';
import { query, withTransaction } from '../../db/pool.js';
import { asyncHandler, badRequest, notFound, parse } from '../../lib/errors.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { audit } from '../audit/audit.service.js';
import { findPatient, listAppointments } from '../appointments/appointments.service.js';
import { patientScopeCondition } from '../security/scope.js';
import { documentNumber, documentType, patientIdentityFields, queryId } from '../appointments/schemas.js';

// Gestión de pacientes (/api/staff/patients). Solo identificación y contacto: sin datos clínicos.
// El documento (tipo + número) es único en la base de datos: no puede haber pacientes duplicados.
const router = Router();
router.use(requireAuth);

const idParam = z.object({ id: queryId });

/** Un paciente fuera del alcance del usuario responde igual que uno inexistente (404). */
async function assertPatientInScope(req, id) {
  const params = [id];
  const cond = patientScopeCondition(req.accessContext.scope, 'p.id', (v) => { params.push(v); return `$${params.length}`; });
  const { rows } = await query(`SELECT 1 FROM patients p WHERE p.id = $1 AND ${cond}`, params);
  if (!rows[0]) throw notFound('Paciente no encontrado');
}

// Búsqueda exacta por documento para prellenar el formulario de nueva cita.
router.get('/lookup', requirePermission('patients:read'), asyncHandler(async (req, res) => {
  res.json(await findPatient(req, parse(z.object({ documentType, documentNumber }), req.query), req.accessContext.scope));
}));

router.get('/', requirePermission('patients:read'), asyncHandler(async (req, res) => {
  const f = parse(z.object({
    q: z.string().trim().max(60).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(5).max(100).default(20),
  }), req.query);
  const params = [f.q ? `%${f.q}%` : null, f.pageSize, (f.page - 1) * f.pageSize];
  const inScope = patientScopeCondition(req.accessContext.scope, 'p.id', (v) => { params.push(v); return `$${params.length}`; });
  const { rows } = await query(
    `SELECT p.id, p.document_type AS "documentType", p.document_number AS "documentNumber", p.full_name AS "fullName",
            p.phone, p.email, p.created_at AS "createdAt",
            (SELECT count(*)::int FROM appointments a WHERE a.patient_id = p.id) AS "requestCount",
            (SELECT max(a.start_at) FROM appointments a WHERE a.patient_id = p.id) AS "lastAppointmentAt",
            count(*) OVER()::int AS total
       FROM patients p
      WHERE ($1::text IS NULL OR p.full_name ILIKE $1 OR p.document_number ILIKE $1) AND ${inScope}
      ORDER BY p.full_name, p.id LIMIT $2 OFFSET $3`,
    params,
  );
  // Buscar en el listado de pacientes es un acceso a datos personales: se audita (sin el texto buscado).
  await audit(req, { action: 'LISTAR_PACIENTES', module: 'patients', entity: 'patient', detail: { conFiltro: Boolean(f.q), resultados: rows.length } });
  res.json({ items: rows.map(({ total: _t, ...r }) => r), total: rows[0]?.total ?? 0, page: f.page, pageSize: f.pageSize });
}));

router.get('/:id', requirePermission('patients:read'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  await assertPatientInScope(req, id);
  const { rows } = await query(
    `SELECT id, document_type AS "documentType", document_number AS "documentNumber", full_name AS "fullName",
            first_names AS "firstNames", last_names AS "lastNames", phone, email,
            phone_verified_at AS "phoneVerifiedAt", phone_verification_method AS "phoneVerificationMethod",
            created_at AS "createdAt", updated_at AS "updatedAt"
       FROM patients WHERE id = $1`,
    [id],
  );
  if (!rows[0]) throw notFound('Paciente no encontrado');
  const [appointments, consents] = await Promise.all([
    listAppointments({ patientId: id, sort: 'created', page: 1, pageSize: 100 }, req.accessContext),
    query(
      `SELECT c.consent_type AS "consentType", c.granted, c.text_version AS "textVersion", c.channel,
              (c.phone_verification_id IS NOT NULL) AS "phoneVerified",
              c.created_at AS "createdAt", a.code AS "appointmentCode",
              c.purpose, c.evidence_type AS "evidenceType", c.evidence_note AS "evidenceNote", ru.username AS "recordedBy"
         FROM consent_records c LEFT JOIN appointments a ON a.id = c.appointment_id LEFT JOIN users ru ON ru.id = c.recorded_by
        WHERE c.patient_id = $1 ORDER BY c.created_at DESC, c.id DESC LIMIT 50`,
      [id],
    ),
  ]);
  await audit(req, { action: 'VER_PACIENTE', module: 'patients', entity: 'patient', entityId: id });
  res.json({ ...rows[0], appointments: appointments.items, consents: consents.rows });
}));

// Solo se pueden corregir nombres y datos de contacto. El documento identifica al paciente:
// no se edita desde aquí (un cambio de documento requiere un proceso de verificación aparte).
router.patch('/:id', requirePermission('patients:update'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const body = parse(z.object(patientIdentityFields).partial(), req.body);
  const changed = Object.keys(body);
  if (!changed.length) throw badRequest('Nada que actualizar');
  await assertPatientInScope(req, id);

  await withTransaction(async (db) => {
    const { rows } = await db.query('SELECT first_names, last_names, full_name FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw notFound('Paciente no encontrado');
    const sets = ['updated_at = now()'];
    const params = [id];
    const set = (col, value) => { params.push(value); sets.push(`${col} = $${params.length}`); };
    if (body.phone !== undefined) {
      // Solo el personal autorizado (patients:manage) cambia el teléfono registrado: queda como confirmado por el personal.
      set('phone', body.phone);
      sets.push('phone_verified_at = now()', "phone_verification_method = 'PERSONAL'");
    }
    if (body.email !== undefined) set('email', body.email || null);
    if (body.firstNames !== undefined || body.lastNames !== undefined) {
      if (body.firstNames === undefined || body.lastNames === undefined) throw badRequest('Envíe nombres y apellidos juntos');
      set('first_names', body.firstNames);
      set('last_names', body.lastNames);
      set('full_name', `${body.firstNames} ${body.lastNames}`.replace(/\s+/g, ' '));
    }
    await db.query(`UPDATE patients SET ${sets.join(', ')} WHERE id = $1`, params);
    // En la bitácora queda QUÉ campos cambió quién, no los valores (minimización de datos personales en logs).
    await audit(req, { action: 'ACTUALIZAR_PACIENTE', module: 'patients', entity: 'patient', entityId: id, detail: { campos: changed } }, db);
  });
  res.json({ ok: true });
}));

/**
 * Autorización verbal: el paciente autoriza de palabra (llamada, presencial, videollamada) o por un
 * mensaje escrito, y una persona del personal lo registra. No es evidencia técnica de identidad:
 * queda quién lo registró, cuándo, cómo ocurrió, con qué finalidad y una nota obligatoria. No se
 * vincula a ninguna verificación por código (no se inventa evidencia que no existe).
 */
router.post('/:id/consents', requirePermission('consents:manage'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const body = parse(z.object({
    consentType: z.enum(['TRATAMIENTO_DATOS', 'CONTACTO_NOTIFICACIONES']),
    granted: z.boolean(),
    purpose: z.string().trim().min(5, 'Indique la finalidad').max(200),
    evidenceType: z.enum(['LLAMADA', 'PRESENCIAL', 'VIDEOLLAMADA', 'MENSAJE_ESCRITO']),
    evidenceNote: z.string().trim().min(10, 'Describa cómo se obtuvo la autorización (mínimo 10 caracteres)').max(500),
    appointmentId: queryId.optional(),
  }), req.body);

  const record = await withTransaction(async (db) => {
    await assertPatientInScope(req, id);
    const { rows: [p] } = await db.query('SELECT id FROM patients WHERE id = $1 FOR UPDATE', [id]);
    if (!p) throw notFound('Paciente no encontrado');
    if (body.appointmentId) {
      const { rows } = await db.query('SELECT 1 FROM appointments WHERE id = $1 AND patient_id = $2', [body.appointmentId, id]);
      if (!rows[0]) throw badRequest('La solicitud indicada no pertenece a este paciente');
    }
    const { rows: [c] } = await db.query(
      `INSERT INTO consent_records
         (patient_id, appointment_id, consent_type, granted, text_version, channel, recorded_by, purpose, evidence_type, evidence_note)
       VALUES ($1,$2,$3,$4,$5,'VERBAL',$6,$7,$8,$9) RETURNING id, created_at`,
      [id, body.appointmentId ?? null, body.consentType, body.granted, config.consentVersion, req.user.id,
        body.purpose, body.evidenceType, body.evidenceNote],
    );
    if (body.consentType === 'TRATAMIENTO_DATOS') {
      await db.query(
        body.granted
          ? 'UPDATE patients SET data_consent_at = now(), consent_version = $2, updated_at = now() WHERE id = $1'
          : 'UPDATE patients SET data_consent_at = NULL, consent_version = NULL, updated_at = now() WHERE id = $1',
        body.granted ? [id, config.consentVersion] : [id],
      );
    }
    // La bitácora guarda qué se registró y cómo, no el contenido de la nota.
    await audit(req, {
      action: 'REGISTRAR_AUTORIZACION_VERBAL', module: 'patients', entity: 'patient', entityId: id,
      detail: { tipo: body.consentType, otorgada: body.granted, evidencia: body.evidenceType, solicitud: body.appointmentId ?? null },
    }, db);
    return c;
  });
  res.status(201).json({ id: record.id, createdAt: record.created_at });
}));

export default router;
