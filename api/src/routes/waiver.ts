// The studio's own waiver: /api/waiver (admins). New members accept it on the join page; each enrollment records the
// version and a hash of the text it accepted, so saving new text gives it a new version and leaves signed ones as
// they were. A studio that never saves one keeps the default text (application/pricing.ts).
import { Router, type Request, type Response } from 'express';
import { repositories, unitOfWork } from '../application/persistence.js';
import { newWaiver, waiverOf } from '../application/pricing.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { respondToError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { waiverSchema } from '../http/schemas.js';

const router = Router();

router.get('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: await waiverOf(tenantContext(req), repositories()) });
  } catch (error) {
    respondToError(req, res, error, 'The waiver could not be loaded');
  }
});

router.put('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const { text } = readBody(req, waiverSchema);
    const ctx = tenantContext(req);
    const data = await unitOfWork().run(ctx, async (repos) => {
      const current = await waiverOf(ctx, repos);
      if (current.text === text) return current;
      await repos.settings.saveWaiver(ctx, newWaiver(current, text, new Date().toISOString()));
      return waiverOf(ctx, repos);
    });
    res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The waiver could not be saved');
  }
});

export default router;
