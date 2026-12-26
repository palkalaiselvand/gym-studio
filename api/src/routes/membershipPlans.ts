// The studio's membership tiers and GST registration: /api/membership-plans. Every signed-in role reads them (staff
// pick a tier for a member, members change plans); only admins change them. Prices are whole rupees a month, GST
// included; a new studio starts with DEFAULT_PLANS (application/pricing.ts).
import { Router, type Request, type Response } from 'express';
import { repositories, unitOfWork } from '../application/persistence.js';
import { orderedPricing, pricingOf } from '../application/pricing.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { respondToError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { membershipPricingSchema } from '../http/schemas.js';

const router = Router();

router.get('/', requireAuth, async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: await pricingOf(tenantContext(req), repositories()) });
  } catch (error) {
    respondToError(req, res, error, 'The membership plans could not be loaded');
  }
});

// PUT /api/membership-plans - Replaces the five tiers and the GSTIN. Members keep the price they pay until their plan
// changes; a scheduled change keeps the price it was scheduled at.
router.put('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const update = orderedPricing(readBody(req, membershipPricingSchema));
    const ctx = tenantContext(req);
    const data = await unitOfWork().run(ctx, async (repos) => {
      await repos.settings.saveMembershipPricing(ctx, update);
      return pricingOf(ctx, repos);
    });
    res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The membership plans could not be saved');
  }
});

export default router;
