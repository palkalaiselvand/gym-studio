// Plans and usage counts in memory.
import { INITIAL_PLANS, type PlanRepository, type TenantUsageRepository } from '../../../application/plans.js';
import type { Plan } from '../../../types.js';
import { isOpenInvite } from '../../../application/persistence.js';
import type { Journal, Table, TablesFor } from './index.js';

/** Fills a new store's table, as migration 9 does on PostgreSQL. */
export function initialPlans(table: Table<Plan>): Table<Plan> {
  for (const plan of INITIAL_PLANS) table.insert(plan.code, plan, { record: () => {} });
  return table;
}

export function planRepository(table: Table<Plan>, journal: Journal): PlanRepository {
  return {
    async list() { return table.all(); },
    async findByCode(code) { return table.get(code); },
    async save(plan) { table.update(plan.code, () => plan, journal); }
  };
}

export function tenantUsageRepository(tables: TablesFor): TenantUsageRepository {
  return {
    async get(ctx) {
      const { users, invites, locations, members } = tables(ctx);
      const now = new Date().toISOString();
      return {
        seats: users.find((user) => user.active && user.role !== 'member').length + invites.find((invite) => isOpenInvite(invite, now)).length,
        locations: locations.count(),
        members: members.count()
      };
    }
  };
}
