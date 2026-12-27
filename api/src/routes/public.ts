// The public endpoints of one tenant: /api/public/t/{slug}/... (milestone 6.3, Pillar 8 Epic 8.6). The slug
// in the URL names the tenant; a tenant id in the body or query string is never used. The handlers are the
// unprefixed routes' own; those routes stay as the default tenant's aliases until milestone 6.5. Only public
// endpoints are here: everything that needs a session takes its tenant from the session.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { unavailableBecause } from '../application/lifecycle.js';
import { repositories } from '../application/persistence.js';
import { optionalAuth } from '../auth.js';
import { login } from './auth.js';
import { acceptInvite, previewInvite } from './invites.js';
import { getPublicBranding } from './branding.js';
import { listClasses } from './classes.js';
import { enroll, getWaiver, listPlans } from './enrollments.js';
import { listAssets } from './facility.js';
import { checkReferralCode } from './enrollments.js';
import { getStudioDetails } from './studio.js';
import { razorpayWebhook } from './payments.js';
import { respondToError } from '../http/errors.js';
import { setLogField } from '../logger.js';
import { publicLimit } from '../http/rate-limit.js';

const router = Router({ mergeParams: true });
const SLUG = /^[a-z0-9-]{1,100}$/;

/** Resolves the URL's slug to its tenant, which the routes below act for. */
router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (await publicLimit(req, res)) return;
    const slug = String(req.params.slug);
    // An address no tenant can have needs no lookup.
    const tenant = SLUG.test(slug) ? await repositories().tenants.findBySlug(slug) : null;
    if (!tenant) {
      res.status(404).json({ success: false, error: 'Studio not found' });
      return;
    }
    const refusal = unavailableBecause(tenant);
    if (refusal) {
      res.status(410).json({ success: false, error: refusal });
      return;
    }
    req.tenantId = tenant.id;
    setLogField('tenant_id', tenant.id);
    next();
  } catch (error) {
    respondToError(req, res, error, 'Studio could not be loaded');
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
router.get('/invites/:token', previewInvite);
router.post('/invites/:token/accept', acceptInvite);
router.get('/branding', getPublicBranding);
router.get('/studio', getStudioDetails);
router.get('/classes', listClasses);
router.get('/facility/assets', listAssets);
router.get('/enrollments/plans', listPlans);
router.get('/enrollments/waiver', getWaiver);
router.post('/enrollments', sessionOfThisTenant, enroll);
router.get('/referrals/:code', checkReferralCode);
router.post('/payments/razorpay/webhook', razorpayWebhook);

export default router;
