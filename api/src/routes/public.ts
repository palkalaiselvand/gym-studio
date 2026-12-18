// The public endpoints of one tenant: /api/public/t/{slug}/... (milestone 6.3, Pillar 8 Epic 8.6). The slug
// in the URL names the tenant; a tenant id in the body or query string is never used. The handlers are the
// unprefixed routes' own; those routes stay as the default tenant's aliases until milestone 6.5. Only public
// endpoints are here: everything that needs a session takes its tenant from the session.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { repositories } from '../application/persistence.js';
import { optionalAuth } from '../auth.js';
import { login } from './auth.js';
import { getPublicBranding } from './branding.js';
import { listClasses } from './classes.js';
import { enroll, getWaiver, listPlans } from './enrollments.js';
import { getFacilitySummary, listAssets, listTickets } from './facility.js';
import { getStudioDetails } from './studio.js';

const router = Router({ mergeParams: true });

/** Resolves the URL's slug to its tenant, which the routes below act for. */
router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tenant = await repositories().tenants.findBySlug(String(req.params.slug));
    if (!tenant) {
      res.status(404).json({ success: false, error: 'Studio not found' });
      return;
    }
    req.tenantId = tenant.id;
    next();
  } catch (error) {
    console.error('Failed to resolve the studio from its address', error);
    res.status(500).json({ success: false, error: 'Studio could not be loaded' });
  }
});

/**
 * A signed-in caller (staff enrolling someone at the front desk) must be signed in to the URL's tenant: the
 * session would otherwise decide the tenant, not the address.
 */
function sessionOfThisTenant(req: Request, res: Response, next: NextFunction): void {
  const addressTenant = req.tenantId;
  optionalAuth(req, res, () => {
    if (req.authUser && req.tenantId !== addressTenant) {
      res.status(403).json({ success: false, error: 'You are signed in to another studio' });
      return;
    }
    next();
  });
}

router.post('/auth/login', login);
router.get('/branding', getPublicBranding);
router.get('/studio', getStudioDetails);
router.get('/classes', listClasses);
router.get('/facility/assets', listAssets);
router.get('/facility/tickets', listTickets);
router.get('/facility/summary', getFacilitySummary);
router.get('/enrollments/plans', listPlans);
router.get('/enrollments/waiver', getWaiver);
router.post('/enrollments', sessionOfThisTenant, enroll);

export default router;
