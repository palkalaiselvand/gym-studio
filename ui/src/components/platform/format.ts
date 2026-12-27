// How the console words and formats what the API answers.
import type {
  JobRunSummary, PlanCode, PlanFeature, PlanLimits, PlatformAuditAction, PlatformAuditEvent, PlatformAuditOutcome, PlatformRole, TenantStatus,
  TenantUsage
} from '../../types';

const LOCALE = 'en-IN';
const NUMBER = new Intl.NumberFormat(LOCALE);

export const formatNumber = (value: number): string => NUMBER.format(value);
export const formatDate = (iso: string): string => new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium' }).format(new Date(iso));
export const formatDateTime = (iso: string): string =>
  new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(iso));
/** The time zone formatDateTime uses: the browser's. */
export const timeZoneName = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

export const ROLE_NAMES: Record<PlatformRole, string> = {
  'platform-admin': 'Platform administrator',
  'platform-sales': 'Platform sales'
};

export const PLAN_NAMES: Record<PlanCode, string> = { STARTER: 'Starter', GROWTH: 'Growth', ENTERPRISE: 'Enterprise' };
export const PLAN_CODES = Object.keys(PLAN_NAMES) as PlanCode[];

export const FEATURE_NAMES: Record<PlanFeature, string> = {
  'member-directory': 'Member directory',
  'class-booking': 'Class booking',
  'brand-customization': 'Brand customization',
  'facility-ops': 'Facility operations',
  'network-roaming': 'Network roaming',
  'advanced-admin': 'Advanced administration',
  'support-portal': 'Support portal'
};
export const FEATURES = Object.keys(FEATURE_NAMES) as PlanFeature[];

export const STATUS_NAMES: Record<TenantStatus, string> = {
  active: 'Active', suspended: 'Suspended', offboarding: 'Offboarding', deleted: 'Deleted'
};

/** The three limits, each with the usage it applies to. */
export const LIMITS: ReadonlyArray<{ limit: keyof PlanLimits; usage: keyof TenantUsage; name: string; noun: string }> = [
  { limit: 'maxSeats', usage: 'seats', name: 'Staff seats', noun: 'seats' },
  { limit: 'maxLocations', usage: 'locations', name: 'Locations', noun: 'locations' },
  { limit: 'maxActiveMembers', usage: 'members', name: 'Members', noun: 'members' }
];

export const OUTCOME_NAMES: Record<PlatformAuditOutcome, string> = { success: 'Done', denied: 'Refused', failed: 'Failed' };

/** Every action, so a new one in the contract cannot be left without a name here. */
export const ACTION_NAMES: Record<PlatformAuditAction, string> = {
  'session.signed-in': 'Signed in',
  'platform-user.listed': 'Listed platform users',
  'platform-user.created': 'Created a platform user',
  'platform-user.enabled': 'Enabled a platform user',
  'platform-user.disabled': 'Disabled a platform user',
  'platform-user.role-changed': 'Changed a role',
  'platform-user.password-reset': 'Reset a password',
  'platform-user.password-changed': 'Changed own password',
  'audit.viewed': 'Opened the audit log',
  'plan.listed': 'Listed plans',
  'plan.updated': 'Changed a plan definition',
  'tenant.listed': 'Listed tenants',
  'tenant.viewed': 'Opened a tenant',
  'tenant.created': 'Onboarded a tenant',
  'tenant.plan-changed': 'Changed a tenant’s plan',
  'tenant.limits-changed': 'Changed a tenant’s limits',
  'tenant.suspended': 'Suspended a tenant',
  'tenant.reactivated': 'Reactivated a tenant',
  'tenant.offboarded': 'Offboarded a tenant',
  'tenant.exported': 'Downloaded a tenant’s final export',
  'tenant.deleted': 'Deleted a tenant',
  'demo.listed': 'Listed demos',
  'demo.created': 'Created a demo',
  'demo.extended': 'Extended a demo',
  'demo.credentials-regenerated': 'Made new demo sign-ins',
  'demo.reset': 'Reset a demo',
  'demo.deleted': 'Deleted a demo',
  'demo.purged': 'Removed an expired demo',
  'diagnostics.viewed': 'Viewed the platform diagnostics',
  'tenant.metrics-viewed': 'Viewed a tenant\'s metrics'
};
export const ACTIONS = Object.keys(ACTION_NAMES) as PlatformAuditAction[];

export const JOB_NAMES: Record<JobRunSummary['name'], string> = {
  'membership-lifecycle': 'Membership lifecycle',
  'demo-purge': 'Expired demo removal',
  housekeeping: 'Housekeeping',
  notifications: 'Studio messages'
};

const plural = (count: number, noun: string): string => `${formatNumber(count)} ${noun}${count === 1 ? '' : 's'}`;

/** How long, in its two largest units: "45 seconds", "3 minutes", "2 hours 5 minutes", "4 days 1 hour". */
export function formatDuration(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return hours > 0 ? `${plural(days, 'day')} ${plural(hours, 'hour')}` : plural(days, 'day');
  if (hours > 0) return minutes > 0 ? `${plural(hours, 'hour')} ${plural(minutes, 'minute')}` : plural(hours, 'hour');
  return minutes > 0 ? plural(minutes, 'minute') : plural(totalSeconds, 'second');
}

/** A share as a percentage with one decimal, such as "2.5%". Nothing out of nothing is 0%. */
export const formatShare = (part: number, whole: number): string =>
  `${new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 }).format(whole === 0 ? 0 : (part / whole) * 100)}%`;

/** "maxSeats" as "Max seats". */
const humanize = (key: string): string => {
  const words = key.replace(/([A-Z])/g, ' $1').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * What an event changed, such as "Plan code: GROWTH → STARTER". The log stores an old value as previousPlanCode beside
 * planCode, and all three limits even when one changed. A limit that is not set is the plan's own.
 */
export function describeDetails(details: PlatformAuditEvent['details']): string[] {
  const show = (value: PlatformAuditEvent['details'][string]) => String(value ?? 'not set');
  return Object.entries(details).filter(([key]) => !key.startsWith('previous')).flatMap(([key, value]) => {
    const previousKey = `previous${key.charAt(0).toUpperCase()}${key.slice(1)}`;
    if (!(previousKey in details)) return [`${humanize(key)}: ${show(value)}`];
    return details[previousKey] === value ? [] : [`${humanize(key)}: ${show(details[previousKey])} → ${show(value)}`];
  });
}

/** The address a name suggests: "Lotus Yoga, Pune" becomes lotus-yoga-pune. */
export function slugFrom(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '');
}
