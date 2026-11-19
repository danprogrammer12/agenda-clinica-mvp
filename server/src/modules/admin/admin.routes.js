import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db/pool.js';
import { asyncHandler, parse } from '../../lib/errors.js';
import { requireAuth, requirePermission } from '../../middleware/auth.js';
import rbacRoutes from '../security/rbac.routes.js';

// Administración: usuarios, perfiles, permisos y asignaciones (módulo RBAC) y consulta de auditoría.
const router = Router();
router.use(requireAuth);
router.use(rbacRoutes);

/**
 * Calibración de TRUST_PROXY en el hosting real (ver docs/DESPLIEGUE.md): muestra qué IP ve el servidor para
 * ESTA petición y cuántas direcciones trae X-Forwarded-For. Con el valor correcto, `ip` es la IP pública de
 * quien consulta (compárela con la que muestra cualquier servicio «cuál es mi IP»). No guarda nada.
 */
router.get('/diagnostics/request', requirePermission('users:manage'), (req, res) => {
  const chain = (req.get('x-forwarded-for') || '').split(',').map((s) => s.trim()).filter(Boolean);
  res.json({
    ip: req.ip,
    ips: req.ips,
    forwardedForHops: chain.length,
    trustProxy: process.env.TRUST_PROXY ?? null,
    protocol: req.protocol,
    secure: req.secure,
  });
});

// Auditoría operativa (audit:read) y de seguridad (audit:security_read: accesos, usuarios, perfiles y permisos).
const SECURITY_MODULES = ['auth', 'admin', 'security'];

router.get('/audit-logs', requirePermission('audit:read', 'audit:security_read'), asyncHandler(async (req, res) => {
  const f = parse(z.object({
    q: z.string().trim().max(60).optional(),
    module: z.string().max(30).optional(),
    result: z.enum(['EXITO', 'FALLO', 'DENEGADO']).optional(),
    page: z.coerce.number().int().min(1).default(1),
  }), req.query);
  const pageSize = 50;
  const canSecurity = req.user.permissions.includes('audit:security_read');
  const canOperational = req.user.permissions.includes('audit:read');
  // Quien solo tiene la auditoría operativa no ve los eventos de seguridad, y quien solo tiene la de seguridad no ve los operativos.
  const modules = canSecurity && canOperational ? null : canSecurity ? SECURITY_MODULES : null;
  const excluded = canOperational && !canSecurity ? SECURITY_MODULES : null;
  const { rows } = await query(
    `SELECT a.id, a.username, a.action, a.module, a.entity, a.entity_id AS "entityId", a.result, a.ip, a.detail, a.created_at AS "createdAt",
            count(*) OVER()::int AS total
       FROM audit_logs a
      WHERE ($1::text IS NULL OR a.username ILIKE $1 OR a.action ILIKE $1 OR a.entity_id ILIKE $1)
        AND ($2::text IS NULL OR a.module = $2) AND ($3::text IS NULL OR a.result = $3)
        AND ($6::text[] IS NULL OR a.module = ANY($6::text[]))
        AND ($7::text[] IS NULL OR NOT (a.module = ANY($7::text[])))
        -- Solo eventos de personas de su institución; los anónimos (portal del paciente) los ve quien tiene alcance completo.
        AND ((a.user_id IS NULL AND $8::boolean) OR a.user_id IN (SELECT id FROM users WHERE institution_id = $9))
      ORDER BY a.created_at DESC, a.id DESC LIMIT $4 OFFSET $5`,
    [f.q ? `%${f.q}%` : null, f.module || null, f.result || null, pageSize, (f.page - 1) * pageSize, modules, excluded,
      req.accessContext.scope.full, req.user.institution_id],
  );
  res.json({ items: rows, total: rows[0]?.total ?? 0, page: f.page, pageSize });
}));

export default router;
