// Plans and what they allow a tenant (Pillar 8 Epic 8.4): features, and limits on staff seats, locations, and
// members. They replace the retired license's features and caps.
import type { Plan, PlanCode, PlanFeature, PlanLimits, PlanOverrides, TenantUsage } from '../types.js';
import type { PlatformRepositories, Repositories } from './persistence.js';
import type { TenantContext } from './tenancy.js';

export const NO_OVERRIDES: PlanOverrides = { maxSeats: null, maxLocations: null, maxActiveMembers: null };

/** What every new store starts with (PostgreSQL: migration 9). Platform admins edit the stored plans, not these. */
export const INITIAL_PLANS: readonly Plan[] = [
  {
    code: 'STARTER', maxLocations: 1, includedSeats: 3, maxActiveMembers: 500,
    features: ['member-directory', 'class-booking', 'brand-customization']
  },
  {
    code: 'GROWTH', maxLocations: 3, includedSeats: 10, maxActiveMembers: 5_000,
    features: ['member-directory', 'class-booking', 'brand-customization', 'facility-ops', 'network-roaming']
  },
  {
    code: 'ENTERPRISE', maxLocations: 25, includedSeats: 50, maxActiveMembers: 25_000,
    features: ['member-directory', 'class-booking', 'brand-customization', 'facility-ops', 'network-roaming', 'advanced-admin', 'support-portal']
  }
];

/** The plan definitions. Their codes are fixed: a plan can be edited, not added or removed. */
export interface PlanRepository {
  list(): Promise<Plan[]>;
  findByCode(code: PlanCode): Promise<Plan | null>;
  /** Replaces the stored plan that has the same code; does nothing when there is none. */
  save(plan: Plan): Promise<void>;
}

/** Counts of the tenant's own records, read together. */
export interface TenantUsageRepository {
  get(ctx: TenantContext): Promise<TenantUsage>;
}

export interface Entitlements {
  planCode: PlanCode;
  features: PlanFeature[];
  limits: PlanLimits;
}

export function limitsOf(plan: Plan, overrides: PlanOverrides): PlanLimits {
  return {
    maxSeats: overrides.maxSeats ?? plan.includedSeats,
    maxLocations: overrides.maxLocations ?? plan.maxLocations,
    maxActiveMembers: overrides.maxActiveMembers ?? plan.maxActiveMembers
  };
}

/** What the tenant's plan, with its overrides, allows now. */
export async function getEntitlements(tenantId: string, repos: PlatformRepositories): Promise<Entitlements> {
  // A context names an existing tenant, and a tenant an existing plan (a foreign key on PostgreSQL).
  const tenant = (await repos.tenants.findById(tenantId))!;
  const plan = (await repos.plans.findByCode(tenant.planCode))!;
  return { planCode: plan.code, features: plan.features, limits: limitsOf(plan, tenant.overrides) };
}

/** The tenant has used up a limit of its plan. The message is for the client. */
export class LimitReachedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LimitReachedError';
  }
}

/**
 * Refuses, with LimitReachedError, to let the tenant add one more. Call it in the same unit of work as the write that
 * adds it: a tenant's units of work run one at a time, so the count includes everything added before, and two
 * requests cannot both take the last place. What a tenant already has stays when its limit is lowered; only adding
 * is refused.
 */
async function claim(
  ctx: TenantContext, repos: Repositories, limit: keyof PlanLimits, counted: keyof TenantUsage,
  refusal: (used: number, max: number) => string
): Promise<void> {
  const { limits } = await getEntitlements(ctx.tenantId, repos);
  const usage = await repos.usage.get(ctx);
  if (usage[counted] >= limits[limit]) throw new LimitReachedError(refusal(usage[counted], limits[limit]));
}

/**
 * Before an account that takes a seat (active; admin, staff, or franchise owner) is created, invited, or enabled.
 * Startup creates a tenant's first admin without it.
 */
export const claimSeat = (ctx: TenantContext, repos: Repositories): Promise<void> =>
  claim(ctx, repos, 'maxSeats', 'seats', (used, max) => `Seat limit reached (${used} of ${max}). Contact your provider to add seats.`);

/** Before a location is added. */
export const claimLocation = (ctx: TenantContext, repos: Repositories): Promise<void> =>
  claim(ctx, repos, 'maxLocations', 'locations', (used, max) => `Location limit reached (${used} of ${max}). Contact your provider to add locations.`);

/** Before a member is added. Visitors read the refusal when they enroll themselves, so it holds no numbers. */
export const claimMember = (ctx: TenantContext, repos: Repositories): Promise<void> =>
  claim(ctx, repos, 'maxActiveMembers', 'members', () => 'This studio has reached its member limit. Please contact the studio.');
