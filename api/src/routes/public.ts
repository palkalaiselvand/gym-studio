// The public endpoints of one tenant: /api/public/t/{slug}/... (milestone 6.3, Pillar 8 Epic 8.6). The slug
// in the URL names the tenant; a tenant id in the body or query string is never used.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { repositories } from '../application/persistence.js';
import { login } from './auth.js';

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

router.post('/auth/login', login);

export default router;
