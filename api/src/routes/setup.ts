// The first-run checklist (issue #26): which setup steps a new studio's admin has marked done, and whether they put
// the checklist away. The steps are reviews only the admin can judge, so the API keeps what they say.
import { Router, type Request, type Response } from 'express';
import { repositories } from '../application/persistence.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { respondToError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { setupProgressSchema } from '../http/schemas.js';
import type { SetupProgress } from '../types.js';

const router = Router();
const NOTHING_DONE: SetupProgress = { done: [], dismissed: false };

router.get('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const progress = await repositories().settings.getSetupProgress(tenantContext(req));
    res.json({ success: true, data: progress ?? NOTHING_DONE });
  } catch (error) {
    respondToError(req, res, error, 'The setup checklist could not be loaded');
  }
});

router.put('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const progress: SetupProgress = readBody(req, setupProgressSchema);
    await repositories().settings.saveSetupProgress(tenantContext(req), progress);
    res.json({ success: true, data: progress });
  } catch (error) {
    respondToError(req, res, error, 'The setup checklist could not be saved');
  }
});

export default router;
