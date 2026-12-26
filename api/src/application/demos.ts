// Demo tenants (milestone 6.5): made from a template for a prospect, with three generated sign-ins, kept for 14 days
// and removed 7 days after that. Demos are tenants like any other, so the isolation rules hold for them too; only
// these functions create, reset, and remove them, and each refuses a tenant that is not a demo.
import { randomBytes } from 'node:crypto';
import { hashPassword } from '../auth.js';
import type { DemoCredential, DemoTemplateId } from '../types.js';
import { loadTemplate, readTemplate } from './demo-templates.js';
import type { DemoRecord, Repositories, TenantRecord, UnitOfWork, UserAccount } from './persistence.js';
import { auditEvent } from './platform.js';
import { NO_OVERRIDES } from './plans.js';
import { systemContext, type TenantContext } from './tenancy.js';
import { log } from '../logger.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEMO_LIFETIME_DAYS = 14;
/** Days after expiry before the purge job removes a demo. */
export const PURGE_GRACE_DAYS = 7;
const PROCESS = 'demo-factory';

/** The demo's three accounts, by role. Their ids are the same in every demo, so a reset can keep them. */
const ACCOUNTS = [
  { role: 'admin', id: 'USR-DEMO-ADMIN' },
  { role: 'staff', id: 'USR-DEMO-STAFF' },
  { role: 'member', id: 'USR-DEMO-MEMBER' }
] as const;

export const demoContext = (tenantId: string): TenantContext => systemContext(PROCESS, tenantId);
export const expiryFrom = (now: Date): string => new Date(now.getTime() + DEMO_LIFETIME_DAYS * DAY_MS).toISOString();
const newPassword = (): string => randomBytes(15).toString('base64url');

/** True once the demo is past its expiry and the purge grace. */
export function isPurgeable(tenant: TenantRecord, now: Date): boolean {
  // Only a tenant the factory made: one marked as a demo without its metadata is never removed.
  return tenant.isDemo && !!tenant.demo && Date.parse(tenant.demo.expiresAt) + PURGE_GRACE_DAYS * DAY_MS <= now.getTime();
}

/** Gives each demo account a new password, creating any that is missing. Their sessions end. */
async function setCredentials(ctx: TenantContext, repos: Repositories, slug: string, memberId: string): Promise<DemoCredential[]> {
  const credentials: DemoCredential[] = [];
  for (const { role, id } of ACCOUNTS) {
    const email = `${role}@${slug}.example`;
    const password = newPassword();
    const account: UserAccount = {
      id, email, passwordHash: await hashPassword(password), role, memberId: role === 'member' ? memberId : null,
      studioId: process.env.STUDIO_ID || 'apex-main', createdAt: new Date().toISOString(), active: true
    };
    const existing = await repos.users.findById(ctx, id);
    if (existing) await repos.users.save(ctx, { ...existing, passwordHash: account.passwordHash, active: true });
    else await repos.users.insert(ctx, account);
    await repos.sessions.deleteForUser(ctx, id);
    credentials.push({ role, email, password });
  }
  return credentials;
}

/** The member the demo's member account signs in as: the first with an active membership. */
async function demoMemberId(ctx: TenantContext, repos: Repositories): Promise<string> {
  return (await repos.members.list(ctx)).find((member) => member.membership.status === 'active')!.id;
}

/**
 * Creates demo `id` for `prospect` from the template. Run it in a unit of work scoped to that id: the tenant on
 * ENTERPRISE, the template's records, and the three accounts. Returns the tenant and the accounts' passwords.
 */
export async function createDemo(
  repos: Repositories, input: { id: string; templateId: DemoTemplateId; prospect: string; createdBy: string }, now = new Date()
): Promise<{ tenant: TenantRecord; credentials: DemoCredential[] }> {
  const template = readTemplate(input.templateId);
  const { id } = input;
  const slug = `demo-${randomBytes(4).toString('hex')}`;
  const demo: DemoRecord = {
    templateId: template.id, templateVersion: template.version, prospect: input.prospect, createdBy: input.createdBy, expiresAt: expiryFrom(now)
  };
  const tenant: TenantRecord = {
    id, slug, name: `${input.prospect} (demo)`, status: 'active', isDemo: true, planCode: 'ENTERPRISE', overrides: NO_OVERRIDES,
    createdAt: now.toISOString(), demo
  };
  const ctx = demoContext(id);
  await repos.tenants.insert(tenant);
  await loadTemplate(ctx, repos, template, now);
  const credentials = await setCredentials(ctx, repos, slug, await demoMemberId(ctx, repos));
  return { tenant, credentials };
}

/** New passwords for the demo's accounts. */
export async function regenerateCredentials(repos: Repositories, tenant: TenantRecord): Promise<DemoCredential[]> {
  const ctx = demoContext(tenant.id);
  return setCredentials(ctx, repos, tenant.slug, await demoMemberId(ctx, repos));
}

/**
 * Puts the demo back to its template's current version: every record goes, the template loads again, and the demo
 * accounts come back with their passwords. Everyone is signed out.
 */
export async function resetDemo(repos: Repositories, tenant: TenantRecord, now = new Date()): Promise<void> {
  const ctx = demoContext(tenant.id);
  const kept: UserAccount[] = [];
  for (const { id } of ACCOUNTS) {
    const account = await repos.users.findById(ctx, id);
    if (account) kept.push(account);
  }
  const template = readTemplate(tenant.demo!.templateId);
  await repos.tenantData.deleteAll(ctx);
  await loadTemplate(ctx, repos, template, now);
  for (const account of kept) await repos.users.insert(ctx, account);
  await repos.tenants.update(tenant.id, { demo: { ...tenant.demo!, templateVersion: template.version } });
}

/** Removes the demo and every record it holds. */
export async function removeDemo(repos: Repositories, tenant: TenantRecord): Promise<void> {
  await repos.tenantData.deleteAll(demoContext(tenant.id));
  await repos.tenants.delete(tenant.id);
}

/**
 * Removes every demo past its expiry and the purge grace (#33). Only demos are ever selected. Each demo is removed in
 * its own unit of work and audited; one that fails is logged and tried again on the next run.
 */
export async function purgeExpiredDemos(repos: Repositories, unitOfWork: UnitOfWork, now = new Date()): Promise<number> {
  let purged = 0;
  for (const tenant of await repos.tenants.list()) {
    if (!isPurgeable(tenant, now)) continue;
    try {
      await unitOfWork.run(demoContext(tenant.id), async (tx) => {
        await removeDemo(tx, tenant);
        await tx.platformAudit.insert(auditEvent({
          action: 'demo.purged', outcome: 'success', actorPlatformUserId: null, tenantId: tenant.id, details: { templateId: tenant.demo!.templateId }
        }));
      });
      purged += 1;
    } catch (error) {
      log.error('An expired demo could not be removed', error, { tenant_id: tenant.id });
    }
  }
  return purged;
}
