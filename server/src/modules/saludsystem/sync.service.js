import { withTransaction, query } from '../../db/pool.js';
import { log } from '../../lib/logger.js';
import { addDays, localDate, localTime, minutesToTime, timeToMinutes, toInstant } from '../../lib/time.js';
import { config } from '../../config.js';
import { seal } from '../../lib/secret-box.js';

/**
 * Puente Salutis ↔ SaludSystem12.
 *
 *  - Salida: cada cita CONFIRMADA por admisiones (con EPS asignada y sin «revisión manual») se registra en citas01 mediante
 *    dbo.sp_salutis_crear_cita. Éxito → REGISTRADA_EN_SALUDSYSTEM12 con el nº de SaludSystem12 en `saludsystem_ref`.
 *    Rechazo definitivo del procedimiento → `ERROR` con el motivo (admisiones lo resuelve; no se reintenta a ciegas).
 *    Fallo de conexión o consecutivo en conflicto → reintento con espera (1, 2, 4… min) hasta `maxAttempts`.
 *  - Entrada: cada vuelta copia los turnos ocupados de citas01 (external_busy_slots) para no ofrecer horarios ya tomados.
 *
 * Apagado por defecto: ajuste `saludsystem_sync.enabled` (tabla settings). Con `enabled=false` no se hace nada.
 */
const PERMANENT = new Set([
  'MEDICO_NO_EXISTE', 'CUPS_NO_EXISTE', 'EPS_NO_EXISTE', 'PACIENTE_NO_EXISTE', 'PACIENTE_DUPLICADO', 'TURNO_OCUPADO',
  'HORARIO_NO_DEFINIDO', 'CITA_DUPLICADA', 'ENTRADA_INVALIDA', 'FECHA_PASADA',
]);
const LOCK_MINUTES = 3;

export async function getSyncSettings(db = { query }) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'saludsystem_sync'");
  const v = rows[0]?.value ?? {};
  return {
    enabled: v.enabled === true,
    intervalSeconds: Math.min(Math.max(Number(v.intervalSeconds) || 90, 15), 3600),
    maxAttempts: Math.min(Math.max(Number(v.maxAttempts) || 6, 1), 20),
    saludsystemUser: typeof v.saludsystemUser === 'string' && v.saludsystemUser.trim() ? v.saludsystemUser.trim().slice(0, 50) : 'SALUTIS',
  };
}

/** Ajuste `saludsystem_patient_data`: con enabled=false no se guardan ni se muestran datos de pacientes. */
export async function getPatientDataSettings(db = { query }) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'saludsystem_patient_data'");
  return { enabled: rows[0]?.value?.enabled !== false };
}


/** Ajuste `saludsystem_outbox`: OFF (nada) o SIMULAR (el conector valida con @simular=1 y no se escribe en citas01). */
export async function getOutboxSettings(db = { query }) {
  const { rows } = await db.query("SELECT value FROM settings WHERE key = 'saludsystem_outbox'");
  const mode = rows[0]?.value?.mode;
  return { mode: mode === 'SIMULAR' ? 'SIMULAR' : 'OFF' };
}

/** Datos del procedimiento para una cita, o el motivo por el que no se puede enviar todavía. Puro. */
export function jobFor(a, saludsystemUser = 'SALUTIS') {
  if (!a.med_code) return { error: 'SIN_CONFIGURAR: el profesional no tiene código de SaludSystem12 (agenda principal)' };
  const cups = a.has_previous ? (a.cups_control || a.cups_first) : a.cups_first;
  if (!cups) return { error: 'SIN_CONFIGURAR: el servicio no tiene CUPS de SaludSystem12' };
  const start = new Date(a.start_at);
  return {
    job: {
      id: a.id, startAt: start.toISOString(), professionalId: a.professional_id, simular: true,
      idSalutis: a.changes ? `${a.code}-R${a.changes}` : a.code, codigoMed: a.med_code, codProc: cups,
      fecha: localDate(start).replaceAll('-', ''), hora: localTime(start), tipoDoc: a.document_type, documento: a.document_number,
      admin: a.admin_code, primeraVez: !a.has_previous, usuario: saludsystemUser, nroAut: a.authorization_no ?? null,
    },
  };
}

/**
 * Cola de salida en SIMULACIÓN: citas confirmadas aún no simuladas. No cambia el estado de la cita ni toma bloqueos;
 * el resultado de la simulación se guarda aparte (saludsystem_sim_*) y se muestra a Admisiones.
 */
