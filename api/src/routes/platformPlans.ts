import { Router } from 'express';
import { repositories, unitOfWork } from '../application/persistence.js';
import { INITIAL_PLANS } from '../application/plans.js';
import { HttpError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { planSchema } from '../http/schemas.js';
import { platformAction } from '../platform-action.js';
import type { Plan } from '../types.js';

const router = Router();
const roles = ['platform-admin'] as const;
const CODES = INITIAL_PLANS.map((plan) => plan.code);

// GET /api/platform/plans - The plan definitions, smallest first
router.get('/', platformAction({
  action: 'plan.listed', roles, failure: 'Plans could not be loaded'
}, async (): Promise<Plan[]> =>
  (await repositories().plans.list()).sort((a, b) => CODES.indexOf(a.code) - CODES.indexOf(b.code))));

// PUT /api/platform/plans/:code - Replaces a definition. Tenants over a lowered limit keep what they have.
router.put('/:code', platformAction({
  action: 'plan.updated', roles, failure: 'The plan could not be saved'
}, async ({ req, succeeded }): Promise<Plan> => {
  const code = CODES.find((known) => known === req.params.code);
  if (!code) throw new HttpError(404, 'Plan not found');
  const plan: Plan = { code, ...readBody(req, planSchema) };
  await unitOfWork().runPlatform(async (repos) => {
    await repos.plans.save(plan);
    await succeeded(repos, {
      details: {
        planCode: code, maxLocations: plan.maxLocations, includedSeats: plan.includedSeats,
        maxActiveMembers: plan.maxActiveMembers, features: plan.features.join(', ')
      }
    });
  });
  return plan;
}));

export default router;
