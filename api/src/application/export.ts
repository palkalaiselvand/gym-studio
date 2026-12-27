// A tenant's data as one JSON document, export format version 2 (6.6, #39; docs/tenant-export-format.md): what the
// studio's admin downloads from GET /api/support/export, and what a platform admin downloads, without browsing it,
// while the tenant is offboarding. It is built from every collection the tenant owns (tenantData.exportAll), and
// IN_EXPORT must say what becomes of each one: the type check fails for a collection nobody placed.
import type { Branding } from '../branding.js';
import type { Repositories, TenantCollection, UserAccount } from './persistence.js';
import type { TenantContext } from './tenancy.js';

export const EXPORT_FORMAT = 'gym-studio-tenant-export';
export const EXPORT_FORMAT_VERSION = 2;

/** Where each collection goes in the export, or why it stays out. */
const IN_EXPORT: Record<TenantCollection, { key: string } | { excluded: string }> = {
  members: { key: 'members' },
  locations: { key: 'locations' },
  classes: { key: 'classes' },
  classBookings: { key: 'classBookings' },
  classWaitlist: { key: 'classWaitlist' },
  rooms: { key: 'rooms' },
  instructors: { key: 'instructors' },
  classSubstitutions: { key: 'classSubstitutions' },
  enrollments: { key: 'enrollments' },
  users: { key: 'userAccounts' },
  facilityAssets: { key: 'facilityAssets' },
  maintenanceTickets: { key: 'maintenanceTickets' },
  orientationRequests: { key: 'orientationRequests' },
  maintenanceSchedules: { key: 'maintenanceSchedules' },
  hygieneAreas: { key: 'hygieneAreas' },
  hygieneLogs: { key: 'hygieneLogs' },
  perks: { key: 'perks' },
  loyaltyEntries: { key: 'loyaltyEntries' },
  perkCoupons: { key: 'perkCoupons' },
  referralCodes: { key: 'referralCodes' },
  referrals: { key: 'referrals' },
  recoveryServices: { key: 'recoveryServices' },
  recoveryBookings: { key: 'recoveryBookings' },
  ptCreditEntries: { key: 'ptCreditEntries' },
  ptSessions: { key: 'ptSessions' },
  roamingRules: { key: 'roamingRules' },
  networkVisits: { key: 'networkVisits' },
  networkAgreements: { key: 'networkAgreements' },
  memberPayments: { key: 'memberPayments' },
  notifications: { key: 'notifications' },
  orientationSlots: { key: 'orientationSlots' },
  partnerWaivers: { key: 'partnerWaivers' },
  // Settings become the studio profile, branding, setup progress, offering policy, membership pricing, and waiver;
  // the access-pass signing key and the payment account keys stay out.
  settings: { key: 'settings' },
  sessions: { excluded: 'sessions' },
  invites: { excluded: 'open invitations and their links' },
  accessPasses: { excluded: 'access-pass tokens' },
  walletPasses: { excluded: 'wallet pass codes' }
};

const SETTING_KEYS: Record<string, string> = {
  'studio-profile': 'studioProfile', branding: 'branding', 'setup-progress': 'setupProgress', 'offering-policy': 'offeringPolicy',
  'membership-pricing': 'membershipPricing', waiver: 'waiver'
};

/** A user account without its password hash. */
function userAccount({ id, email, role, memberId, studioId, active, createdAt, locationIds }: UserAccount) {
  return { id, email, role, memberId: memberId ?? null, studioId, active, createdAt, locationIds: locationIds ?? null };
}

export async function tenantExport(ctx: TenantContext, repos: Repositories) {
  const [tenant, dump] = await Promise.all([repos.tenants.findById(ctx.tenantId), repos.tenantData.exportAll(ctx)]);
  const data: Record<string, unknown> = { studioProfile: null, branding: null, setupProgress: null };
  const excluded = ['password hashes', 'the access-pass signing key', 'the payment account keys'];
  for (const [collection, place] of Object.entries(IN_EXPORT) as Array<[TenantCollection, (typeof IN_EXPORT)[TenantCollection]]>) {
    if ('excluded' in place) {
      excluded.push(place.excluded);
    } else if (collection === 'settings') {
      for (const { key, value } of dump.settings as Array<{ key: string; value: unknown }>) {
        if (SETTING_KEYS[key]) data[SETTING_KEYS[key]] = value;
      }
    } else {
      data[place.key] = collection === 'users' ? (dump.users as UserAccount[]).map(userAccount) : dump[collection];
    }
  }
  const { id, slug, name, status, planCode, isDemo, createdAt } = tenant!;
  return {
    format: EXPORT_FORMAT,
    schemaVersion: EXPORT_FORMAT_VERSION,
    generatedAt: new Date().toISOString(),
    applicationVersion: process.env.APP_VERSION || '1.0.0',
    tenant: { id, slug, name, status, planCode, isDemo, createdAt },
    data: data as Record<string, unknown> & { branding: Partial<Branding> | null },
    excluded
  };
}
