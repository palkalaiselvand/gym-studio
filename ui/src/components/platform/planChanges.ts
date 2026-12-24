// What changing a plan or a limit does, in words, so that the console can say it before it happens.
import type { Plan, PlanLimits, PlanOverrides, PlatformTenant } from '../../types';
import { FEATURE_NAMES, formatNumber, LIMITS } from './format';

/** The limits a tenant gets from a plan and its own overrides, as the API combines them. */
export const combineLimits = (plan: Omit<Plan, 'code'>, overrides: PlanOverrides): PlanLimits => ({
  maxSeats: overrides.maxSeats ?? plan.includedSeats,
  maxLocations: overrides.maxLocations ?? plan.maxLocations,
  maxActiveMembers: overrides.maxActiveMembers ?? plan.maxActiveMembers
});

export const NO_OVERRIDES: PlanOverrides = { maxSeats: null, maxLocations: null, maxActiveMembers: null };

/** The limits that fall below what the tenant already uses. Nothing is removed, but nothing can be added either. */
export const describeOveruse = ({ usage }: PlatformTenant, limits: PlanLimits): string[] =>
  LIMITS.filter((item) => usage[item.usage] > limits[item.limit]).map((item) =>
    `${formatNumber(usage[item.usage])} ${item.noun} in use, above the new limit of ${formatNumber(limits[item.limit])}. They stay, but no more can be added.`);

export const describeLimitChanges = (before: PlanLimits, after: PlanLimits): string[] =>
  LIMITS.filter(({ limit }) => before[limit] !== after[limit]).map(({ limit, name }) =>
    `${name}: ${formatNumber(before[limit])} → ${formatNumber(after[limit])}`);

export const describeFeatureChanges = (before: Plan['features'], after: Plan['features']): { lost: string[]; gained: string[] } => ({
  lost: before.filter((feature) => !after.includes(feature)).map((feature) => FEATURE_NAMES[feature]),
  gained: after.filter((feature) => !before.includes(feature)).map((feature) => FEATURE_NAMES[feature])
});
