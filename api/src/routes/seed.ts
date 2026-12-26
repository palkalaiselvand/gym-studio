import { Router, Request, Response } from 'express';
import { getSeedMemberCount, resetDemoData } from '../application/data-setup.js';
import { repositories } from '../application/persistence.js';
import { getEntitlements } from '../application/plans.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { respondToError } from '../http/errors.js';

const router = Router();

// POST /api/seed/reset - Reset database back to default seed data
router.post('/reset', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const { limits } = await getEntitlements(req.tenantId!, repositories());
    if (getSeedMemberCount() > limits.maxActiveMembers) {
      return res.status(403).json({
        success: false,
        error: 'The demo data has more members than the plan of your studio allows; the reset was not performed.'
      });
    }
    await resetDemoData(tenantContext(req));
    res.json({
      success: true,
      message: 'Database has been reset to original seed documents'
    });
  } catch (error) {
    respondToError(req, res, error, 'Demo data could not be reset');
  }
});

export default router;
