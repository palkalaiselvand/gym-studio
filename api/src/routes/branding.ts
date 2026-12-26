import { Router, Request, Response } from 'express';
import { repositories } from '../application/persistence.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { requirePlanFeature } from '../plan-feature.js';
import { getBranding, validateBranding } from '../branding.js';
import { respondToError } from '../http/errors.js';
import type { PublicBranding } from '../types.js';

const router = Router();

// Public: the login and enrollment screens need branding before sign-in
export async function getPublicBranding(req: Request, res: Response) {
  try {
    const ctx = tenantContext(req);
    const [branding, tenant] = await Promise.all([getBranding(ctx), repositories().tenants.findById(ctx.tenantId)]);
    // The tenant exists: the default one, or the one the public URL named.
    const data: PublicBranding = { ...branding, isDemo: tenant!.isDemo };
    res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'Branding could not be loaded');
  }
}


router.put('/', requireAuth, requireRoles('admin'), requirePlanFeature('brand-customization'), async (req: Request, res: Response) => {
  try {
    const { value, error } = validateBranding(req.body);
    if (!value) return res.status(400).json({ success: false, error });
    await repositories().settings.saveBranding(tenantContext(req), value);
    res.json({ success: true, data: value });
  } catch (error) {
    respondToError(req, res, error, 'Branding could not be saved');
  }
});

export default router;
