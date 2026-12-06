import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { config } from '../../config.js';
import { asyncHandler, HttpError, parse } from '../../lib/errors.js';
import { addDays, localDate } from '../../lib/time.js';
import { pullBusySlots } from '../saludsystem/sync.service.js';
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

export default router;
