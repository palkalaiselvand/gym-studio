import { isDeepStrictEqual } from 'node:util';
import { Router, Request, Response } from 'express';
import { repositories, unitOfWork } from '../application/persistence.js';
import { getStudio, getStudioWithClasses, saveStudio } from '../application/studio.js';
import type { StudioDetails } from '../types.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { checkPlanFeature } from '../plan-feature.js';
import { respondToError } from '../http/errors.js';
import { messageWithPath, readBody } from '../http/request.js';
import { studioSchema } from '../http/schemas.js';

const router = Router();
const NETWORK_FIELDS = ['partnerGyms', 'merchantPerks', 'loyaltySummary'] as const;

// GET /api/studio - Get studio information, facilities, hours and trainers
export async function getStudioDetails(req: Request, res: Response) {
  try {
    const studio = await getStudioWithClasses(tenantContext(req), repositories());

    if (!studio) {
      return res.status(404).json({ success: false, error: 'Studio information not found' });
    }

    res.json({ success: true, data: studio });
  } catch (error) {
    respondToError(req, res, error, 'Studio information could not be loaded');
  }
}

router.get('/', getStudioDetails);

// PUT /api/studio - Update studio information
router.put('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const updates: Partial<StudioDetails> = readBody(req, studioSchema, messageWithPath);
    const ctx = tenantContext(req);
    const refreshed = await unitOfWork().run(ctx, async (repos) => {
      const current = await getStudio(ctx, repos);
      const changesNetworkData = NETWORK_FIELDS.some((field) =>
        updates[field] !== undefined && !isDeepStrictEqual(updates[field], current?.[field])
      );
      if (changesNetworkData) await checkPlanFeature(ctx.tenantId, 'network-roaming', repos);
      // This never adds to a tenant's locations: the first one is created only while there is none, and every plan
      // allows one.
      await saveStudio(ctx, { ...current, ...updates }, repos);
      return getStudioWithClasses(ctx, repos);
    });

    res.json({ success: true, data: refreshed });
  } catch (error) {
    respondToError(req, res, error, 'Studio information could not be saved');
  }
});

export default router;
