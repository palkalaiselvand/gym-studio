// Route checks against the features of the tenant's plan (Pillar 8 Epic 8.4 item 4).
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { repositories, type PlatformRepositories } from './application/persistence.js';
import { getEntitlements } from './application/plans.js';
import { HttpError, respondToError } from './http/errors.js';
import type { PlanFeature } from './types.js';

/** Throws a 403 unless the tenant's plan includes the feature. */
export async function checkPlanFeature(tenantId: string, feature: PlanFeature, repos: PlatformRepositories): Promise<void> {
  const { features, planCode } = await getEntitlements(tenantId, repos);
  if (!features.includes(feature)) throw new HttpError(403, `This feature is not included in your studio's ${planCode} plan.`);
}

/** Runs after requireAuth. */
export function requirePlanFeature(feature: PlanFeature): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await checkPlanFeature(req.tenantId!, feature, repositories());
      next();
    } catch (error) {
      respondToError(req, res, error, 'The plan of your studio could not be checked');
    }
  };
}
