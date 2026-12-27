// Tenants in the platform console: metadata and usage counts, never members or business records (Pillar 8 Epic 8.2
// item 2). Platform sales sees demo tenants only.
import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { issuedInvite, newInvite } from '../application/invites.js';
import { repositories, unitOfWork, type Repositories, type StudioProfile, type TenantRecord } from '../application/persistence.js';
import { claimSeat, getEntitlements, NO_OVERRIDES } from '../application/plans.js';
import { systemContext, TENANT_ID_PATTERN } from '../application/tenancy.js';
import { COUNTRIES, DEFAULT_BRANDING } from '../branding.js';
import { HttpError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { newTenantSchema, planOverridesSchema, tenantPlanSchema } from '../http/schemas.js';
import { platformAction, type PlatformCall } from '../platform-action.js';
import type { CreatedTenant, PlatformAuditAction, PlatformTenant, TenantMetrics, TenantStatus } from '../types.js';
import { tenantExport } from '../application/export.js';
import { deletableAfter, TRANSITIONS } from '../application/lifecycle.js';
import { windowStart } from '../application/operations.js';
import { emailInvite } from '../application/notifications/service.js';

const router = Router();
const HOUR = 60 * 60_000;
const PROCESS = 'platform-console';

export async function describeTenant(tenant: TenantRecord, repos: Repositories): Promise<PlatformTenant> {
  const { id, slug, name, status, isDemo, createdAt, planCode, overrides, statusChangedAt = null } = tenant;
  const { limits } = await getEntitlements(id, repos);
  const usage = await repos.usage.get(systemContext(PROCESS, id));
  const demo = tenant.demo
    ? { ...tenant.demo, createdByEmail: (await repos.platformUsers.findById(tenant.demo.createdBy))?.email ?? null }
    : null;
  return { id, slug, name, status, isDemo, createdAt, planCode, overrides, limits, usage, statusChangedAt, deletableAfter: deletableAfter(tenant), demo };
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
  // A demo stays a demo (#34): a customer gets a tenant of their own.
  if (found.isDemo) throw new HttpError(409, 'A demo keeps its plan and limits; onboard a new studio for the customer instead');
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

// GET /api/platform/tenants/:id/metrics - A customer's requests and server errors per hour for the last 24 hours,
// with its seat, location, and member usage against its limits (#38). Platform admins only; counts, no records.
router.get('/:id/metrics', platformAction({
  action: 'tenant.metrics-viewed', roles: ['platform-admin'], target: 'tenant', failure: 'The tenant\'s metrics could not be loaded'
}, async ({ req }): Promise<TenantMetrics> => {
  const repos = repositories();
  const tenant = await findTenant(req, repos);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  const now = new Date();
  const since = new Date(Date.parse(windowStart(now, HOUR)) - 23 * HOUR).toISOString();
  const stored = await repos.metrics.listForTenant(tenant.id, since);
  // Every hour, including those without requests, so the counts line up with the hours.
  const hours = Array.from({ length: 24 }, (_, index) => {
    const hour = new Date(Date.parse(since) + index * HOUR).toISOString();
    const found = stored.find((metric) => metric.hour === hour);
    return { hour, requests: found?.requests ?? 0, errors: found?.errors ?? 0 };
  });
  const { usage, limits } = await describeTenant(tenant, repos);
  return {
    tenantId: tenant.id, hours, usage, limits,
    totals: { requests: hours.reduce((sum, hour) => sum + hour.requests, 0), errors: hours.reduce((sum, hour) => sum + hour.errors, 0) }
  };
}));

/** A new studio's record: its name, and nothing yet in the lists the admin fills in. */
function emptyStudio(name: string): StudioProfile {
  return { name, tagline: '', description: '', website: '', amenities: [], trainers: [], classes: [], recoverySuites: [], ptPackages: [], announcements: [], rules: [] };
}

// POST /api/platform/tenants - Onboards a studio (issue #25): the tenant on its plan, its first location, branding for
// its country, an empty studio record, and a single-use invitation for its first admin, whose link the answer holds
// once. The address must be free; the plan's seat for the invitation is claimed like any other.
router.post('/', platformAction({
  action: 'tenant.created', roles: ['platform-admin'], status: 201, failure: 'The studio could not be created'
}, async ({ req, actor, succeeded }): Promise<CreatedTenant> => {
  const { name, slug, planCode, overrides = NO_OVERRIDES, location, ownerEmail } = readBody(req, newTenantSchema);
  const id = randomUUID();
  const ctx = systemContext(PROCESS, id);
  const country = COUNTRIES.find(({ code }) => code === location.countryCode)!;
  const { token, invite } = newInvite(ownerEmail, 'admin', actor.id);
  const created = await unitOfWork().run(ctx, async (repos) => {
    if (await repos.tenants.findBySlug(slug)) throw new HttpError(409, 'Another studio already uses that address');
    const now = new Date().toISOString();
    const tenant: TenantRecord = { id, slug, name, status: 'active', isDemo: false, planCode, overrides, createdAt: now };
    await repos.tenants.insert(tenant);
    await repos.locations.insert(ctx, {
      id: `LOC-${randomUUID()}`, name: location.name, timezone: location.timezone, address: location.address,
      cityStateZip: '', phone: '', email: '', hours: { weekdays: '', saturday: '', sunday: '' }, createdAt: now
    });
    await repos.settings.saveBranding(ctx, { ...DEFAULT_BRANDING, name, countryCode: country.code, currency: country.currency, locale: country.locale });
    await repos.settings.saveStudioProfile(ctx, emptyStudio(name));
    await claimSeat(ctx, repos);
    await repos.invites.insert(ctx, invite);
    await succeeded(repos, { tenantId: id, details: { planCode } });
    return { tenant: await describeTenant(tenant, repos), invite: issuedInvite(invite, slug, token) };
  });
  return { ...created, invite: { ...created.invite, emailed: await emailInvite(ctx, created.invite, name) } };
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

// ---------------------------------------------------------------------------------------------------
// The tenant's lifecycle (#27, #28). Each change is allowed from the statuses TRANSITIONS lists, and refused with
// 409 from any other.

const DONE: Record<keyof typeof TRANSITIONS, string> = { suspend: 'suspended', reactivate: 'reactivated', offboard: 'offboarded', delete: 'deleted' };

function lifecycleRoute(change: keyof typeof TRANSITIONS, action: PlatformAuditAction) {
  return platformAction({
    action, roles: ['platform-admin'], target: 'tenant', failure: `The tenant could not be ${DONE[change]}`
  }, async ({ req, succeeded }): Promise<PlatformTenant> => {
    const found = await findTenant(req, repositories());
    if (!found) throw new HttpError(404, 'Tenant not found');
    const ctx = systemContext(PROCESS, found.id);
    return unitOfWork().run(ctx, async (repos) => {
      const previous = (await repos.tenants.findById(found.id))!;
      const { from, to } = TRANSITIONS[change];
      if (!(from as readonly TenantStatus[]).includes(previous.status)) {
        throw new HttpError(409, `The tenant is ${previous.status}, so it cannot be ${DONE[change]}`);
      }
      const ends = deletableAfter(previous);
      if (change === 'delete' && Date.now() < Date.parse(ends!)) {
        throw new HttpError(409, `The tenant is kept until ${ends}, when its retention window ends`);
      }
      const changes = { status: to, statusChangedAt: new Date().toISOString() };
      await repos.tenants.update(found.id, changes);
      // Offboarding signs everyone out; sign-in is refused from now on (auth.ts).
      if (to === 'offboarding') await repos.sessions.deleteAll(ctx);
      // The hard delete (#40): every record the tenant owns, and its metrics, go in the same unit of work. What stays
      // is the tenant's minimal metadata (id, address, name, plan, status) and the platform audit log. Logos are stored
      // in the tenant's settings, so they go too; nothing of a tenant is kept in files.
      if (to === 'deleted') {
        await repos.tenantData.deleteAll(ctx);
        await repos.metrics.deleteForTenant(found.id);
      }
      await succeeded(repos, { details: { status: to, previousStatus: previous.status, ...(to === 'deleted' ? { dataRemoved: true } : {}) } });
      return describeTenant({ ...previous, ...changes }, repos);
    });
  });
}

// POST /api/platform/tenants/:id/suspend - Staff can read but not change; members, check-in, access, and facility
// safety work go on.
router.post('/:id/suspend', lifecycleRoute('suspend', 'tenant.suspended'));
// POST .../reactivate - Lifts a suspension, or stops an offboarding within the retention window.
router.post('/:id/reactivate', lifecycleRoute('reactivate', 'tenant.reactivated'));
// POST .../offboard - Ends every session, refuses sign-in, and makes the studio's public pages unavailable.
router.post('/:id/offboard', lifecycleRoute('offboard', 'tenant.offboarded'));
// POST .../delete - Deletes an offboarding tenant once its retention window has passed: all its data goes (#40).
router.post('/:id/delete', lifecycleRoute('delete', 'tenant.deleted'));

// GET /api/platform/tenants/:id/export - The tenant's final export, while it is offboarding (#28). This is the one
// place the console reads member data, so each download is audited.
router.get('/:id/export', platformAction({
  action: 'tenant.exported', roles: ['platform-admin'], target: 'tenant', failure: 'The export could not be generated'
}, async ({ req, succeeded }) => {
  const repos = repositories();
  const tenant = await findTenant(req, repos);
  if (!tenant) throw new HttpError(404, 'Tenant not found');
  if (tenant.status !== 'offboarding') throw new HttpError(409, 'A final export is available while the tenant is offboarding');
  const exported = await tenantExport(systemContext(PROCESS, tenant.id), repos);
  await succeeded(repos);
  return exported;
}));

export default router;
