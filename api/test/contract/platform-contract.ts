// The contract of the platform's repositories (application/platform.ts, and the plans) and of the platform's own
// units of work. Each adapter's test file runs it next to repositoryContract().
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DuplicateKeyError, type Persistence, type Repositories, type SessionRecord, type TenantDomainRecord } from '../../src/application/persistence.js';
import { auditEvent, type PlatformUserRecord } from '../../src/application/platform.js';
import { systemContext } from '../../src/application/tenancy.js';
import type { Plan } from '../../src/types.js';
import type { ContractAdapter } from './repository-contract.js';
import { tenantRecord } from '../helpers/tenants.js';

const TENANT_1 = '00000000-0000-4000-8000-0000000000d1';
const TENANT_2 = '00000000-0000-4000-8000-0000000000d2';

function platformUser(id: string, overrides: Partial<PlatformUserRecord> = {}): PlatformUserRecord {
  return {
    id, email: `${id.toLowerCase()}@vendor.test`, passwordHash: `hash-${id}`, role: 'platform-admin', active: true,
    mustChangePassword: false, createdAt: '2026-12-01T10:00:00.000Z', ...overrides
  };
}

const session = (tokenHash: string, userId: string, expiresAt: string): SessionRecord =>
  ({ tokenHash, csrfToken: `csrf-${tokenHash}`, userId, expiresAt });

