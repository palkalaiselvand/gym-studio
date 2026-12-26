// Demo tenants in the platform console (milestone 6.5, #30–#33): list, create from a template, extend, reset,
// regenerate the sign-ins, and delete. Platform sales and platform admins use these, and only on demos: a request
// that names another tenant is refused and written to the audit log as denied.
import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { createDemo, demoContext, expiryFrom, regenerateCredentials, removeDemo, resetDemo } from '../application/demos.js';
import { templateSummaries } from '../application/demo-templates.js';
import { repositories, unitOfWork, type Repositories, type TenantRecord } from '../application/persistence.js';
import { TENANT_ID_PATTERN } from '../application/tenancy.js';
import { HttpError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { demoCreateSchema } from '../http/schemas.js';
import { platformAction } from '../platform-action.js';
import type { DemoAccess, DemoTemplateSummary, PlatformTenant } from '../types.js';
import { describeTenant } from './platformTenants.js';

const router = Router();
const ROLES = ['platform-admin', 'platform-sales'] as const;

/** The demo the address names. Another tenant is refused with 403, so it is audited as denied. */
async function findDemo(req: Request, repos: Repositories): Promise<TenantRecord> {
  const id = String(req.params.id);
  const tenant = TENANT_ID_PATTERN.test(id) ? await repos.tenants.findById(id) : null;
  if (!tenant) throw new HttpError(404, 'Demo not found');
  if (!tenant.isDemo) throw new HttpError(403, 'Only demo tenants can be changed here');
  return tenant;
}

/** How many live demos one platform sales account may keep: DEMO_LIMIT_PER_SALES_USER, or no limit when it is unset. */
function salesLimit(): number | null {
  const value = process.env.DEMO_LIMIT_PER_SALES_USER?.trim();
  return value ? Number(value) : null;
}

router.get('/templates', platformAction({
  action: 'demo.listed', roles: ROLES, failure: 'Demo templates could not be loaded'
}, async (): Promise<DemoTemplateSummary[]> => templateSummaries()));

// GET /api/platform/demos - Every demo, the newest first.
router.get('/', platformAction({
  action: 'demo.listed', roles: ROLES, failure: 'Demos could not be loaded'
}, async (): Promise<PlatformTenant[]> => {
  const repos = repositories();
  const demos = (await repos.tenants.list()).filter((tenant) => tenant.isDemo).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const described: PlatformTenant[] = [];
  for (const demo of demos) described.push(await describeTenant(demo, repos));
  return described;
}));

// POST /api/platform/demos - A demo for a prospect, loaded from a template, with its sign-ins shown this once.
router.post('/', platformAction({
  action: 'demo.created', roles: ROLES, status: 201, failure: 'The demo could not be created'
}, async ({ req, actor, succeeded }): Promise<DemoAccess> => {
  const { templateId, prospect } = readBody(req, demoCreateSchema);
  const limit = salesLimit();
  if (limit !== null && actor.role === 'platform-sales') {
    const own = (await repositories().tenants.list()).filter((tenant) => tenant.demo?.createdBy === actor.id).length;
    if (own >= limit) throw new HttpError(409, `You have ${own} demos, the most one account may keep. Delete one first.`);
  }
  const id = randomUUID();
  return unitOfWork().run(demoContext(id), async (repos) => {
    const { tenant, credentials } = await createDemo(repos, { id, templateId, prospect, createdBy: actor.id });
    await succeeded(repos, { tenantId: tenant.id, details: { templateId, templateVersion: tenant.demo!.templateVersion } });
    return { tenant: await describeTenant(tenant, repos), credentials, url: `/t/${tenant.slug}` };
  });
}));

/** Runs `change` on the demo the address names, in its unit of work, and answers with the demo as it is then. */
function demoChange(
  action: 'demo.extended' | 'demo.reset' | 'demo.credentials-regenerated', failure: string,
  change: (repos: Repositories, demo: TenantRecord) => Promise<Partial<DemoAccess> | void>
) {
  return platformAction({ action, roles: ROLES, target: 'tenant', failure }, async ({ req, succeeded }) => {
    const found = await findDemo(req, repositories());
    return unitOfWork().run(demoContext(found.id), async (repos) => {
      const extra = await change(repos, found);
      await succeeded(repos);
      return { ...extra, tenant: await describeTenant((await repos.tenants.findById(found.id))!, repos) };
    });
  });
}

// POST /api/platform/demos/:id/extend - Keeps the demo for 14 days from now.
router.post('/:id/extend', demoChange('demo.extended', 'The demo could not be extended', async (repos, demo) => {
  await repos.tenants.update(demo.id, { demo: { ...demo.demo!, expiresAt: expiryFrom(new Date()) } });
}));

// POST /api/platform/demos/:id/reset - Back to its template; its accounts keep their passwords, and everyone is signed out.
router.post('/:id/reset', demoChange('demo.reset', 'The demo could not be reset', async (repos, demo) => {
  await resetDemo(repos, demo);
}));

// POST /api/platform/demos/:id/credentials - New passwords for the demo's accounts, shown this once.
router.post('/:id/credentials', demoChange('demo.credentials-regenerated', 'New sign-ins could not be made', async (repos, demo) => ({
  credentials: await regenerateCredentials(repos, demo), url: `/t/${demo.slug}`
})));

// DELETE /api/platform/demos/:id - Removes the demo and all its records at once.
router.delete('/:id', platformAction({
  action: 'demo.deleted', roles: ROLES, target: 'tenant', failure: 'The demo could not be deleted'
}, async ({ req, succeeded }) => {
  const found = await findDemo(req, repositories());
  await unitOfWork().run(demoContext(found.id), async (repos) => {
    await removeDemo(repos, found);
    await succeeded(repos);
  });
  return null;
}));

export default router;
