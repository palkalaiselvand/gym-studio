// Tenants in the platform console: metadata and usage counts, never members or business records (Pillar 8 Epic 8.2
// item 2). Platform sales sees demo tenants only.
import { Router, type Request } from 'express';
import { repositories, unitOfWork, type Repositories, type TenantRecord } from '../application/persistence.js';
import { getEntitlements } from '../application/plans.js';
import { systemContext, TENANT_ID_PATTERN } from '../application/tenancy.js';
import { HttpError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { planOverridesSchema, tenantPlanSchema } from '../http/schemas.js';
import { platformAction, type PlatformCall } from '../platform-action.js';
import type { PlatformTenant } from '../types.js';

const router = Router();
const PROCESS = 'platform-console';

async function describeTenant({ id, slug, name, status, isDemo, createdAt, planCode, overrides }: TenantRecord, repos: Repositories): Promise<PlatformTenant> {
  const { limits } = await getEntitlements(id, repos);
  const usage = await repos.usage.get(systemContext(PROCESS, id));
  return { id, slug, name, status, isDemo, createdAt, planCode, overrides, limits, usage };
}

async function findTenant(req: Request, repos: Repositories): Promise<TenantRecord | null> {
  const id = String(req.params.id);
  return TENANT_ID_PATTERN.test(id) ? repos.tenants.findById(id) : null;
}

/** Changes the tenant the address names, in its own unit of work, so that seats and other places are not claimed meanwhile. */
async function changeTenant(
  { req, succeeded }: PlatformCall,
  changes: Partial<Pick<TenantRecord, 'planCode' | 'overrides'>>,
  details: (previous: TenantRecord) => Record<string, string | number | null>
): Promise<PlatformTenant> {
  const found = await findTenant(req, repositories());
  if (!found) throw new HttpError(404, 'Tenant not found');
  return unitOfWork().run(systemContext(PROCESS, found.id), async (repos) => {
    const previous = (await repos.tenants.findById(found.id))!;
    await repos.tenants.update(found.id, changes);
    await succeeded(repos, { details: details(previous) });
    return describeTenant({ ...previous, ...changes }, repos);
  });
}

// GET /api/platform/tenants - Every tenant by name; for platform sales, the demo tenants
router.get('/', platformAction({
  action: 'tenant.listed', roles: ['platform-admin', 'platform-sales'], failure: 'Tenants could not be loaded'
}, async ({ actor }): Promise<PlatformTenant[]> => {
  const repos = repositories();
  const tenants = (await repos.tenants.list()).filter((tenant) => tenant.isDemo || actor.role === 'platform-admin');
  const described: PlatformTenant[] = [];
  // One at a time, so a long list does not take every database connection.
  for (const tenant of tenants) described.push(await describeTenant(tenant, repos));
  return described.sort((a, b) => a.name.localeCompare(b.name));
}));

router.get('/:id', platformAction({
  action: 'tenant.viewed', roles: ['platform-admin', 'platform-sales'], target: 'tenant', failure: 'The tenant could not be loaded'
}, async ({ req, actor }): Promise<PlatformTenant> => {
  const tenant = await findTenant(req, repositories());
  // The same answer whether the tenant exists or not.
  if (!tenant?.isDemo && actor.role === 'platform-sales') throw new HttpError(403, 'You can open demo tenants only');
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  return describeTenant(tenant, repositories());
}));

// A lower limit never removes anything: what the tenant has stays, and only adding more is refused.
router.put('/:id/plan', platformAction({
  action: 'tenant.plan-changed', roles: ['platform-admin'], target: 'tenant', failure: 'The plan could not be changed'
}, async (call) => {
  const { planCode } = readBody(call.req, tenantPlanSchema);
  return changeTenant(call, { planCode }, (previous) => ({ planCode, previousPlanCode: previous.planCode }));
}));

router.put('/:id/limits', platformAction({
  action: 'tenant.limits-changed', roles: ['platform-admin'], target: 'tenant', failure: 'The limits could not be changed'
}, async (call) => {
  const overrides = readBody(call.req, planOverridesSchema);
  return changeTenant(call, { overrides }, ({ overrides: previous }) => ({
    ...overrides,
    previousMaxSeats: previous.maxSeats, previousMaxLocations: previous.maxLocations, previousMaxActiveMembers: previous.maxActiveMembers
  }));
}));

export default router;