export function platformContract(adapter: ContractAdapter): void {
  let persistence: Persistence;
  let repos: Repositories;

  beforeEach(async () => {
    persistence = await adapter.create();
    await persistence.init();
    repos = persistence.repositories;
  });

  afterEach(async () => {
    await persistence.close();
  });

  describe('job runs (#45)', () => {
    const run = (name: 'membership-lifecycle' | 'demo-purge', minute: number, outcome: 'succeeded' | 'failed') =>
      ({ name, startedAt: `2026-12-26T10:0${minute}:00.000Z`, finishedAt: `2026-12-26T10:0${minute}:01.000Z`, outcome });

    it('keep each job\'s latest run, and its last success through later failures', async () => {
      expect(await repos.jobRuns.list()).toEqual([]);
      await repos.jobRuns.record(run('membership-lifecycle', 1, 'failed'));
      expect(await repos.jobRuns.list()).toEqual([{ name: 'membership-lifecycle', lastRun: run('membership-lifecycle', 1, 'failed'), lastSucceededAt: null }]);
      await repos.jobRuns.record(run('membership-lifecycle', 2, 'succeeded'));
      await repos.jobRuns.record(run('membership-lifecycle', 3, 'failed'));
      await repos.jobRuns.record(run('demo-purge', 4, 'succeeded'));
      const listed = await repos.jobRuns.list();
      expect(listed.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
        { name: 'demo-purge', lastRun: run('demo-purge', 4, 'succeeded'), lastSucceededAt: '2026-12-26T10:04:01.000Z' },
        { name: 'membership-lifecycle', lastRun: run('membership-lifecycle', 3, 'failed'), lastSucceededAt: '2026-12-26T10:02:01.000Z' }
      ]);
      listed[0].lastRun.outcome = 'failed';
      expect((await repos.jobRuns.list()).find((status) => status.name === 'demo-purge')!.lastRun.outcome).toBe('succeeded');
    });
  });

  describe('rate limit counters (#38)', () => {
    it('count per key and window, forget a key, and drop old windows', async () => {
      const [early, late] = ['2026-12-26T10:00:00.000Z', '2026-12-26T10:15:00.000Z'];
      expect(await repos.rateLimits.count('k', early)).toBe(0);
      expect(await repos.rateLimits.hit('k', early)).toBe(1);
      expect(await repos.rateLimits.hit('k', early)).toBe(2);
      expect(await repos.rateLimits.hit('k', late)).toBe(1);
      expect(await repos.rateLimits.hit('other', early)).toBe(1);
      expect(await Promise.all(Array.from({ length: 5 }, () => repos.rateLimits.hit('busy', early)))).toHaveLength(5);
      expect(await repos.rateLimits.count('busy', early)).toBe(5);
      await repos.rateLimits.deleteBefore(late);
      expect(await repos.rateLimits.count('k', early)).toBe(0);
      expect(await repos.rateLimits.count('k', late)).toBe(1);
      await repos.rateLimits.clear('k');
      expect(await repos.rateLimits.count('k', late)).toBe(0);
    });
  });

  describe('request metrics (#38)', () => {
    it('count requests and errors per tenant and hour, oldest first, and go with their tenant', async () => {
      await repos.tenants.insert(tenantRecord(TENANT_1, 'metrics-one'));
      await repos.tenants.insert(tenantRecord(TENANT_2, 'metrics-two'));
      const [h1, h2] = ['2026-12-26T09:00:00.000Z', '2026-12-26T10:00:00.000Z'];
      await repos.metrics.recordRequest(TENANT_1, h2, false);
      await repos.metrics.recordRequest(TENANT_1, h1, true);
      await repos.metrics.recordRequest(TENANT_1, h2, true);
      await repos.metrics.recordRequest(TENANT_2, h2, false);
      expect(await repos.metrics.listForTenant(TENANT_1, h1)).toEqual([
        { tenantId: TENANT_1, hour: h1, requests: 1, errors: 1 },
        { tenantId: TENANT_1, hour: h2, requests: 2, errors: 1 }
      ]);
      expect(await repos.metrics.listForTenant(TENANT_1, h2)).toEqual([{ tenantId: TENANT_1, hour: h2, requests: 2, errors: 1 }]);
      await repos.metrics.deleteBefore(h2);
      expect(await repos.metrics.listForTenant(TENANT_1, h1)).toEqual([{ tenantId: TENANT_1, hour: h2, requests: 2, errors: 1 }]);
      await repos.metrics.deleteForTenant(TENANT_2);
      expect(await repos.metrics.listForTenant(TENANT_2, h1)).toEqual([]);
      await repos.metrics.recordRequest(TENANT_2, h2, false);
      await repos.tenants.delete(TENANT_1);
      expect(await repos.metrics.listForTenant(TENANT_1, h1)).toEqual([]);
      expect(await repos.metrics.listForTenant(TENANT_2, h1)).toHaveLength(1);
    });
  });

  describe('studio domains (#78)', () => {
    const domain = (name: string, tenantId: string, createdAt: string): TenantDomainRecord => ({
      domain: name, tenantId, token: `token-${name}`, status: 'pending', createdAt, verifiedAt: null, lastCheckedAt: null, lastError: null
    });

    it('store each domain once, as copies, list a tenant\'s oldest first, and go with their tenant', async () => {
      await repos.tenants.insert(tenantRecord(TENANT_1, 'domains-one'));
      await repos.tenants.insert(tenantRecord(TENANT_2, 'domains-two'));
      const later = domain('b.lotus.example', TENANT_1, '2026-12-27T10:00:01.000Z');
      const earlier = domain('z.lotus.example', TENANT_1, '2026-12-27T10:00:00.000Z');
      const tied = domain('a.lotus.example', TENANT_1, '2026-12-27T10:00:01.000Z');
      for (const row of [later, earlier, tied]) await repos.domains.insert(row);
      await repos.domains.insert(domain('iron.example', TENANT_2, '2026-12-27T10:00:00.000Z'));
      expect((await repos.domains.listForTenant(TENANT_1)).map((row) => row.domain)).toEqual(['z.lotus.example', 'a.lotus.example', 'b.lotus.example']);
      expect(await repos.domains.findByDomain('b.lotus.example')).toEqual(later);
      expect(await repos.domains.findByDomain('nobody.example')).toBeNull();
      later.status = 'verified';
      expect((await repos.domains.findByDomain('b.lotus.example'))!.status).toBe('pending');

      await expect(repos.domains.insert(domain('b.lotus.example', TENANT_2, '2026-12-27T11:00:00.000Z'))).rejects.toThrow(DuplicateKeyError);
      await expect(repos.domains.insert(domain('c.lotus.example', '00000000-0000-4000-8000-0000000000ff', '2026-12-27T11:00:00.000Z'))).rejects.toThrow();

      const verified = { ...later, status: 'verified' as const, verifiedAt: '2026-12-27T12:00:00.000Z' };
      await repos.domains.save(verified);
      await repos.domains.save(domain('missing.example', TENANT_1, '2026-12-27T12:00:00.000Z'));
      expect(await repos.domains.findByDomain('b.lotus.example')).toEqual(verified);
      expect(await repos.domains.findByDomain('missing.example')).toBeNull();
      await repos.domains.delete('z.lotus.example');
      expect(await repos.domains.listForTenant(TENANT_1)).toHaveLength(2);

      await repos.tenants.delete(TENANT_1);
      expect(await repos.domains.listForTenant(TENANT_1)).toEqual([]);
      expect(await repos.domains.findByDomain('iron.example')).not.toBeNull();
    });
  });

  describe('platform users', () => {
    it('stores accounts whole, as copies, and finds them by id and email', async () => {
      const second = platformUser('PLU-2', { role: 'platform-sales', createdAt: '2026-12-02T10:00:00.000Z' });
      const first = platformUser('PLU-1');
      await repos.platformUsers.insert(second);
      await repos.platformUsers.insert(first);
      expect(await repos.platformUsers.list()).toEqual([first, second]);
      expect(await repos.platformUsers.findById('PLU-2')).toEqual(second);
      expect(await repos.platformUsers.findByEmail(first.email)).toEqual(first);
      expect(await repos.platformUsers.findById('PLU-9')).toBeNull();
      expect(await repos.platformUsers.findByEmail('nobody@vendor.test')).toBeNull();
      second.role = 'platform-admin';
      expect((await repos.platformUsers.findById('PLU-2'))!.role).toBe('platform-sales');
    });

    it('lists accounts created at the same moment by id', async () => {
      await repos.platformUsers.insert(platformUser('PLU-B'));
      await repos.platformUsers.insert(platformUser('PLU-A'));
      expect((await repos.platformUsers.list()).map((user) => user.id)).toEqual(['PLU-A', 'PLU-B']);
    });

    it('replaces an account on save, and ignores a save for one that does not exist', async () => {
      await repos.platformUsers.insert(platformUser('PLU-1'));
      const disabled = platformUser('PLU-1', { active: false });
      await repos.platformUsers.save(disabled);
      await repos.platformUsers.save(platformUser('PLU-9'));
      expect(await repos.platformUsers.list()).toEqual([disabled]);
    });

    it('accepts one account per id and email, even when creators race', async () => {
      await repos.platformUsers.insert(platformUser('PLU-1'));
      await expect(repos.platformUsers.insert(platformUser('PLU-1', { email: 'other@vendor.test' }))).rejects.toThrow(DuplicateKeyError);
      const racing = ['PLU-2', 'PLU-3', 'PLU-4'].map((id) => repos.platformUsers.insert(platformUser(id, { email: 'same@vendor.test' })));
      expect((await Promise.allSettled(racing)).filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    });
  });

  describe('platform sessions', () => {
    it('stores sessions by token hash and deletes them by token, by user, or once expired', async () => {
      const sessions = repos.platformSessions;
      await sessions.insert(session('a1', 'PLU-1', '2026-12-01T12:00:00.000Z'));
      await sessions.insert(session('a2', 'PLU-1', '2026-12-03T12:00:00.000Z'));
      await sessions.insert(session('b1', 'PLU-2', '2026-12-01T12:00:00.000Z'));
      await expect(sessions.insert(session('a1', 'PLU-2', '2026-12-01T12:00:00.000Z'))).rejects.toThrow(DuplicateKeyError);
      expect(await sessions.findByTokenHash('a2')).toEqual(session('a2', 'PLU-1', '2026-12-03T12:00:00.000Z'));
      await sessions.deleteExpiredForUser('PLU-1', '2026-12-02T00:00:00.000Z');
      expect(await sessions.findByTokenHash('a1')).toBeNull();
      expect(await sessions.findByTokenHash('a2')).not.toBeNull();
      expect(await sessions.findByTokenHash('b1')).not.toBeNull();
      await sessions.deleteByTokenHash('a2');
      expect(await sessions.findByTokenHash('a2')).toBeNull();
      await sessions.deleteForUser('PLU-2');
      expect(await sessions.findByTokenHash('b1')).toBeNull();
    });
  });

  describe('platform audit log', () => {
    const event = (id: string, overrides: Partial<ReturnType<typeof auditEvent>> = {}) =>
      auditEvent({ action: 'tenant.viewed', outcome: 'denied', actorPlatformUserId: 'PLU-1', id, ...overrides });

    it('offers no way to change or remove an event', () => {
      expect(Object.keys(repos.platformAudit).sort()).toEqual(['insert', 'list']);
    });

    it('stores events whole and lists them newest first, by tenant and action, a page at a time', async () => {
      const events = [
        event('E1', { tenantId: TENANT_1 }),
        event('E2', { tenantId: TENANT_2, action: 'tenant.plan-changed', outcome: 'success', details: { planCode: 'GROWTH', maxSeats: 12, maxLocations: null } }),
        event('E3', { tenantId: TENANT_1, action: 'tenant.plan-changed', outcome: 'failed' }),
        event('E4', { action: 'platform-user.created', targetPlatformUserId: 'PLU-2', actorPlatformUserId: null })
      ];
      for (const stored of events) await repos.platformAudit.insert(stored);
      await expect(repos.platformAudit.insert(events[0])).rejects.toThrow(DuplicateKeyError);

      const list = async (filter: Omit<Parameters<typeof repos.platformAudit.list>[0], 'limit'>, limit = 10) =>
        (await repos.platformAudit.list({ ...filter, limit })).map((found) => found.id);
      expect(await repos.platformAudit.list({ limit: 10 })).toEqual([...events].reverse());
      expect(await list({ tenantId: TENANT_1 })).toEqual(['E3', 'E1']);
      expect(await list({ action: 'tenant.plan-changed' })).toEqual(['E3', 'E2']);
      expect(await list({ tenantId: TENANT_1, action: 'tenant.plan-changed' })).toEqual(['E3']);
      expect(await list({}, 2)).toEqual(['E4', 'E3']);
      expect(await list({ before: 'E3' }, 2)).toEqual(['E2', 'E1']);
      expect(await list({ before: 'E3', tenantId: TENANT_1 })).toEqual(['E1']);
      expect(await list({ before: 'E1' })).toEqual([]);
      expect(await list({ before: 'NONE' })).toEqual([]);
    });

    it('keeps an event about a tenant that does not exist', async () => {
      await repos.platformAudit.insert(event('E1', { tenantId: TENANT_1 }));
      expect(await repos.tenants.findById(TENANT_1)).toBeNull();
      expect(await repos.platformAudit.list({ tenantId: TENANT_1, limit: 1 })).toHaveLength(1);
    });
  });

  describe('plans', () => {
    it('start with the three plans of Pillar 8 Epic 8.4', async () => {
      const plans = await repos.plans.list();
      expect(plans).toHaveLength(3);
      expect(plans).toEqual(expect.arrayContaining([
        { code: 'STARTER', maxLocations: 1, includedSeats: 3, maxActiveMembers: 500, features: ['member-directory', 'class-booking', 'brand-customization'] },
        {
          code: 'GROWTH', maxLocations: 3, includedSeats: 10, maxActiveMembers: 5_000,
          features: ['member-directory', 'class-booking', 'brand-customization', 'facility-ops', 'network-roaming']
        },
        {
          code: 'ENTERPRISE', maxLocations: 25, includedSeats: 50, maxActiveMembers: 25_000,
          features: ['member-directory', 'class-booking', 'brand-customization', 'facility-ops', 'network-roaming', 'advanced-admin', 'support-portal']
        }
      ]));
    });

    it('can be replaced, but not added', async () => {
      const starter = (await repos.plans.findByCode('STARTER'))!;
      const edited: Plan = { ...starter, includedSeats: 5, features: ['member-directory'] };
      await repos.plans.save(edited);
      expect(await repos.plans.findByCode('STARTER')).toEqual(edited);
      await repos.plans.save({ ...edited, code: 'OTHER' as never });
      expect(await repos.plans.findByCode('OTHER' as never)).toBeNull();
      expect(await repos.plans.list()).toHaveLength(3);
    });
  });

  describe('the platform\'s units of work', () => {
    it('run one at a time, and undo every write of work that fails', async () => {
      let running = 0;
      const work = (name: string, fail = false) => persistence.unitOfWork.runPlatform(async (tx) => {
        running += 1;
        expect(running).toBe(1);
        await tx.platformUsers.insert(platformUser(name));
        await tx.platformSessions.insert(session(name, name, '2099-01-01T00:00:00.000Z'));
        await tx.platformAudit.insert(auditEvent({ action: 'platform-user.created', outcome: 'success', actorPlatformUserId: name }));
        running -= 1;
        if (fail) throw new Error(`${name} failed`);
        return name;
      });
      const results = await Promise.allSettled([work('PLU-1'), work('PLU-2', true), work('PLU-3')]);
      expect(results).toEqual([
        { status: 'fulfilled', value: 'PLU-1' }, { status: 'rejected', reason: new Error('PLU-2 failed') }, { status: 'fulfilled', value: 'PLU-3' }
      ]);
      expect((await repos.platformUsers.list()).map((user) => user.id)).toEqual(['PLU-1', 'PLU-3']);
      expect(await repos.platformSessions.findByTokenHash('PLU-2')).toBeNull();
      expect(await repos.platformAudit.list({ limit: 10 })).toHaveLength(2);
    });

    it('serve no tenant, and cannot be nested', async () => {
      const ctx = systemContext('contract', TENANT_1);
      await expect(persistence.unitOfWork.runPlatform((tx) => (tx as Repositories).members.list(ctx)))
        .rejects.toThrow(`This unit of work belongs to the platform; tenant ${TENANT_1} cannot use it`);
      await expect(persistence.unitOfWork.runPlatform(() => persistence.unitOfWork.runPlatform(async () => 'never')))
        .rejects.toThrow('A unit of work cannot start inside another one');
    });

    it('may be a tenant\'s: its unit of work serves the platform repositories, and undoes their writes too', async () => {
      const ctx = systemContext('contract', TENANT_1);
      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.platformAudit.insert(auditEvent({ action: 'tenant.plan-changed', outcome: 'success', actorPlatformUserId: 'PLU-1', tenantId: TENANT_1 }));
        expect(await tx.platformAudit.list({ limit: 1 })).toHaveLength(1);
        throw new Error('work failed');
      })).rejects.toThrow('work failed');
      expect(await repos.platformAudit.list({ limit: 1 })).toEqual([]);
    });
  });
}
