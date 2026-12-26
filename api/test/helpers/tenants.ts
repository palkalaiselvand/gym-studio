import type { TenantRecord } from '../../src/application/persistence.js';
import { NO_OVERRIDES } from '../../src/application/plans.js';

/** A tenant to insert through the repositories: active, on STARTER, unless `overrides` says otherwise. */
export function tenantRecord(id: string, slug: string, overrides: Partial<TenantRecord> = {}): TenantRecord {
  return {
    id, slug, name: `Tenant ${slug}`, status: 'active', isDemo: false, planCode: 'STARTER', overrides: NO_OVERRIDES,
    createdAt: '2026-12-01T10:00:00.000Z', ...overrides
  };
}
