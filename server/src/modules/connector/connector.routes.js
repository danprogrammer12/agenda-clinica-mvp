import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { config } from '../../config.js';
import { asyncHandler, HttpError, parse } from '../../lib/errors.js';
import { addDays, localDate } from '../../lib/time.js';
import { getOutboxSettings, peekOutbox, pullBusySlots, recordSimulation } from '../saludsystem/sync.service.js';
import { replaceAgenda } from '../catalog/real-agenda.js';

/**
 * API del conector instalado en la clínica (/api/connector). Solo lectura de SaludSystem12: el conector pide los códigos de
 * agenda y entrega los turnos ocupados (con nombre, documento, teléfono y convenio del paciente, que se guardan cifrados) y los turnos definidos. Se autentica con una llave revocable; aquí solo se guarda su huella.
 */
export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

const router = Router();

router.use(asyncHandler(async (req, _res, next) => {
  const token = /^Bearer (\S{20,})$/.exec(req.get('authorization') || '')?.[1];
  const { rows: [row] } = await query("SELECT value FROM settings WHERE key = 'saludsystem_connector'");
  const hash = row?.value?.hash;
  if (!token || !hash || !crypto.timingSafeEqual(Buffer.from(hashToken(token)), Buffer.from(hash))) {
    throw new HttpError(401, 'Llave del conector no válida');
  }
  next();
}));
router.use(express.json({ limit: '12mb' })); // después de autenticar: nadie anónimo envía cuerpos grandes

const window_ = () => {
  const today = localDate();
  return { desde: today.replaceAll('-', ''), hasta: addDays(today, config.calendarWindowDays).replaceAll('-', '') };
};
const touch = () => query(
  "UPDATE settings SET value = value || jsonb_build_object('lastSeen', now()) WHERE key = 'saludsystem_connector'");

router.get('/config', asyncHandler(async (_req, res) => {
  const { rows } = await query('SELECT code FROM professional_external_codes WHERE active ORDER BY code');
  await touch();
  res.json({ codigos: rows.map((r) => r.code), ...window_() });
}));

const slot = z.object({
  numero: z.string().min(1).max(40), codigoMed: z.string().min(1).max(20),
  fecha: z.string().regex(/^\d{8}$/), hora: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  horaFin: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().catch(null),
  // Opcional: solo llega con el procedimiento 05_sp_salutis_citas_paciente.sql. Un dato mal formado no invalida el turno.
  paciente: z.object({
    nombre: z.string().max(150), tipoDoc: z.string().max(10), documento: z.string().max(30),
    telefono: z.string().max(60), admin: z.string().max(20), tipoCita: z.string().max(40),
  }).nullable().optional().catch(null),
});

router.post('/busy', asyncHandler(async (req, res) => {
  const { slots } = parse(z.object({ slots: z.array(slot).max(20000) }), req.body);
  const result = await pullBusySlots({ client: { turnosOcupados: async () => slots } });
  await touch();
  res.json(result);
}));

// Turnos definidos (medicoshora_variable). Las filas mal escritas se descartan una a una: no invalidan el envío.
router.post('/agenda', asyncHandler(async (req, res) => {
  const { turnos } = parse(z.object({ turnos: z.array(z.unknown()).max(20000) }), req.body);
  const result = await replaceAgenda(turnos);
  await touch();
  res.json(result);
}));

// Cola de salida (SIMULACIÓN): citas confirmadas que el conector valida con sp_salutis_crear_cita @simular=1.
// El servidor nunca pide escribir: `simular` va siempre en true y el conector además lo fuerza.
router.get('/outbox', asyncHandler(async (_req, res) => {
  const { mode } = await getOutboxSettings();
  const out = mode === 'SIMULAR' ? await peekOutbox(20) : { jobs: [], skipped: 0 };
  await touch();
  res.json({ mode, jobs: out.jobs });
}));

router.post('/outbox/result', asyncHandler(async (req, res) => {
  const { results } = parse(z.object({
    results: z.array(z.object({
      id: z.number().int().positive(), startAt: z.string().datetime(), professionalId: z.number().int().positive().nullable(),
      resultado: z.string().min(1).max(40), mensaje: z.string().max(200).optional().default(''),
    })).max(50),
  }), req.body);
  if ((await getOutboxSettings()).mode !== 'SIMULAR') return res.json({ saved: 0 });
  let saved = 0;
  for (const r of results) {
    saved += await recordSimulation(r.id, `${r.resultado}${r.mensaje ? `: ${r.mensaje}` : ''}`, { startAt: r.startAt, professionalId: r.professionalId });
  }
  await touch();
  res.json({ saved });
}));

export default router;