export async function peekOutbox(limit = 20) {
  const { rows } = await query(
    `SELECT a.id FROM appointments a
       JOIN payers py ON py.id = a.payer_id AND py.active AND NOT py.manual_review
      WHERE a.status = 'CONFIRMADA' AND a.saludsystem_sync_status IN ('NO_APLICA','PENDIENTE') AND a.saludsystem_sim_at IS NULL
        AND a.start_at > now() AND (NOT py.requires_authorization OR a.authorization_no IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM saludsystem_manual_tasks t WHERE t.appointment_id = a.id AND t.resolved_at IS NULL)
      ORDER BY a.start_at LIMIT $1`, [limit]);
  if (!rows.length) return { jobs: [], skipped: 0 };
  const { saludsystemUser } = await getSyncSettings();
  const jobs = []; let skipped = 0;
  for (const a of await loadFull({ query }, rows.map((r) => r.id))) {
    const j = jobFor(a, saludsystemUser);
    if (j.job) jobs.push(j.job);
    else { skipped++; await recordSimulation(a.id, j.error); }
  }
  return { jobs, skipped };
}

/** Guarda lo que respondió la simulación. Solo si la cita sigue confirmada, en el mismo horario y con el mismo profesional. */
export async function recordSimulation(id, text, { startAt = null, professionalId = null } = {}) {
  const { rowCount } = await query(
    `UPDATE appointments SET saludsystem_sim_result = $2, saludsystem_sim_at = now()
      WHERE id = $1 AND status = 'CONFIRMADA' AND ($3::timestamptz IS NULL OR start_at = $3)
        AND ($4::int IS NULL OR professional_id IS NOT DISTINCT FROM $4)`,
    [id, String(text).slice(0, 300), startAt, professionalId]);
  return rowCount;
}

const backoffMinutes = (attempts) => Math.min(2 ** Math.max(attempts - 1, 0), 60);
const trim = (s) => String(s ?? '').trim();


/** Citas con todo lo necesario para enviarlas (paciente, CUPS, EPS, médico, si es primera vez). */
async function loadFull(db, ids) {
  const { rows } = await db.query(
    `SELECT a.id, a.code, a.start_at, a.professional_id, a.saludsystem_sync_attempts AS attempts, a.authorization_no,
            (SELECT count(*)::int FROM saludsystem_manual_tasks t WHERE t.appointment_id = a.id) AS changes,
            pa.document_type, pa.document_number, sp.saludsystem_cups_first AS cups_first, sp.saludsystem_cups_control AS cups_control,
            py.saludsystem_admin AS admin_code,
            (SELECT code FROM professional_external_codes c WHERE c.professional_id = a.professional_id AND c.active AND c.is_primary) AS med_code,
            EXISTS (SELECT 1 FROM appointments b WHERE b.patient_id = a.patient_id AND b.specialty_id = a.specialty_id AND b.id <> a.id
                       AND b.start_at < a.start_at AND b.status IN ('ATENDIDA','REGISTRADA_EN_SALUDSYSTEM12','CONFIRMADA','NO_ASISTIO')) AS has_previous
       FROM appointments a
       JOIN patients pa ON pa.id = a.patient_id
       JOIN specialties sp ON sp.id = a.specialty_id
       JOIN payers py ON py.id = a.payer_id
      WHERE a.id = ANY($1::int[])`,
    [ids],
  );
  return rows;
}

/** Toma (con bloqueo) las citas listas para enviar. */
async function claimBatch(limit) {
  return withTransaction(async (db) => {
    const { rows } = await db.query(
      `SELECT a.id FROM appointments a
         JOIN payers py ON py.id = a.payer_id AND py.active AND NOT py.manual_review
        WHERE a.status = 'CONFIRMADA'
          AND (a.saludsystem_sync_status IN ('NO_APLICA','PENDIENTE')
               OR (a.saludsystem_sync_status = 'PROCESANDO' AND a.saludsystem_locked_until < now()))
          AND (a.saludsystem_next_try_at IS NULL OR a.saludsystem_next_try_at <= now())
          AND (NOT py.requires_authorization OR a.authorization_no IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM saludsystem_manual_tasks t WHERE t.appointment_id = a.id AND t.resolved_at IS NULL)
        ORDER BY a.start_at LIMIT $1 FOR UPDATE OF a SKIP LOCKED`,
      [limit],
    );
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    await db.query(
      `UPDATE appointments SET saludsystem_sync_status = 'PROCESANDO', saludsystem_locked_until = now() + ($2 || ' minutes')::interval,
              saludsystem_sync_attempts = saludsystem_sync_attempts + 1 WHERE id = ANY($1::int[])`,
      [ids, String(LOCK_MINUTES)],
    );
    return loadFull(db, ids);
  });
}

