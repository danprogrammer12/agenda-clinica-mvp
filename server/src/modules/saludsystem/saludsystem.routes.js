import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../../db/pool.js';
import { asyncHandler, badRequest, conflict, HttpError, notFound, parse } from '../../lib/errors.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import { queryId } from '../appointments/schemas.js';
import { audit } from '../audit/audit.service.js';
import { open } from '../../lib/secret-box.js';
import { scopeCondition } from '../security/scope.js';
import { getOutboxSettings, getPatientDataSettings, getSyncSettings } from './sync.service.js';
import { hashToken } from '../connector/connector.routes.js';
import { getAssignmentSettings } from '../assignment/assignment.js';
import { getAgendaSettings } from '../catalog/real-agenda.js';

// Parámetros de la integración con SaludSystem12 (/api/staff/saludsystem). Todo lo institucional se configura aquí, no en el código.
//   catalog:manage   → EPS, códigos de médicos, CUPS de servicios
//   appointments:*   → asignar EPS/autorización a una cita, reintentar un envío con error
//   settings:manage  → activar el puente y la forma de asignación (permiso protegido)
const router = Router();
router.use(requireAuth);
const inst = (req) => req.user.institution_id;
const fullScope = (req) => req.accessContext?.scope?.full === true;

/** Lo que vale para toda la institución (EPS, CUPS, ajustes) no lo cambia quien gestiona solo algunas sedes. */
function requireFullScope(req, _res, next) {
  next(fullScope(req) ? undefined : new HttpError(403, 'Esta configuración aplica a toda la institución'));
}

/** Condición de alcance (institución, sedes y agendas) sobre appointments `a`; agrega sus parámetros a `params`. */
const inScope = (req, params) => scopeCondition(req.accessContext.scope, { site: 'a.site_id', professional: 'a.professional_id' },
  (v) => { params.push(v); return `$${params.length}`; });

/**
 * El profesional debe ser de la institución y estar en el alcance. Para modificar (`write`) uno compartido, el alcance
 * debe cubrir TODAS sus sedes: sus códigos afectan a las demás.
 */
async function assertProfessional(db, req, id, { write = false, lock = false } = {}) {
  const { rows } = await db.query(`SELECT id FROM professionals WHERE id = $1 AND institution_id = $2${lock ? ' FOR UPDATE' : ''}`, [id, inst(req)]);
  if (!rows[0]) throw notFound('Profesional no encontrado');
  if (fullScope(req)) return;
  const { siteIds, professionalIds } = req.accessContext.scope;
  const { rows: sites } = await db.query('SELECT site_id FROM professional_sites WHERE professional_id = $1', [id]);
  const own = sites.filter((s) => siteIds.includes(s.site_id));
  if (!own.length && !professionalIds.includes(id)) throw notFound('Profesional no encontrado');
  if (write && (!own.length || own.length !== sites.length)) throw new HttpError(403, 'El profesional atiende en sedes fuera de su alcance');
}

const idParam = z.object({ id: queryId });
const code = z.string().trim().regex(/^[A-Za-z0-9-]{1,20}$/, 'Solo letras, números y guion (máx. 20)');
const cups = code.min(4);

// ---- EPS ----
const payerFields = {
  name: z.string().trim().min(3).max(120),
  saludsystemAdmin: code,
  active: z.boolean().optional(),
  portalBookable: z.boolean().optional(),
  requiresAuthorization: z.boolean().optional(),
  manualReview: z.boolean().optional(),
};
const PAYER_SELECT = `SELECT id, name, saludsystem_admin AS "saludsystemAdmin", active, portal_bookable AS "portalBookable",
  requires_authorization AS "requiresAuthorization", manual_review AS "manualReview" FROM payers`;

router.get('/payers', requirePermission('catalog:read', 'appointments:read'), asyncHandler(async (req, res) => {
  const { rows } = await query(`${PAYER_SELECT} WHERE institution_id = $1 ORDER BY name`, [inst(req)]);
  res.json(rows);
}));

