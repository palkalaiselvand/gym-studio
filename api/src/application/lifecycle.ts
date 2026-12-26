// A tenant's lifecycle (#27, #28): active → suspended ↔ active, active or suspended → offboarding → deleted, and
// offboarding → active within the retention window. Suspension only restricts staff writes; offboarding signs
// everyone out, blocks sign-in, and hides the studio's public pages until it is deleted or reactivated.
import type { TenantStatus } from '../types.js';
import type { TenantRecord } from './persistence.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_RETENTION_DAYS = 30;

/** Days an offboarding tenant is kept before it may be deleted: TENANT_RETENTION_DAYS (checked at startup), or 30. */
export function retentionDays(): number {
  return Number(process.env.TENANT_RETENTION_DAYS?.trim() || DEFAULT_RETENTION_DAYS);
}

/** While offboarding: from when the tenant may be deleted. Otherwise null. */
export function deletableAfter(tenant: Pick<TenantRecord, 'status' | 'statusChangedAt'>): string | null {
  if (tenant.status !== 'offboarding') return null;
  // Every change of status records when it happened.
  const since = Date.parse(tenant.statusChangedAt!);
  return new Date(since + retentionDays() * DAY_MS).toISOString();
}

/** Nobody signs in to such a tenant, and its public pages answer as unavailable. */
export const isClosed = (status: TenantStatus): boolean => status === 'offboarding' || status === 'deleted';

export const DEMO_EXPIRED = 'This demo has expired';

/**
 * Why nobody may sign in to the tenant or open its public pages now, or null when they may: it is offboarding or
 * deleted, or it is a demo past its expiry (#33).
 */
export function unavailableBecause(tenant: Pick<TenantRecord, 'status' | 'demo'>, now = Date.now()): string | null {
  if (isClosed(tenant.status)) return UNAVAILABLE;
  if (tenant.demo && Date.parse(tenant.demo.expiresAt) <= now) return DEMO_EXPIRED;
  return null;
}

export const SUSPENDED = 'Your studio’s account is suspended, so changes are unavailable. Contact your provider.';
export const UNAVAILABLE = 'This studio is no longer available';

/** The statuses each change may start from. */
export const TRANSITIONS = {
  suspend: { from: ['active'], to: 'suspended' },
  reactivate: { from: ['suspended', 'offboarding'], to: 'active' },
  offboard: { from: ['active', 'suspended'], to: 'offboarding' },
  delete: { from: ['offboarding'], to: 'deleted' }
} as const satisfies Record<string, { from: readonly TenantStatus[]; to: TenantStatus }>;
