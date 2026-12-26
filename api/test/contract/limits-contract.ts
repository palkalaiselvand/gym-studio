// The limits of a tenant's plan (application/plans.ts) on each adapter: usage counts, and claims that hold when
// requests race. Each adapter's test file runs it next to repositoryContract().
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Persistence, Repositories, UserAccount } from '../../src/application/persistence.js';
import { claimLocation, claimMember, claimSeat, LimitReachedError, NO_OVERRIDES } from '../../src/application/plans.js';
import { systemContext } from '../../src/application/tenancy.js';
import type { PlanOverrides, UserRole } from '../../src/types.js';
import { tenantRecord } from '../helpers/tenants.js';
import type { ContractAdapter } from './repository-contract.js';

const ctx = systemContext('contract', '00000000-0000-4000-8000-0000000000e1');
const other = systemContext('contract', '00000000-0000-4000-8000-0000000000e2');

const user = (id: string, role: UserRole = 'staff', active = true) =>
  ({ id, email: `${id.toLowerCase()}@example.test`, passwordHash: 'hash', role, active, createdAt: '2026-12-01T10:00:00.000Z' }) as UserAccount;

export function limitsContract(adapter: ContractAdapter): void {
  let persistence: Persistence;
  let repos: Repositories;

  beforeEach(async () => {
    persistence = await adapter.create();
    await persistence.init();
    repos = persistence.repositories;
    await repos.tenants.insert(tenantRecord(ctx.tenantId, 'tenant-a'));
    await repos.tenants.insert(tenantRecord(other.tenantId, 'tenant-b'));
  });

  afterEach(async () => {
    await persistence.close();
  });

  const limit = (overrides: Partial<PlanOverrides>) => repos.tenants.update(ctx.tenantId, { overrides: { ...NO_OVERRIDES, ...overrides } });

  describe('usage', () => {
    it('counts active staff accounts, locations, and members of one tenant', async () => {
      expect(await repos.usage.get(ctx)).toEqual({ seats: 0, locations: 0, members: 0 });
      for (const account of [
        user('U1', 'admin'), user('U2', 'staff'), user('U3', 'franchise-owner'), user('U4', 'staff', false), user('U5', 'member')
      ]) await repos.users.insert(ctx, account);
      await repos.members.insert(ctx, { id: 'M1' } as never);
      await repos.members.insert(ctx, { id: 'M2' } as never);
      await repos.locations.insert(ctx, { id: 'L1', name: 'One', createdAt: '2026-12-01T10:00:00.000Z' } as never);
      await repos.users.insert(other, user('U1', 'admin'));
      expect(await repos.usage.get(ctx)).toEqual({ seats: 3, locations: 1, members: 2 });
      expect(await repos.usage.get(other)).toEqual({ seats: 1, locations: 0, members: 0 });
    });

    it('counts an open invitation as a seat, but not one that was used or has expired', async () => {
      const day = 24 * 60 * 60 * 1000;
      const invite = (id: string, expiresIn: number, usedAt: string | null = null) => ({
        id, tokenHash: `hash-${id}`, email: `${id}@example.test`, role: 'staff' as const, usedAt,
        expiresAt: new Date(Date.now() + expiresIn).toISOString(), createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'USR-1'
      });
      await repos.users.insert(ctx, user('U1', 'admin'));
      await repos.invites.insert(ctx, invite('open', day));
      await repos.invites.insert(ctx, invite('used', day, '2026-12-02T00:00:00.000Z'));
      await repos.invites.insert(ctx, invite('expired', -day));
      expect((await repos.usage.get(ctx)).seats).toBe(2);
      expect((await repos.usage.get(other)).seats).toBe(0);
    });
  });

  describe('claims', () => {
    // [claim, the write it guards, the override that sets its limit, what the refusal says at 2 of 2]
    const claims = [
      ['seats', claimSeat, (tx: Repositories, id: string) => tx.users.insert(ctx, user(id)), 'maxSeats', 'Seat limit reached (2 of 2). Contact your provider to add seats.'],
      ['locations', claimLocation, (tx: Repositories, id: string) => tx.locations.insert(ctx, { id, name: id, createdAt: '2026-12-01T10:00:00.000Z' } as never),
        'maxLocations', 'Location limit reached (2 of 2). Contact your provider to add locations.'],
      ['members', claimMember, (tx: Repositories, id: string) => tx.members.insert(ctx, { id } as never), 'maxActiveMembers',
        'This studio has reached its member limit. Please contact the studio.']
    ] as const;

    it.each(claims)('never give out more %s than the limit, however many requests race for the last ones', async (counted, claim, add, override, refusal) => {
      await limit({ [override]: 2 });
      const results = await Promise.allSettled(Array.from({ length: 6 }, (_, index) => persistence.unitOfWork.run(ctx, async (tx) => {
        await claim(ctx, tx);
        await add(tx, `R${index}`);
      })));
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
      for (const result of results) {
        if (result.status === 'rejected') expect(result.reason).toEqual(new LimitReachedError(refusal));
      }
      expect((await repos.usage.get(ctx))[counted]).toBe(2);
    });

    it('take the plan\'s limit where there is no override', async () => {
      for (const id of ['U1', 'U2', 'U3']) {
        await persistence.unitOfWork.run(ctx, async (tx) => {
          await claimSeat(ctx, tx);
          await tx.users.insert(ctx, user(id));
        });
      }
      await expect(persistence.unitOfWork.run(ctx, (tx) => claimSeat(ctx, tx))).rejects.toThrow('Seat limit reached (3 of 3). Contact your provider to add seats.');
      await expect(persistence.unitOfWork.run(other, (tx) => claimSeat(other, tx))).resolves.toBeUndefined();
      await repos.tenants.update(ctx.tenantId, { planCode: 'GROWTH' });
      await expect(persistence.unitOfWork.run(ctx, (tx) => claimSeat(ctx, tx))).resolves.toBeUndefined();
    });

    it('keep what exists when the limit is lowered below it, and refuse more', async () => {
      for (const id of ['U1', 'U2', 'U3']) await repos.users.insert(ctx, user(id));
      await limit({ maxSeats: 1 });
      await expect(persistence.unitOfWork.run(ctx, (tx) => claimSeat(ctx, tx))).rejects.toThrow('Seat limit reached (3 of 1)');
      expect((await repos.usage.get(ctx)).seats).toBe(3);
    });
  });
}
