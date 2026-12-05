import { z } from 'zod';

// Validación compartida por el portal del paciente y por el panel administrativo.
export const documentType = z.enum(['CC', 'TI', 'CE', 'PA', 'RC', 'PT']);
export const documentNumber = z.string().trim().regex(/^[A-Za-z0-9]{3,20}$/, 'Número de documento inválido');
export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha con formato AAAA-MM-DD')
  // Date.parse acepta días imposibles (31 de febrero) corriéndolos al mes siguiente: se exige que la fecha se conserve.
  .refine((v) => { const d = new Date(`${v}T12:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v); }, 'Fecha inválida');
export const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora con formato HH:MM');
export const id = z.number().int().positive();
export const queryId = z.coerce.number().int().positive();

// Solo letras (con tildes), espacios, apóstrofos y guiones: evita marcado y caracteres de control.
const personName = (label) => z.string().trim()
  .min(2, `Escriba ${label}`).max(60)
  .regex(/^[\p{L}][\p{L}\p{M}' .-]*$/u, `${label}: use solo letras`);

export const phone = z.string().trim().regex(/^\+?\d{7,15}$/, 'Teléfono inválido (solo números)');
export const email = z.string().trim().toLowerCase().email('Correo inválido').max(120);

export const patientIdentityFields = {
  firstNames: personName('los nombres'),
  lastNames: personName('los apellidos'),
  phone,
  email: email.optional().or(z.literal('')),
};

export const appointmentRequestFields = {
  documentType,
  documentNumber,
  ...patientIdentityFields,
  specialtyId: id,
  siteId: id.nullable().optional(),
  professionalId: id.nullable().optional(),
  date: dateStr,
  time: timeStr,
  reason: z.string().trim().max(200).optional(),
  // Autorización obligatoria para gestionar la solicitud (Ley 1581 de 2012).
  dataConsent: z.literal(true, { error: 'Debe aceptar el tratamiento de datos personales' }),
  // Autorización independiente y opcional para ser contactado por los canales registrados.
  contactConsent: z.boolean().default(false),
};
