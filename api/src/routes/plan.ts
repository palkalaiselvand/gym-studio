import { Router, type Request, type Response } from 'express';
import { repositories } from '../application/persistence.js';
import { getEntitlements } from '../application/plans.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { respondToError } from '../http/errors.js';
import type { TenantPlanSummary } from '../types.js';

const router = Router();

// GET /api/plan - The studio's plan, its limits, and how much of them is used
router.get('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const data: TenantPlanSummary = { ...await getEntitlements(ctx.tenantId, repos), usage: await repos.usage.get(ctx) };
    res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The plan of your studio could not be loaded');
  }
});

export default router;
