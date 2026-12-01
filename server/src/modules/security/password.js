import { z } from 'zod';

/** Regla única de contraseñas del personal. */
export const password = z.string().min(10, 'La contraseña debe tener al menos 10 caracteres').max(72)
  .refine((v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v), 'La contraseña debe incluir mayúsculas, minúsculas y números');
