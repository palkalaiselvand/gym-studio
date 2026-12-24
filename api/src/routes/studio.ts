import { isDeepStrictEqual } from 'node:util';
import { Router, Request, Response } from 'express';
import { repositories, unitOfWork } from '../application/persistence.js';
import { getStudio, getStudioWithClasses, saveStudio } from '../application/studio.js';
import { getLicense, reserveStudioCapacity } from '../license.js';
import type { StudioDetails } from '../types.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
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
    const current = await getStudio(ctx, repositories());
    const changesNetworkData = NETWORK_FIELDS.some((field) =>
      updates[field] !== undefined && !isDeepStrictEqual(updates[field], current?.[field])
    );

    if (changesNetworkData) {
      let license;
      try {
        license = await getLicense();
      } catch (error) {
        console.error('Unable to verify deployment license before changing network data', error);
        return res.status(503).json({
          success: false,
          error: 'The deployment license could not be verified; retry after the license configuration is checked.'
        });
      }
      if (!license.features.includes('network-roaming')) {
        return res.status(403).json({
          success: false,
          error: `This feature is not included in the deployment's ${license.sku} license.`
        });
      }
    }

    if (!current) {
      let releaseStudioCapacity: (() => void) | null;
      try {
        releaseStudioCapacity = await reserveStudioCapacity(ctx);
      } catch (error) {
        console.error('Unable to verify studio capacity before creating a studio', error);
        return res.status(503).json({
          success: false,
          error: 'The deployment license could not be verified; retry after the license configuration is checked.'
        });
      }
      if (!releaseStudioCapacity) {
        return res.status(403).json({
          success: false,
          error: 'The deployment has reached its licensed studio limit.'
        });
      }
      try {
        await unitOfWork().run(ctx, (repos) => saveStudio(ctx, updates, repos));
        return res.json({ success: true, data: await getStudioWithClasses(ctx, repositories()) });
      } finally {
        releaseStudioCapacity();
      }
    }

    const updatedDocument: StudioDetails = {
      ...current,
      ...updates
    };

    await unitOfWork().run(ctx, (repos) => saveStudio(ctx, updatedDocument, repos));
    const refreshed = await getStudioWithClasses(ctx, repositories());

    res.json({ success: true, data: refreshed });
  } catch (error) {
    respondToError(req, res, error, 'Studio information could not be saved');
  }
});

export default router;