async function markError(id, message, { retry, attempts, maxAttempts }) {
  const giveUp = !retry || attempts >= maxAttempts;
  await query(
    `UPDATE appointments SET saludsystem_sync_status = $2::varchar, saludsystem_sync_error = $3, saludsystem_locked_until = NULL,
            saludsystem_next_try_at = CASE WHEN $2::varchar = 'PENDIENTE' THEN now() + ($4 || ' minutes')::interval ELSE NULL END
      WHERE id = $1`,
    [id, giveUp ? 'ERROR' : 'PENDIENTE', String(message).slice(0, 300), String(backoffMinutes(attempts))],
  );
}

async function markDone(appt, numero) {
  await withTransaction(async (db) => {
    const { rowCount } = await db.query(
      `UPDATE appointments SET status = 'REGISTRADA_EN_SALUDSYSTEM12', saludsystem_ref = $2, saludsystem_reg_at = now(),
              saludsystem_sync_status = 'ENVIADO', saludsystem_sync_error = NULL, saludsystem_locked_until = NULL,
              saludsystem_next_try_at = NULL, updated_at = now()
        WHERE id = $1 AND status = 'CONFIRMADA' AND start_at = $3 AND professional_id IS NOT DISTINCT FROM $4`,
      [appt.id, numero, appt.start_at, appt.professional_id],
    );
    if (!rowCount) {
      // La cita cambió mientras se enviaba: lo creado en citas01 queda como tarea para anularlo a mano.
      await db.query(
        `INSERT INTO saludsystem_manual_tasks (appointment_id, saludsystem_ref, reason, previous_start_at)
         SELECT id, $2, CASE WHEN status = 'CANCELADA' THEN 'CANCELADA' ELSE 'REPROGRAMADA' END, $3 FROM appointments WHERE id = $1`,
        [appt.id, numero, appt.start_at],
      );
      await db.query(
        `UPDATE appointments SET saludsystem_sync_status = 'NO_APLICA', saludsystem_sync_attempts = 0, saludsystem_locked_until = NULL,
                saludsystem_next_try_at = NULL WHERE id = $1`, [appt.id]);
      return;
    }
    await db.query(
      `INSERT INTO appointment_status_history (appointment_id, action, from_status, to_status, changed_by, note)
       VALUES ($1, 'REGISTRAR_SALUDSYSTEM12', 'CONFIRMADA', 'REGISTRADA_EN_SALUDSYSTEM12', NULL, $2)`,
      [appt.id, `Registrada automáticamente en SaludSystem12 (cita ${numero})`],
    );
  });
}

/** Envía un lote de citas confirmadas. Devuelve contadores. */
export async function pushConfirmed({ client, settings, limit = 10 }) {
  const out = { sent: 0, rejected: 0, retried: 0 };
  const batch = await claimBatch(limit);
  for (const a of batch) {
    const ctx = { attempts: a.attempts, maxAttempts: settings.maxAttempts };
    try {
      if (!a.med_code) { await markError(a.id, 'El profesional no tiene código de SaludSystem12 (agenda principal)', { ...ctx, retry: false }); out.rejected++; continue; }
      const cups = a.has_previous ? (a.cups_control || a.cups_first) : a.cups_first;
      if (!cups) { await markError(a.id, 'El servicio no tiene CUPS de SaludSystem12 configurado', { ...ctx, retry: false }); out.rejected++; continue; }
      const start = new Date(a.start_at);
      const r = await client.createCita({
        // El procedimiento no repite un id: tras un cambio hay que enviar uno nuevo.
        idSalutis: a.changes ? `${a.code}-R${a.changes}` : a.code, codigoMed: a.med_code, codProc: cups, fecha: localDate(start).replaceAll('-', ''), hora: localTime(start),
        tipoDoc: a.document_type, documento: a.document_number, admin: a.admin_code, primeraVez: !a.has_previous,
        usuario: settings.saludsystemUser, nroAut: a.authorization_no, simular: false,
      });
      if (r.resultado === 'CREADA' || r.resultado === 'YA_EXISTIA') { await markDone(a, r.numero); out.sent++; }
      else if (PERMANENT.has(r.resultado)) { await markError(a.id, `${r.resultado}: ${trim(r.mensaje)}`, { ...ctx, retry: false }); out.rejected++; }
      else { await markError(a.id, `${r.resultado}: ${trim(r.mensaje)}`, { ...ctx, retry: true }); out.retried++; }
    } catch (err) {
      log.error('saludsystem_envio_fallido', { appointment: a.code, error: err });
      await markError(a.id, `Sin conexión con SaludSystem12: ${err.message}`, { ...ctx, retry: true });
      out.retried++;
    }
  }
  return out;
}