router.post('/payers', requirePermission('catalog:manage'), requireFullScope, asyncHandler(async (req, res) => {
  const b = parse(z.object(payerFields), req.body);
  try {
    const { rows: [p] } = await query(
      `INSERT INTO payers (institution_id, name, saludsystem_admin, active, portal_bookable, requires_authorization, manual_review)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [inst(req), b.name, b.saludsystemAdmin, b.active ?? true, b.portalBookable ?? true, b.requiresAuthorization ?? false, b.manualReview ?? false],
    );
    await audit(req, { action: 'CREAR_EPS', module: 'catalog', entity: 'payer', entityId: p.id, detail: b });
    res.status(201).json({ id: p.id });
  } catch (err) {
    if (err.code === '23505') throw conflict('Ya existe una EPS con ese código de SaludSystem12');
    throw err;
  }
}));

router.patch('/payers/:id', requirePermission('catalog:manage'), requireFullScope, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const b = parse(z.object(payerFields).partial(), req.body);
  const map = { name: 'name', saludsystemAdmin: 'saludsystem_admin', active: 'active', portalBookable: 'portal_bookable',
    requiresAuthorization: 'requires_authorization', manualReview: 'manual_review' };
  const entries = Object.entries(b).filter(([, v]) => v !== undefined);
  if (!entries.length) throw badRequest('Nada que actualizar');
  try {
    const { rowCount } = await query(
      `UPDATE payers SET ${entries.map(([k], i) => `${map[k]} = $${i + 3}`).join(', ')}, updated_at = now() WHERE id = $1 AND institution_id = $2`,
      [id, inst(req), ...entries.map(([, v]) => v)],
    );
    if (!rowCount) throw notFound('EPS no encontrada');
  } catch (err) {
    if (err.code === '23505') throw conflict('Ya existe una EPS con ese código de SaludSystem12');
    throw err;
  }
  await audit(req, { action: 'ACTUALIZAR_EPS', module: 'catalog', entity: 'payer', entityId: id, detail: b });
  res.json({ ok: true });
}));

// ---- Códigos del profesional en SaludSystem12 (reemplaza la lista completa) ----
router.get('/professionals/:id/codes', requirePermission('catalog:read', 'professionals:read'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  await assertProfessional({ query }, req, id);
  const { rows } = await query(
    `SELECT c.code, c.is_primary AS "isPrimary", c.active FROM professional_external_codes c
       JOIN professionals p ON p.id = c.professional_id WHERE c.professional_id = $1 AND p.institution_id = $2 ORDER BY c.is_primary DESC, c.code`,
    [id, inst(req)],
  );
  res.json(rows);
}));

router.put('/professionals/:id/codes', requirePermission('catalog:manage', 'professionals:manage'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const { codes } = parse(z.object({
    codes: z.array(z.object({ code, isPrimary: z.boolean().optional(), active: z.boolean().optional() })).max(10),
  }), req.body);
  const list = codes.map((c) => ({ ...c, active: c.active ?? true }));
  if (new Set(list.map((c) => c.code)).size !== list.length) throw badRequest('Hay códigos repetidos');
  const primaries = list.filter((c) => c.isPrimary && c.active);
  if (list.some((c) => c.active) && primaries.length !== 1) throw badRequest('Indique exactamente un código principal activo (agenda en la que se registran las citas nuevas)');
  try {
    await withTransaction(async (db) => {
      await assertProfessional(db, req, id, { write: true, lock: true });
      await db.query('DELETE FROM professional_external_codes WHERE professional_id = $1', [id]);
      for (const c of list) {
        await db.query('INSERT INTO professional_external_codes (professional_id, code, is_primary, active) VALUES ($1,$2,$3,$4)',
          [id, c.code, Boolean(c.isPrimary), c.active]);
      }
      await audit(req, { action: 'ACTUALIZAR_CODIGOS_SALUDSYSTEM12', module: 'catalog', entity: 'professional', entityId: id, detail: { codigos: list.map((c) => c.code) } }, db);
    });
  } catch (err) {
    if (err.code === '23505') throw conflict('Uno de los códigos ya está asignado a otro profesional');
    throw err;
  }
  res.json({ ok: true });
}));

// ---- CUPS del servicio ----
router.patch('/services/:id', requirePermission('catalog:manage'), requireFullScope, asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const b = parse(z.object({ cupsFirst: cups.nullable(), cupsControl: cups.nullable() }).partial(), req.body);
  const sets = []; const vals = [];
  if (b.cupsFirst !== undefined) { vals.push(b.cupsFirst); sets.push(`saludsystem_cups_first = $${vals.length + 2}`); }
  if (b.cupsControl !== undefined) { vals.push(b.cupsControl); sets.push(`saludsystem_cups_control = $${vals.length + 2}`); }
  if (!sets.length) throw badRequest('Nada que actualizar');
  const { rowCount } = await query(`UPDATE specialties SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND institution_id = $2`, [id, inst(req), ...vals]);
  if (!rowCount) throw notFound('Servicio no encontrado');
  await audit(req, { action: 'ACTUALIZAR_CUPS_SERVICIO', module: 'catalog', entity: 'service', entityId: id, detail: b });
  res.json({ ok: true });
}));

// ---- EPS y autorización de una cita ----
router.patch('/appointments/:id/payer', requirePermission('appointments:update', 'appointments:manage'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const b = parse(z.object({ payerId: queryId.nullable(), authorizationNo: z.string().trim().max(30).nullable().optional() }), req.body);
  await withTransaction(async (db) => {
    const params = [id];
    const { rows: [a] } = await db.query(
      `SELECT a.id, a.status, a.saludsystem_sync_status AS sync FROM appointments a
        WHERE a.id = $1 AND ${inScope(req, params)} FOR UPDATE OF a`, params);
    if (!a) throw notFound('Cita no encontrada');
    if (a.sync === 'ENVIADO') throw conflict('La cita ya está registrada en SaludSystem12; la EPS se corrige allá');
    if (b.payerId) {
      const { rows } = await db.query('SELECT 1 FROM payers WHERE id = $1 AND institution_id = $2 AND active', [b.payerId, inst(req)]);
      if (!rows[0]) throw badRequest('La EPS indicada no existe o está inactiva');
    }
    await db.query('UPDATE appointments SET payer_id = $2, authorization_no = $3, updated_at = now() WHERE id = $1',
      [id, b.payerId, b.authorizationNo ?? null]);
    await audit(req, { action: 'ASIGNAR_EPS_CITA', module: 'appointments', entity: 'appointment', entityId: id, detail: { payerId: b.payerId, autorizacion: Boolean(b.authorizationNo) } }, db);
  });
  res.json({ ok: true });
}));

// ---- Estado de la cola y reintento ----
router.get('/status', requirePermission('appointments:read'), asyncHandler(async (req, res) => {
  const countParams = [];
  const { rows: counts } = await query(
    `SELECT a.saludsystem_sync_status AS status, count(*)::int AS n FROM appointments a
      WHERE ${inScope(req, countParams)} AND a.status IN ('CONFIRMADA','REGISTRADA_EN_SALUDSYSTEM12') GROUP BY 1`, countParams);
  const errorParams = [];
  const { rows: errors } = await query(
    `SELECT a.id, a.code, a.start_at AS "startAt", a.saludsystem_sync_error AS error, a.saludsystem_sync_attempts AS attempts
       FROM appointments a
      WHERE ${inScope(req, errorParams)} AND a.saludsystem_sync_status = 'ERROR' ORDER BY a.start_at LIMIT 50`, errorParams);
  const taskParams = [];
  const { rows: manual } = await query(
    `SELECT t.id, a.id AS "appointmentId", a.code, t.saludsystem_ref AS "saludsystemRef", t.reason, t.previous_start_at AS "previousStartAt"
       FROM saludsystem_manual_tasks t JOIN appointments a ON a.id = t.appointment_id
      WHERE ${inScope(req, taskParams)} AND t.resolved_at IS NULL ORDER BY t.previous_start_at LIMIT 100`, taskParams);
  const { scope } = req.accessContext;
  const { rows: [busy] } = await query(
    `SELECT count(*)::int AS n, max(e.synced_at) AS "lastSync" FROM external_busy_slots e
       JOIN professionals p ON p.id = e.professional_id
      WHERE p.institution_id = $1 AND ($2::boolean OR p.id = ANY($3::int[])
        OR EXISTS (SELECT 1 FROM professional_sites ps WHERE ps.professional_id = p.id AND ps.site_id = ANY($4::int[])))`,
    [inst(req), scope.full, scope.professionalIds, scope.siteIds]);
  const { rows: [conn] } = await query("SELECT value FROM settings WHERE key = 'saludsystem_connector'");
  const simParams = [];
  const { rows: simulated } = await query(
    `SELECT split_part(a.saludsystem_sim_result, ':', 1) AS resultado, count(*)::int AS n, max(a.saludsystem_sim_at) AS "lastAt",
            min(substring(a.saludsystem_sim_result FROM position(':' IN a.saludsystem_sim_result) + 2)) AS ejemplo
       FROM appointments a WHERE a.saludsystem_sim_at IS NOT NULL AND a.status = 'CONFIRMADA' AND ${inScope(req, simParams)}
      GROUP BY 1 ORDER BY n DESC`, simParams);
  const { rows: [turns] } = await query(
    `SELECT count(*)::int AS n, max(x.synced_at) AS "lastSync" FROM external_agenda_slots x
       JOIN professional_external_codes c ON c.code = x.code AND c.active
       JOIN professionals p ON p.id = c.professional_id
      WHERE p.institution_id = $1 AND ($2::boolean OR p.id = ANY($3::int[])
        OR EXISTS (SELECT 1 FROM professional_sites ps WHERE ps.professional_id = p.id AND ps.site_id = ANY($4::int[])))`,
    [inst(req), scope.full, scope.professionalIds, scope.siteIds]);
  res.json({ sync: await getSyncSettings(), assignment: await getAssignmentSettings({ query }), counts, errors, manual, busySlots: busy,
    agenda: { ...await getAgendaSettings({ query }), ...turns }, patientData: await getPatientDataSettings(),
    outbox: { ...await getOutboxSettings(), simulated: simulated },
    connector: { hasKey: Boolean(conn?.value?.hash), lastSeen: conn?.value?.lastSeen ?? null } });
}));

router.post('/appointments/:id/retry', requirePermission('appointments:update', 'appointments:manage'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const params = [id];
  const where = inScope(req, params);
  const { rows: found } = await query(`SELECT 1 FROM appointments a WHERE a.id = $1 AND ${where}`, params);
  if (!found[0]) throw notFound('Cita no encontrada');
  const { rowCount } = await query(
    `UPDATE appointments a SET saludsystem_sync_status = 'PENDIENTE', saludsystem_sync_attempts = 0, saludsystem_next_try_at = NULL,
            saludsystem_sync_error = NULL, saludsystem_locked_until = NULL
      WHERE a.id = $1 AND ${where} AND a.saludsystem_sync_status = 'ERROR' AND a.status = 'CONFIRMADA'`, params);
  if (!rowCount) throw conflict('La cita no está en error de envío');
  await audit(req, { action: 'REINTENTAR_ENVIO_SALUDSYSTEM12', module: 'appointments', entity: 'appointment', entityId: id });
  res.json({ ok: true });
}));

// ---- Cambios que Admisiones debe replicar a mano en SaludSystem12 ----
router.post('/manual/:id/resolve', requirePermission('appointments:update', 'appointments:manage'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const params = [id, req.user.id];
  const { rowCount } = await query(
    `UPDATE saludsystem_manual_tasks t SET resolved_at = now(), resolved_by = $2 FROM appointments a
      WHERE t.id = $1 AND a.id = t.appointment_id AND t.resolved_at IS NULL AND ${inScope(req, params)}`, params);
  if (!rowCount) throw notFound('Tarea no encontrada o ya resuelta');
  await audit(req, { action: 'AJUSTE_MANUAL_SALUDSYSTEM12', module: 'appointments', entity: 'saludsystem_task', entityId: id });
  res.json({ ok: true });
}));

// ---- Citas ya programadas en SaludSystem12 para el calendario. Con el ajuste saludsystem_patient_data, traen los datos del paciente ----
router.get('/busy', requirePermission('appointments:read'), asyncHandler(async (req, res) => {
  const when = z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
  const f = parse(z.object({ from: when, to: when, professionalId: queryId.optional(), siteId: queryId.optional() }), req.query);
  const { scope } = req.accessContext;
  const { rows } = await query(
    `SELECT e.id, e.start_at AS "startAt", e.end_at AS "endAt", e.source_ref AS "ref", p.full_name AS "professionalName", e.patient_sealed AS sealed
       FROM external_busy_slots e JOIN professionals p ON p.id = e.professional_id
      WHERE p.institution_id = $1 AND e.start_at < $3 AND e.end_at > $2
        AND ($4::boolean OR p.id = ANY($5::int[])
             OR EXISTS (SELECT 1 FROM professional_sites ps WHERE ps.professional_id = p.id AND ps.site_id = ANY($6::int[])))
        AND ($7::int IS NULL OR p.id = $7)
        AND ($8::int IS NULL OR EXISTS (SELECT 1 FROM professional_sites ps WHERE ps.professional_id = p.id AND ps.site_id = $8))
        AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.saludsystem_ref = e.source_ref)
      ORDER BY e.start_at LIMIT 5000`,
    [inst(req), f.from, f.to, scope.full, scope.professionalIds, scope.siteIds, f.professionalId ?? null, f.siteId ?? null]);
  const show = (await getPatientDataSettings()).enabled && rows.some((r) => r.sealed);
  const payers = new Map();
  if (show) {
    const { rows: list } = await query('SELECT saludsystem_admin AS code, name FROM payers WHERE institution_id = $1 AND saludsystem_admin IS NOT NULL', [inst(req)]);
    for (const x of list) payers.set(x.code, x.name);
  }
  let withPatient = 0;
  const out = rows.map(({ sealed, ...r }) => {
    if (!show || !sealed) return r;
    try {
      const d = JSON.parse(open(sealed));
      withPatient += 1;
      return { ...r, patient: { name: d.nombre, docType: d.tipoDoc, document: d.documento, phone: d.telefono,
        payer: payers.get(d.admin) ?? d.admin, visit: d.tipoCita } };
    } catch { return r; } // un dato ilegible (llave cambiada) no impide ver el resto
  });
  if (withPatient) await audit(req, { action: 'CONSULTAR_PACIENTES_SALUDSYSTEM', module: 'saludsystem', entity: 'external_busy_slots', detail: { citas: withPatient } });
  res.json(out);
}));

// ---- Llave del conector de la clínica: se muestra una sola vez; generar otra anula la anterior ----
router.post('/connector/key', requirePermission('settings:manage'), requireFullScope, asyncHandler(async (req, res) => {
  const key = crypto.randomBytes(32).toString('base64url');
  await query(`INSERT INTO settings (key, value, updated_by) VALUES ('saludsystem_connector', $1, $2)
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [JSON.stringify({ hash: hashToken(key) }), req.user.id]);
  await audit(req, { action: 'GENERAR_LLAVE_CONECTOR', module: 'settings', entity: 'settings' });
  res.set('Cache-Control', 'no-store').json({ key });
}));
router.delete('/connector/key', requirePermission('settings:manage'), requireFullScope, asyncHandler(async (req, res) => {
  await query("DELETE FROM settings WHERE key = 'saludsystem_connector'");
  await audit(req, { action: 'ANULAR_LLAVE_CONECTOR', module: 'settings', entity: 'settings' });
  res.json({ ok: true });
}));

