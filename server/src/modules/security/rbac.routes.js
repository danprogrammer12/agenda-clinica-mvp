import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, parse } from '../../lib/errors.js';
import { requirePermission } from '../../middleware/auth.js';
import * as svc from './rbac.service.js';

// Usuarios, perfiles, permisos y asignaciones (se monta dentro de /api/staff/admin, ya autenticado).
// Cada ruta exige su permiso; la institución sale de la sesión y todas las reglas de protección viven en rbac.service.js.
const router = Router();

const password = z.string().min(10, 'La contraseña debe tener al menos 10 caracteres').max(72)
  .refine((v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v), 'La contraseña debe incluir mayúsculas, minúsculas y números');
const roleCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{3,40}$/, 'Perfil inválido');
const intId = z.number().int().positive();
const idParam = z.object({ id: z.coerce.number().int().positive() });

const scopeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('INSTITUCION') }),
  z.object({ type: z.literal('SEDE'), siteId: intId }),
  z.object({ type: z.literal('AGENDA'), professionalId: intId }),
]);
const profileName = z.string().trim().min(3, 'El nombre debe tener al menos 3 caracteres').max(80);
const profileDescription = z.string().trim().max(300).nullable().optional();
const permissionList = z.array(z.string().trim().regex(/^[a-z_]+:[a-z_]+$/)).max(60);

// ---- Permisos (catálogo): solo lectura. No se crean ni se editan desde la API.
router.get('/permissions', requirePermission('roles:read'), asyncHandler(async (_req, res) => res.json(await svc.listPermissions())));

// ---- Perfiles
router.get('/roles', requirePermission('roles:read', 'users:read'), asyncHandler(async (req, res) => res.json(await svc.listProfiles(req))));
router.post('/roles', requirePermission('roles:manage'), asyncHandler(async (req, res) => {
  const body = parse(z.object({ name: profileName, description: profileDescription, permissions: permissionList }), req.body);
  res.status(201).json(await svc.createProfile(req, body));
}));
router.patch('/roles/:id', requirePermission('roles:manage'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const body = parse(z.object({ name: profileName.optional(), description: profileDescription, permissions: permissionList.optional(), active: z.boolean().optional() }), req.body);
  res.json(await svc.updateProfile(req, id, body));
}));
router.delete('/roles/:id', requirePermission('roles:manage'), asyncHandler(async (req, res) => {
  res.json(await svc.deleteProfile(req, parse(idParam, req.params).id));
}));

// ---- Asignaciones (opciones de sedes y agendas)
router.get('/assignments/options', requirePermission('users:read', 'roles:read'), asyncHandler(async (req, res) => res.json(await svc.assignmentOptions(req))));

// ---- Usuarios
router.get('/users', requirePermission('users:read'), asyncHandler(async (req, res) => res.json(await svc.listUsers(req))));
router.post('/users', requirePermission('users:manage'), asyncHandler(async (req, res) => {
  const body = parse(z.object({
    username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, 'Usuario: 3-40 caracteres a-z, 0-9, . _ -'),
    fullName: z.string().trim().min(3).max(120),
    // `role` (un solo perfil) se conserva por compatibilidad; `profiles` permite varios (el primero es el principal).
    role: roleCode.optional(),
    profiles: z.array(roleCode).min(1).max(8).optional(),
    professionalId: intId.nullable().optional(),
    scopes: z.array(scopeSchema).max(60).optional(),
    password,
  }).refine((b) => b.role || b.profiles, { message: 'Indique al menos un perfil' }), req.body);
  res.status(201).json(await svc.createUser(req, { ...body, profiles: body.profiles ?? [body.role] }));
}));
router.patch('/users/:id', requirePermission('users:manage'), asyncHandler(async (req, res) => {
  const { id } = parse(idParam, req.params);
  const body = parse(z.object({
    active: z.boolean().optional(),
    fullName: z.string().trim().min(3).max(120).optional(),
    role: roleCode.optional(),
    profiles: z.array(roleCode).min(1).max(8).optional(),
    professionalId: intId.nullable().optional(),
    scopes: z.array(scopeSchema).max(60).optional(),
    password: password.optional(),
    // Quitar el doble factor (p. ej., teléfono perdido): la persona deberá configurarlo de nuevo.
    resetMfa: z.literal(true).optional(),
    // Desbloquear una cuenta bloqueada por intentos fallidos.
    unlock: z.literal(true).optional(),
  }), req.body);
  const { role, ...rest } = body;
  res.json(await svc.updateUser(req, id, { ...rest, profiles: rest.profiles ?? (role ? [role] : undefined) }));
}));

export default router;