/** Copia los turnos ocupados de citas01 a external_busy_slots (ventana: hoy … hoy + calendarWindowDays). */
export async function pullBusySlots({ client, days = config.calendarWindowDays, serviceMinutes = 15 }) {
  const { rows: codes } = await query('SELECT professional_id, code FROM professional_external_codes WHERE active');
  if (!codes.length) return { fetched: 0, removed: 0 };
  const byCode = new Map(codes.map((c) => [c.code, c.professional_id]));
  const today = localDate();
  const last = addDays(today, days);
  const patientData = (await getPatientDataSettings()).enabled;
  const rows = await client.turnosOcupados({ codigos: [...byCode.keys()], desde: today.replaceAll('-', ''), hasta: last.replaceAll('-', '') });

  const slots = [];
  for (const r of rows) {
    const professionalId = byCode.get(r.codigoMed);
    if (!professionalId) continue;
    const date = `${r.fecha.slice(0, 4)}-${r.fecha.slice(4, 6)}-${r.fecha.slice(6, 8)}`;
    const startMin = timeToMinutes(r.hora);
    let endMin = r.horaFin ? timeToMinutes(r.horaFin) : startMin + serviceMinutes;
    if (endMin <= startMin) endMin = startMin + serviceMinutes;
    slots.push({
      professionalId, startAt: toInstant(date, minutesToTime(startMin)), endAt: toInstant(date, minutesToTime(endMin)), ref: r.numero,
      // Datos del paciente: solo si el ajuste lo permite, y siempre cifrados.
      sealed: patientData && r.paciente?.nombre ? seal(JSON.stringify(r.paciente)) : null,
    });
  }
  return withTransaction(async (db) => {
    // Una sola sentencia: con miles de turnos, ir uno por uno supera el tiempo de la petición.
    // citas01.numero no es único: gana el último, como antes.
    const unique = [...new Map(slots.map((s) => [s.ref, s])).values()];
    await db.query(
      `INSERT INTO external_busy_slots (professional_id, start_at, end_at, source_ref, patient_sealed, synced_at)
       SELECT p, s, e, r, k, now() FROM unnest($1::int[], $2::timestamptz[], $3::timestamptz[], $4::text[], $5::text[]) AS t(p, s, e, r, k)
       ON CONFLICT (source_ref) DO UPDATE SET professional_id = EXCLUDED.professional_id, start_at = EXCLUDED.start_at,
         end_at = EXCLUDED.end_at, patient_sealed = EXCLUDED.patient_sealed, synced_at = now()`,
      [unique.map((s) => s.professionalId), unique.map((s) => s.startAt), unique.map((s) => s.endAt), unique.map((s) => s.ref), unique.map((s) => s.sealed)],
    );
    // Lo que ya no aparece en citas01 (cancelada o movida) deja de ocupar el turno.
    const { rowCount } = await db.query(
      'DELETE FROM external_busy_slots WHERE start_at >= $1 AND start_at < $2 AND NOT (source_ref = ANY($3::text[]))',
      [toInstant(today, '00:00'), toInstant(addDays(last, 1), '00:00'), slots.map((s) => s.ref)],
    );
    return { fetched: slots.length, removed: rowCount };
  });
}

/** Una vuelta completa. Solo actúa si el ajuste lo habilita. */
export async function runSyncOnce({ client }) {
  const settings = await getSyncSettings();
  if (!settings.enabled) return { enabled: false };
  // Primero se leen los turnos ocupados: así el envío siguiente ya no cruza con lo que admisiones tomó directamente.
  let pulled = null;
  try { pulled = await pullBusySlots({ client }); } catch (err) { log.error('saludsystem_lectura_fallida', { error: err }); }
  const pushed = await pushConfirmed({ client, settings });
  return { enabled: true, pulled, pushed };
}

export function startSaludSystemSync({ client, pollSeconds = null, readOnly = false } = {}) {
  let stopped = false;
  let timer;
  let running = Promise.resolve();
  const tick = async () => {
    if (stopped) return;
    let wait = 90;
    try {
      const settings = await getSyncSettings();
      wait = pollSeconds ?? settings.intervalSeconds;
      // Solo lectura: copia los turnos ocupados sin enviar nada, aunque el envío esté activado.
      const r = readOnly ? { enabled: false, pulled: await pullBusySlots({ client }) } : await runSyncOnce({ client });
      if (readOnly) log.info('saludsystem_lectura', r.pulled);
      if (r.enabled && (r.pushed?.sent || r.pushed?.rejected || r.pushed?.retried)) log.info('saludsystem_vuelta', r);
    } catch (err) {
      log.error('saludsystem_vuelta_fallida', { error: err });
    }
    if (!stopped) timer = setTimeout(() => { running = tick(); }, wait * 1000);
  };
  running = tick();
  return async () => { stopped = true; clearTimeout(timer); await running; };
}
