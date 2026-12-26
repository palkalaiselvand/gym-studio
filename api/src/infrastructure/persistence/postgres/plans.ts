// Plans and usage counts on PostgreSQL. The runtime role may read and edit plans, not add or remove them (migration 9).
import type { PlanRepository, TenantUsageRepository } from '../../../application/plans.js';
import type { Plan, TenantUsage } from '../../../types.js';
import type { TenantScope } from './index.js';
import { json, record, records, type Queryable } from './queries.js';

export function planRepository(db: Queryable): PlanRepository {
  return {
    list: () => records<Plan>(db, 'SELECT data FROM plans', []),
    findByCode: (code) => record<Plan>(db, 'SELECT data FROM plans WHERE code = $1', [code]),
    async save(plan) { await db.query('UPDATE plans SET data = $2::jsonb WHERE code = $1', [plan.code, json(plan)]); }
  };
}

export function tenantUsageRepository(on: TenantScope): TenantUsageRepository {
  return {
    async get(ctx) {
      const result = await on(ctx).query<TenantUsage>(`SELECT
        (SELECT count(*)::int FROM tenant_users
         WHERE tenant_id = $1 AND data @> '{"active": true}' AND data->>'role' <> 'member')
        + (SELECT count(*)::int FROM tenant_invites
           WHERE tenant_id = $1 AND data->>'usedAt' IS NULL AND (data->>'expiresAt')::timestamptz > now()) AS seats,
        (SELECT count(*)::int FROM locations WHERE tenant_id = $1) AS locations,
        (SELECT count(*)::int FROM members WHERE tenant_id = $1) AS members`);
      return result.rows[0];
    }
  };
}
