// Background jobs run once per tenant (milestone 6.3): the membership lifecycle reconciliation reaches
// every tenant's members with that tenant's context, and one tenant's failure does not stop the others.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Repositories } from '../../src/application/persistence.js';
import { DEFAULT_TENANT_ID, systemContext, type TenantContext } from '../../src/application/tenancy.js';
import type { Member } from '../../src/types.js';
import { addDays, studioDate } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { tenantRecord } from '../helpers/tenants.js';
import { log } from '../../src/logger.js';

const SEED = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/seeds/demo/members.json');
const seedMember = (JSON.parse(fs.readFileSync(SEED, 'utf-8')) as Member[])[0];
const TENANT_B = '00000000-0000-4000-8000-0000000000b2';

let server: InProcessServer;
let repos: Repositories;
let tenantB: TenantContext;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  await repos.tenants.insert(tenantRecord(TENANT_B, 'tenant-b', { name: 'Tenant B' }));
  tenantB = systemContext('test', TENANT_B);
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

/** A member whose upgrade to Platinum took effect yesterday, which the lifecycle job applies. */
function memberDueForUpgrade(id: string): Member {
  return {
    ...seedMember,
    id,
    membership: {
      ...seedMember.membership,
      tier: 'Silver',
      pendingPlanChange: { tier: 'Platinum', effectiveDate: addDays(studioDate(), -1), requestedAt: addDays(studioDate(), -30) }
    }
  };
}

async function tier(ctx: TenantContext, id: string): Promise<string | undefined> {
  return (await repos.members.findById(ctx, id))?.membership.tier;
}

describe('the membership lifecycle job', () => {
  it("reconciles every tenant's members", async () => {
    await repos.members.insert(server.ctx, memberDueForUpgrade('MEM-JOB-A'));
    await repos.members.insert(tenantB, memberDueForUpgrade('MEM-JOB-B'));
    server.runLifecycleTick();
    await vi.waitFor(async () => {
      expect(await tier(server.ctx, 'MEM-JOB-A')).toBe('Platinum');
      expect(await tier(tenantB, 'MEM-JOB-B')).toBe('Platinum');
    });
    // Each tenant's record stays in its own tenant.
    expect(await repos.members.findById(tenantB, 'MEM-JOB-A')).toBeNull();
  });

  it('keeps reconciling the other tenants when one tenant fails, and logs that tenant', async () => {
    await repos.members.insert(tenantB, memberDueForUpgrade('MEM-JOB-B2'));
    failWhen(repos.members, 'list', (ctx: TenantContext) => ctx.tenantId === DEFAULT_TENANT_ID);
    server.runLifecycleTick();
    // Tenants are visited in no particular order.
    await vi.waitFor(async () => {
      expect(await tier(tenantB, 'MEM-JOB-B2')).toBe('Platinum');
      expect(log.error).toHaveBeenCalledWith('Failed to process scheduled membership lifecycle changes for a tenant', expect.any(Error));
    });
  });
});

describe('the minute timer', () => {
  it('skips a minute while the last run is still going, so no job runs twice at once', async () => {
    const { scheduledJobsIdle, scheduledJobsTick } = await import('../../src/scheduled-jobs.js');
    await scheduledJobsIdle();
    const list = vi.spyOn(repos.tenants, 'list');
    const first = scheduledJobsTick();
    const second = scheduledJobsTick();
    expect(second).toBe(first);
    await first;
    expect(log.warn).toHaveBeenCalledWith('The scheduled jobs are still running from the last minute, so this minute is skipped');
    // One run: the lifecycle job lists the tenants once.
    const runs = list.mock.calls.length;
    await scheduledJobsTick();
    expect(list.mock.calls.length).toBeGreaterThan(runs);
    await scheduledJobsIdle();
  });
});