// ---- Ajustes (puente y asignación) ----
router.put('/settings', requirePermission('settings:manage'), requireFullScope, asyncHandler(async (req, res) => {
  const b = parse(z.object({
    sync: z.object({
      enabled: z.boolean(), intervalSeconds: z.number().int().min(15).max(3600), maxAttempts: z.number().int().min(1).max(20),
      saludsystemUser: z.string().trim().min(2).max(50),
    }).partial().optional(),
    assignment: z.object({ mode: z.enum(['EQUITATIVO', 'PRIMER_LIBRE']), keepSameProfessionalOnControl: z.boolean() }).partial().optional(),
    agenda: z.object({ enabled: z.boolean(), maxAgeHours: z.number().int().min(1).max(720) }).partial().optional(),
    patientData: z.object({ enabled: z.boolean() }).optional(),
    outbox: z.object({ mode: z.enum(['OFF', 'SIMULAR']) }).optional(), // el envío REAL no se enciende desde aquí
  }), req.body);
  await withTransaction(async (db) => {
    if (b.sync) {
      const cur = await getSyncSettings(db);
      await db.query(`INSERT INTO settings (key, value, updated_by) VALUES ('saludsystem_sync', $1, $2)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [JSON.stringify({ ...cur, ...b.sync }), req.user.id]);
    }
    if (b.assignment) {
      const cur = await getAssignmentSettings(db);
      await db.query(`INSERT INTO settings (key, value, updated_by) VALUES ('assignment', $1, $2)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [JSON.stringify({ ...cur, ...b.assignment }), req.user.id]);
    }
    if (b.agenda) {
      const cur = await getAgendaSettings(db);
      await db.query(`INSERT INTO settings (key, value, updated_by) VALUES ('saludsystem_agenda', $1, $2)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [JSON.stringify({ ...cur, ...b.agenda }), req.user.id]);
    }
    if (b.patientData) {
      await db.query(`INSERT INTO settings (key, value, updated_by) VALUES ('saludsystem_patient_data', $1, $2)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [JSON.stringify(b.patientData), req.user.id]);
    }
    if (b.outbox) {
      await db.query(`INSERT INTO settings (key, value, updated_by) VALUES ('saludsystem_outbox', $1, $2)
                      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [JSON.stringify(b.outbox), req.user.id]);
    }
    await audit(req, { action: 'CAMBIAR_AJUSTES_SALUDSYSTEM12', module: 'settings', entity: 'settings', detail: b }, db);
  });
  res.json({ sync: await getSyncSettings(), assignment: await getAssignmentSettings({ query }), agenda: await getAgendaSettings({ query }), outbox: await getOutboxSettings() });
}));

export default router;
