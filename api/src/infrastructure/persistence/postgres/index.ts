// PostgreSQL adapter: implements the persistence ports on PostgreSQL through node-postgres (`pg`). It and
// its migrations are the only code that knows SQL or imports the driver.
//
// - Multi-tenant: every tenant-owned row carries tenant_id, a foreign key to the tenants table, and every
//   query filters by the context's tenant. Row-level security is a second layer: every transaction runs as
//   a role that cannot bypass it, with app.tenant_id set to its tenant (see scopeTo and migration 3).
// - Each record is stored whole as JSONB; key columns are generated from it (see migrations.ts).
// - Atomic guarantees (spots, cancellation claims, pass consumption) are single guarded UPDATEs, which
//   PostgreSQL re-checks after taking the row lock, so concurrent requests cannot both succeed.
// - A unit of work is a transaction. Units of work for one tenant are serialized by a transaction-level
//   advisory lock, so they never interleave, even across API processes. A statement outside a unit of work
//   runs in a short transaction of its own.
// - The repositories find the current transaction through AsyncLocalStorage: a unit of work passes the
//   same repository objects to its work, and any repository call made inside the work joins the
//   transaction instead of waiting for it on another connection.
import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import type {
  AccessPassRecord,
  AccessPassRepository,
  ClassBooking,
  ClassBookingRepository,
  ClassRepository,
  ClassSubstitutionRepository,
  ClassWaitlistRepository,
  EnrollmentRecord,
  EnrollmentRepository,
  FacilityAssetRepository,
  InstructorRepository,
  MaintenanceTicketRepository,
  MemberRepository,
  MemberRecordRepository,
  OrientationRequestRepository,
  RecordRepository,
  Persistence,
  Repositories,
  RoomRepository,
  SessionRecord,
  SessionRepository,
  LocationRecord,
  LocationRepository,
  StoredPaymentGateway,
  StoredWaiver,
  StudioProfile,
  TenantInviteRecord,
  TenantInviteRepository,
  TenantRecord,
  TenantDataRepository,
  TenantRepository,
  TenantSettingsRepository,
  UnitOfWork,
  UserAccount,
  UserRepository
} from '../../../application/persistence.js';
import { DuplicateKeyError, reservationKey, RoomConflictError, TENANT_COLLECTIONS, type TenantCollection, type TenantDataDump, type TenantDomainRecord, type TenantDomainRepository } from '../../../application/persistence.js';
import type { JobRunRepository, JobStatus, MetricsRepository, RateLimitRepository } from '../../../application/operations.js';
import type { TenantContext } from '../../../application/tenancy.js';
import type {
  ClassWaitlistEntry,
  FacilityAsset,
  MaintenanceTicket,
  MembershipPricingUpdate,
  OfferingPolicy,
  OrientationRequest,
  SetupProgress
} from '../../../types.js';
import { APP_ROLE, MIGRATIONS } from './migrations.js';
import { planRepository, tenantUsageRepository } from './plans.js';
import { platformAuditRepository, platformSessionRepository, platformUserRepository } from './platform.js';
import { json, record, records, type Queryable } from './queries.js';
import { log } from '../../../logger.js';

export interface PostgresOptions {
  /** A postgres:// URL. */
  connectionString: string;
  /** The schema that holds the tables (created when missing). `public` unless a deployment or test needs another. */
  schema: string;
  /** Most connections the pool opens. Default 10. */
  maxConnections?: number;
}

/** The unit of work in progress in the current async context. */
interface Transaction {
  client: pg.PoolClient;
  /** Null for the platform's own units of work. */
  tenantId: string | null;
}

// Keys of the transaction-level advisory locks (first half of the two-key form; the second is a hash).
const MIGRATION_LOCK = 61_001;
const UNIT_OF_WORK_LOCK = 61_002;

async function count(db: Queryable, table: string): Promise<number> {
  const result = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table} WHERE tenant_id = $1`, []);
  return result.rows[0].count;
}

/** True when the statement changed at least one row. */
async function changed(db: Queryable, sql: string, params: unknown[]): Promise<boolean> {
  const result = await db.query(sql, params);
  return Number(result.rowCount) > 0;
}

/** The statements every table keyed by (tenant_id, id) shares. */
function statements(table: string) {
  return {
    list: `SELECT data FROM ${table} WHERE tenant_id = $1`,
    byId: `SELECT data FROM ${table} WHERE tenant_id = $1 AND id = $2`,
    insert: `INSERT INTO ${table} (tenant_id, data) VALUES ($1, $2::jsonb)`,
    // One statement, so a batch is stored whole or not at all.
    insertMany: `INSERT INTO ${table} (tenant_id, data) SELECT $1::uuid, value FROM jsonb_array_elements($2::jsonb)`,
    replace: `UPDATE ${table} SET data = $3::jsonb WHERE tenant_id = $1 AND id = $2`,
    merge: `UPDATE ${table} SET data = data || $3::jsonb WHERE tenant_id = $1 AND id = $2`,
    delete: `DELETE FROM ${table} WHERE tenant_id = $1 AND id = $2`,
    deleteAll: `DELETE FROM ${table} WHERE tenant_id = $1`
  };
}

/**
 * Runs statements for one tenant. `$1` is always the tenant id, put before the caller's parameters, so every
 * statement filters by the tenant itself (the first isolation layer); row-level security is the second.
 */
export type TenantScope = (ctx: TenantContext) => Queryable;

function tenantRepository(db: Queryable): TenantRepository {
  return {
    list: () => records<TenantRecord>(db, 'SELECT data FROM tenants', []),
    findById: (id) => record<TenantRecord>(db, 'SELECT data FROM tenants WHERE id = $1', [id]),
    findBySlug: (slug) => record<TenantRecord>(db, 'SELECT data FROM tenants WHERE slug = $1', [slug]),
    async insert(tenant) { await db.query('INSERT INTO tenants (data) VALUES ($1::jsonb)', [json(tenant)]); },
    async update(id, changes) { await db.query('UPDATE tenants SET data = data || $2::jsonb WHERE id = $1', [id, json(changes)]); },
    async delete(id) { await db.query('DELETE FROM tenants WHERE id = $1', [id]); }
  };
}

/** Every tenant-owned table, each before the tables it references, so deleting in this order never breaks a reference. */
export const TENANT_TABLES_IN_DELETE_ORDER = [
  'tenant_sessions', 'tenant_invites', 'access_passes', 'member_payments', 'notifications', 'partner_waivers', 'orientation_slots', 'wallet_passes', 'roaming_rules', 'network_visits', 'network_agreements', 'recovery_bookings', 'recovery_services', 'pt_credit_entries', 'pt_sessions', 'loyalty_entries', 'perk_coupons', 'perks', 'referral_codes', 'referrals', 'class_bookings', 'class_waitlist', 'class_substitutions', 'enrollments',
  'orientation_requests', 'maintenance_tickets', 'maintenance_schedules', 'facility_assets', 'hygiene_logs', 'hygiene_areas', 'classes', 'rooms', 'instructors', 'tenant_users', 'members',
  'locations', 'tenant_settings'
];

/** Each tenant collection's table. */
export const COLLECTION_TABLES: Record<TenantCollection, string> = {
  members: 'members', locations: 'locations', classes: 'classes', classBookings: 'class_bookings', classWaitlist: 'class_waitlist',
  rooms: 'rooms', instructors: 'instructors', classSubstitutions: 'class_substitutions', enrollments: 'enrollments', users: 'tenant_users',
  sessions: 'tenant_sessions', invites: 'tenant_invites', settings: 'tenant_settings', accessPasses: 'access_passes',
  facilityAssets: 'facility_assets', maintenanceTickets: 'maintenance_tickets', orientationRequests: 'orientation_requests',
  maintenanceSchedules: 'maintenance_schedules', hygieneAreas: 'hygiene_areas', hygieneLogs: 'hygiene_logs', perks: 'perks',
  loyaltyEntries: 'loyalty_entries', perkCoupons: 'perk_coupons', referralCodes: 'referral_codes', referrals: 'referrals',
  recoveryServices: 'recovery_services', recoveryBookings: 'recovery_bookings', ptCreditEntries: 'pt_credit_entries', ptSessions: 'pt_sessions',
  roamingRules: 'roaming_rules', networkVisits: 'network_visits', networkAgreements: 'network_agreements', memberPayments: 'member_payments',
  notifications: 'notifications', orientationSlots: 'orientation_slots', partnerWaivers: 'partner_waivers', walletPasses: 'wallet_passes'
};

function tenantDataRepository(on: TenantScope): TenantDataRepository {
  return {
    async exportAll(ctx) {
      const dump = {} as TenantDataDump;
      for (const collection of TENANT_COLLECTIONS) {
        const table = COLLECTION_TABLES[collection];
        dump[collection] = collection === 'settings'
          ? (await on(ctx).query(`SELECT key, value FROM ${table} WHERE tenant_id = $1 ORDER BY key`, [])).rows
          : await records(on(ctx), `SELECT data FROM ${table} WHERE tenant_id = $1`, []);
      }
      return dump;
    },
    async deleteAll(ctx) {
      for (const table of TENANT_TABLES_IN_DELETE_ORDER) await on(ctx).query(`DELETE FROM ${table} WHERE tenant_id = $1`, []);
    }
  };
}

function memberRepository(on: TenantScope): MemberRepository {
  const sql = statements('members');
  return {
    list: (ctx) => records(on(ctx), sql.list, []),
    findById: (ctx, id) => record(on(ctx), sql.byId, [id]),
    findByIds: (ctx, ids) => records(on(ctx), 'SELECT data FROM members WHERE tenant_id = $1 AND id = ANY($2::text[])', [[...ids]]),
    count: (ctx) => count(on(ctx), 'members'),
    async insert(ctx, member) { await on(ctx).query(sql.insert, [json(member)]); },
    async insertMany(ctx, members) { await on(ctx).query(sql.insertMany, [json(members)]); },
    async save(ctx, member) { await on(ctx).query(sql.replace, [member.id, json(member)]); },
    delete: (ctx, id) => changed(on(ctx), sql.delete, [id]),
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function locationRepository(on: TenantScope): LocationRepository {
  const sql = statements('locations');
  return {
    list: (ctx) => records<LocationRecord>(on(ctx), `${sql.list} ORDER BY data->>'createdAt', id`, []),
    count: (ctx) => count(on(ctx), 'locations'),
    async insert(ctx, location) { await on(ctx).query(sql.insert, [json(location)]); },
    async save(ctx, location) { await on(ctx).query(sql.replace, [location.id, json(location)]); },
    // The foreign keys from classes, assets, and tickets refuse it while any of them names a location.
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function classRepository(on: TenantScope): ClassRepository {
  const sql = statements('classes');
  return {
    list(ctx, filter) {
      const category = filter?.category;
      return category
        ? records(on(ctx), `${sql.list} AND data->>'category' = $2`, [category])
        : records(on(ctx), sql.list, []);
    },
    findById: (ctx, id) => record(on(ctx), sql.byId, [id]),
    reserveSpot: (ctx, id) => changed(on(ctx),
      `UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb((data->>'spotsLeft')::numeric - 1))
       WHERE tenant_id = $1 AND id = $2 AND (data->>'spotsLeft')::numeric > 0 AND NOT data ? 'cancelledAt'`,
      [id]),
    releaseSpot: (ctx, id) => changed(on(ctx),
      `UPDATE classes SET data = jsonb_set(data, '{spotsLeft}', to_jsonb((data->>'spotsLeft')::numeric + 1))
       WHERE tenant_id = $1 AND id = $2 AND (data->>'spotsLeft')::numeric < (data->>'capacity')::numeric`,
      [id]),
    count: (ctx) => count(on(ctx), 'classes'),
    async insertMany(ctx, classes) { await on(ctx).query(sql.insertMany, [json(classes)]); },
    async save(ctx, cls) { await on(ctx).query(sql.replace, [cls.id, json(cls)]); },
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function roomRepository(on: TenantScope): RoomRepository {
  const sql = statements('rooms');
  return {
    list: (ctx) => records(on(ctx), sql.list, []),
    findById: (ctx, id) => record(on(ctx), sql.byId, [id]),
    async insertMany(ctx, rooms) { await on(ctx).query(sql.insertMany, [json(rooms)]); },
    async save(ctx, room) { await on(ctx).query(sql.replace, [room.id, json(room)]); },
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function instructorRepository(on: TenantScope): InstructorRepository {
  const sql = statements('instructors');
  return {
    list: (ctx) => records(on(ctx), sql.list, []),
    findById: (ctx, id) => record(on(ctx), sql.byId, [id]),
    async insertMany(ctx, instructors) { await on(ctx).query(sql.insertMany, [json(instructors)]); },
    async save(ctx, instructor) { await on(ctx).query(sql.replace, [instructor.id, json(instructor)]); },
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function classSubstitutionRepository(on: TenantScope): ClassSubstitutionRepository {
  const sql = statements('class_substitutions');
  return {
    list: (ctx) => records(on(ctx), sql.list, []),
    findById: (ctx, id) => record(on(ctx), sql.byId, [id]),
    async insert(ctx, substitution) { await on(ctx).query(sql.insert, [json(substitution)]); },
    async save(ctx, substitution) { await on(ctx).query(sql.replace, [substitution.id, json(substitution)]); },
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function classBookingRepository(on: TenantScope): ClassBookingRepository {
  const sql = statements('class_bookings');
  return {
    list: (ctx) => records(on(ctx), sql.list, []),
    listForMember: (ctx, memberId) => records(on(ctx), `${sql.list} AND member_id = $2`, [memberId]),
    findForMember: (ctx, memberId, classId) =>
      record<ClassBooking>(on(ctx), `${sql.list} AND booking_key = $2`, [reservationKey(memberId, classId)]),
    count: (ctx) => count(on(ctx), 'class_bookings'),
    async insert(ctx, booking) { await on(ctx).query(sql.insert, [json(booking)]); },
    async delete(ctx, id) { await on(ctx).query(sql.delete, [id]); },
    claimCancellation: (ctx, id) => changed(on(ctx),
      `UPDATE class_bookings SET data = jsonb_set(data, '{cancellationStarted}', 'true')
       WHERE tenant_id = $1 AND id = $2 AND data @> '{"cancellationStarted": false}'`,
      [id]),
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function classWaitlistRepository(on: TenantScope): ClassWaitlistRepository {
  const sql = statements('class_waitlist');
  const waiting = `${sql.list} AND data->>'status' = 'waiting'`;
  return {
    list: (ctx) => records(on(ctx), sql.list, []),
    listWaiting: (ctx, classId) =>
      records(on(ctx), `${waiting} AND class_id = $2 ORDER BY (data->>'createdAt')::timestamptz`, [classId]),
    listWaitingForMember: (ctx, memberId) => records(on(ctx), `${waiting} AND member_id = $2`, [memberId]),
    findForMember: (ctx, memberId, classId) =>
      record<ClassWaitlistEntry>(on(ctx),
        `${sql.list} AND member_id = $2 AND class_id = $3
         ORDER BY data->>'status' = 'waiting' DESC, (data->>'createdAt')::timestamptz DESC LIMIT 1`,
        [memberId, classId]),
    count: (ctx) => count(on(ctx), 'class_waitlist'),
    async insert(ctx, entry) { await on(ctx).query(sql.insert, [json(entry)]); },
    async markCancelled(ctx, id, cancelledAt) {
      await on(ctx).query(sql.merge, [id, json({ status: 'cancelled', cancelledAt })]);
    },
    async markPromoted(ctx, id, promotedAt) {
      await on(ctx).query(sql.merge, [id, json({ status: 'promoted', position: 0, promotedAt })]);
    },
    async setPosition(ctx, id, position) { await on(ctx).query(sql.merge, [id, json({ position })]); },
    async deleteForMember(ctx, memberId) { await on(ctx).query('DELETE FROM class_waitlist WHERE tenant_id = $1 AND member_id = $2', [memberId]); },
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function enrollmentRepository(on: TenantScope): EnrollmentRepository {
  const sql = statements('enrollments');
  return {
    list: (ctx) => records(on(ctx), sql.list, []),
    findByMember: (ctx, memberId) => record<EnrollmentRecord>(on(ctx), `${sql.list} AND member_id = $2`, [memberId]),
    count: (ctx) => count(on(ctx), 'enrollments'),
    async insert(ctx, enrollment) { await on(ctx).query(sql.insert, [json(enrollment)]); },
    async save(ctx, enrollment) { await on(ctx).query(sql.replace, [enrollment.id, json(enrollment)]); },
    async delete(ctx, id) { await on(ctx).query(sql.delete, [id]); },
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function userRepository(on: TenantScope): UserRepository {
  const sql = statements('tenant_users');
  const active = `AND data @> '{"active": true}'`;
  return {
    list: (ctx) => records(on(ctx), sql.list, []),
    listByRoles: (ctx, roles) => records(on(ctx), `${sql.list} AND data->>'role' = ANY($2::text[])`, [[...roles]]),
    findById: (ctx, id) => record(on(ctx), sql.byId, [id]),
    findActiveById: (ctx, id) => record(on(ctx), `${sql.byId} ${active}`, [id]),
    findByEmail: (ctx, email) => record<UserAccount>(on(ctx), `${sql.list} AND email = $2`, [email]),
    findActiveByEmail: (ctx, email) => record<UserAccount>(on(ctx), `${sql.list} AND email = $2 ${active}`, [email]),
    findByMemberId: (ctx, memberId) => record<UserAccount>(on(ctx), `${sql.list} AND member_id = $2 LIMIT 1`, [memberId]),
    count: (ctx) => count(on(ctx), 'tenant_users'),
    async insert(ctx, user) { await on(ctx).query(sql.insert, [json(user)]); },
    async save(ctx, user) { await on(ctx).query(sql.replace, [user.id, json(user)]); },
    async delete(ctx, id) { await on(ctx).query(sql.delete, [id]); }
  };
}

function sessionRepository(on: TenantScope): SessionRepository {
  return {
    async insert(ctx, session) {
      await on(ctx).query('INSERT INTO tenant_sessions (tenant_id, data) VALUES ($1, $2::jsonb)', [json(session)]);
    },
    findByTokenHash: (ctx, tokenHash) =>
      record<SessionRecord>(on(ctx), 'SELECT data FROM tenant_sessions WHERE tenant_id = $1 AND token_hash = $2', [tokenHash]),
    async deleteByTokenHash(ctx, tokenHash) {
      await on(ctx).query('DELETE FROM tenant_sessions WHERE tenant_id = $1 AND token_hash = $2', [tokenHash]);
    },
    async deleteForUser(ctx, userId) {
      await on(ctx).query('DELETE FROM tenant_sessions WHERE tenant_id = $1 AND user_id = $2', [userId]);
    },
    async deleteAll(ctx) {
      await on(ctx).query('DELETE FROM tenant_sessions WHERE tenant_id = $1', []);
    },
    async deleteExpiredForUser(ctx, userId, now) {
      await on(ctx).query(
        `DELETE FROM tenant_sessions
         WHERE tenant_id = $1 AND user_id = $2 AND (data->>'expiresAt')::timestamptz < $3::timestamptz`,
        [userId, now]
      );
    }
  };
}

const BRANDING_KEY = 'branding';
const ACCESS_PASS_KEY = 'access-pass-signing-key';
const STUDIO_PROFILE_KEY = 'studio-profile';
const SETUP_PROGRESS_KEY = 'setup-progress';
const OFFERING_POLICY_KEY = 'offering-policy';
const MEMBERSHIP_PRICING_KEY = 'membership-pricing';
const WAIVER_KEY = 'waiver';
const PAYMENT_GATEWAY_KEY = 'payment-gateway';

async function value(db: Queryable, sql: string, params: unknown[]): Promise<any> {
  const result = await db.query<{ value: unknown }>(sql, params);
  return result.rows[0]?.value ?? null;
}

function settingsRepository(on: TenantScope): TenantSettingsRepository {
  const get = 'SELECT value FROM tenant_settings WHERE tenant_id = $1 AND key = $2';
  const upsert = `INSERT INTO tenant_settings (tenant_id, key, value) VALUES ($1, $2, $3::jsonb)
                  ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value`;
  return {
    getBranding: (ctx) => value(on(ctx), get, [BRANDING_KEY]),
    async saveBranding(ctx, branding) { await on(ctx).query(upsert, [BRANDING_KEY, json(branding)]); },
    getAccessPassKey: (ctx) => value(on(ctx), get, [ACCESS_PASS_KEY]),
    async insertAccessPassKey(ctx, key) {
      await on(ctx).query('INSERT INTO tenant_settings (tenant_id, key, value) VALUES ($1, $2, $3::jsonb)', [ACCESS_PASS_KEY, json(key)]);
    },
    async deleteAccessPassKey(ctx) {
      await on(ctx).query('DELETE FROM tenant_settings WHERE tenant_id = $1 AND key = $2', [ACCESS_PASS_KEY]);
    },
    getStudioProfile: (ctx) => value(on(ctx), get, [STUDIO_PROFILE_KEY]) as Promise<StudioProfile | null>,
    async saveStudioProfile(ctx, profile) { await on(ctx).query(upsert, [STUDIO_PROFILE_KEY, json(profile)]); },
    getSetupProgress: (ctx) => value(on(ctx), get, [SETUP_PROGRESS_KEY]) as Promise<SetupProgress | null>,
    async saveSetupProgress(ctx, progress) { await on(ctx).query(upsert, [SETUP_PROGRESS_KEY, json(progress)]); },
    getOfferingPolicy: (ctx) => value(on(ctx), get, [OFFERING_POLICY_KEY]) as Promise<OfferingPolicy | null>,
    async saveOfferingPolicy(ctx, policy) { await on(ctx).query(upsert, [OFFERING_POLICY_KEY, json(policy)]); },
    getMembershipPricing: (ctx) => value(on(ctx), get, [MEMBERSHIP_PRICING_KEY]) as Promise<MembershipPricingUpdate | null>,
    async saveMembershipPricing(ctx, pricing) { await on(ctx).query(upsert, [MEMBERSHIP_PRICING_KEY, json(pricing)]); },
    getWaiver: (ctx) => value(on(ctx), get, [WAIVER_KEY]) as Promise<StoredWaiver | null>,
    async saveWaiver(ctx, waiver) { await on(ctx).query(upsert, [WAIVER_KEY, json(waiver)]); },
    getPaymentGateway: (ctx) => value(on(ctx), get, [PAYMENT_GATEWAY_KEY]) as Promise<StoredPaymentGateway | null>,
    async savePaymentGateway(ctx, gateway) { await on(ctx).query(upsert, [PAYMENT_GATEWAY_KEY, json(gateway)]); },
    async deletePaymentGateway(ctx) {
      await on(ctx).query('DELETE FROM tenant_settings WHERE tenant_id = $1 AND key = $2', [PAYMENT_GATEWAY_KEY]);
    }
  };
}

/** Open: not used, and not expired at the timestamp in the statement's last parameter. */
const OPEN_INVITE = (now: string) => `data->>'usedAt' IS NULL AND (data->>'expiresAt')::timestamptz > ${now}::timestamptz`;

function inviteRepository(on: TenantScope): TenantInviteRepository {
  const sql = statements('tenant_invites');
  return {
    async insert(ctx, invite) { await on(ctx).query(sql.insert, [json(invite)]); },
    findByTokenHash: (ctx, tokenHash) =>
      record<TenantInviteRecord>(on(ctx), `${sql.list} AND token_hash = $2`, [tokenHash]),
    listOpen: (ctx, now) =>
      records<TenantInviteRecord>(on(ctx), `${sql.list} AND ${OPEN_INVITE('$2')} ORDER BY data->>'createdAt', id`, [now]),
    async claim(ctx, id, now) {
      const result = await on(ctx).query(
        // `now` twice: one parameter has one type, and the stored text must stay exactly as given.
        `UPDATE tenant_invites SET data = data || jsonb_build_object('usedAt', $3::text)
         WHERE tenant_id = $1 AND id = $2 AND ${OPEN_INVITE('$4')}`, [id, now, now]);
      return result.rowCount === 1;
    },
    async delete(ctx, id) { await on(ctx).query(sql.delete, [id]); }
  };
}

function rateLimitRepository(db: Queryable): RateLimitRepository {
  return {
    async hit(key, windowStart) {
      // One statement, so concurrent requests on any instance each count once.
      const result = await db.query<{ count: number }>(
        `INSERT INTO rate_limit_counters (key, window_start, count) VALUES ($1, $2, 1)
         ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limit_counters.count + 1 RETURNING count`, [key, windowStart]);
      return result.rows[0].count;
    },
    async count(key, windowStart) {
      const result = await db.query<{ count: number }>('SELECT count FROM rate_limit_counters WHERE key = $1 AND window_start = $2', [key, windowStart]);
      return result.rows[0]?.count ?? 0;
    },
    async clear(key) { await db.query('DELETE FROM rate_limit_counters WHERE key = $1', [key]); },
    async deleteBefore(time) { await db.query('DELETE FROM rate_limit_counters WHERE window_start < $1', [time]); }
  };
}

function domainRepository(db: Queryable): TenantDomainRepository {
  return {
    listForTenant: (tenantId) => records<TenantDomainRecord>(db, 'SELECT data FROM tenant_domains WHERE tenant = $1 ORDER BY data->>\'createdAt\', domain', [tenantId]),
    findByDomain: (domain) => record<TenantDomainRecord>(db, 'SELECT data FROM tenant_domains WHERE domain = $1', [domain]),
    async insert(row) { await db.query('INSERT INTO tenant_domains (data) VALUES ($1::jsonb)', [json(row)]); },
    async save(row) { await db.query('UPDATE tenant_domains SET data = $2::jsonb WHERE domain = $1', [row.domain, json(row)]); },
    async delete(domain) { await db.query('DELETE FROM tenant_domains WHERE domain = $1', [domain]); }
  };
}

function metricsRepository(db: Queryable): MetricsRepository {
  return {
    async recordRequest(tenantId, hour, isError) {
      const errors = isError ? 1 : 0;
      await db.query(
        `INSERT INTO tenant_request_metrics (tenant, hour, requests, errors) VALUES ($1, $2, 1, $3)
         ON CONFLICT (tenant, hour) DO UPDATE SET requests = tenant_request_metrics.requests + 1, errors = tenant_request_metrics.errors + $3`,
        [tenantId, hour, errors]);
    },
    async listForTenant(tenantId, since) {
      const result = await db.query<{ hour: Date; requests: number; errors: number }>(
        'SELECT hour, requests, errors FROM tenant_request_metrics WHERE tenant = $1 AND hour >= $2 ORDER BY hour', [tenantId, since]);
      return result.rows.map((row) => ({ tenantId, hour: row.hour.toISOString(), requests: row.requests, errors: row.errors }));
    },
    async deleteBefore(hour) { await db.query('DELETE FROM tenant_request_metrics WHERE hour < $1', [hour]); },
    async deleteForTenant(tenantId) { await db.query('DELETE FROM tenant_request_metrics WHERE tenant = $1', [tenantId]); }
  };
}

function jobRunRepository(db: Queryable): JobRunRepository {
  return {
    async record(run) {
      // The last success stays when this run failed: NULLIF turns the new row's JSON null back into "no value".
      await db.query(
        `INSERT INTO job_runs (data) VALUES (jsonb_build_object('name', $1::text, 'lastRun', $2::jsonb, 'lastSucceededAt', $3::text))
         ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data || jsonb_build_object('lastSucceededAt',
           COALESCE(NULLIF(EXCLUDED.data->'lastSucceededAt', 'null'::jsonb), job_runs.data->'lastSucceededAt'))`,
        [run.name, json(run), run.outcome === 'succeeded' ? run.finishedAt : null]);
    },
    list: () => records<JobStatus>(db, 'SELECT data FROM job_runs ORDER BY name', [])
  };
}

function accessPassRepository(on: TenantScope): AccessPassRepository {
  const unconsumed = `tenant_id = $1 AND member_id = $2 AND data->>'tokenHash' = $3 AND data @> '{"consumed": false}'`;
  return {
    count: (ctx) => count(on(ctx), 'access_passes'),
    async issue(ctx, { memberId, tokenHash, expiresAt }) {
      const pass: AccessPassRecord = { memberId, tokenHash, expiresAt, consumed: false };
      await on(ctx).query(
        `INSERT INTO access_passes (tenant_id, data) VALUES ($1, $2::jsonb)
         ON CONFLICT (tenant_id, member_id) DO UPDATE SET data = EXCLUDED.data`,
        [json(pass)]
      );
    },
    findUnconsumed: (ctx, memberId, tokenHash) =>
      record<AccessPassRecord>(on(ctx), `SELECT data FROM access_passes WHERE ${unconsumed}`, [memberId, tokenHash]),
    consume: (ctx, memberId, tokenHash) =>
      changed(on(ctx), `UPDATE access_passes SET data = jsonb_set(data, '{consumed}', 'true') WHERE ${unconsumed}`, [memberId, tokenHash]),
    async deleteForMember(ctx, memberId) { await on(ctx).query('DELETE FROM access_passes WHERE tenant_id = $1 AND member_id = $2', [memberId]); },
    async deleteAll(ctx) { await on(ctx).query('DELETE FROM access_passes WHERE tenant_id = $1', []); }
  };
}

function facilityAssetRepository(on: TenantScope): FacilityAssetRepository {
  const sql = statements('facility_assets');
  return {
    list: (ctx) => records<FacilityAsset>(on(ctx), sql.list, []),
    findById: (ctx, id) => record<FacilityAsset>(on(ctx), sql.byId, [id]),
    count: (ctx) => count(on(ctx), 'facility_assets'),
    async insertMany(ctx, assets) { await on(ctx).query(sql.insertMany, [json(assets)]); },
    async setStatus(ctx, id, status, updatedAt) { await on(ctx).query(sql.merge, [id, json({ status, updatedAt })]); },
    async save(ctx, asset) { await on(ctx).query(sql.replace, [asset.id, json(asset)]); },
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

function maintenanceTicketRepository(on: TenantScope): MaintenanceTicketRepository {
  const sql = statements('maintenance_tickets');
  return {
    list: (ctx) => records<MaintenanceTicket>(on(ctx), sql.list, []),
    findById: (ctx, id) => record<MaintenanceTicket>(on(ctx), sql.byId, [id]),
    count: (ctx) => count(on(ctx), 'maintenance_tickets'),
    async insert(ctx, ticket) { await on(ctx).query(sql.insert, [json(ticket)]); },
    async insertMany(ctx, tickets) { await on(ctx).query(sql.insertMany, [json(tickets)]); },
    async update(ctx, id, changes) { await on(ctx).query(sql.merge, [id, json(changes)]); },
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

/** A kind of record that needs only list, find, insert, save, and delete; the table's keys check its references. */
function recordRepository<T extends { id: string }>(on: TenantScope, table: string): RecordRepository<T> {
  const sql = statements(table);
  return {
    list: (ctx) => records<T>(on(ctx), sql.list, []),
    findById: (ctx, id) => record<T>(on(ctx), sql.byId, [id]),
    async insert(ctx, row) { await on(ctx).query(sql.insert, [json(row)]); },
    async save(ctx, row) { await on(ctx).query(sql.replace, [row.id, json(row)]); },
    delete: (ctx, id) => changed(on(ctx), sql.delete, [id]),
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

/** Records of one member each; the table has a member_id column. */
function memberRecordRepository<T extends { id: string; memberId: string }>(on: TenantScope, table: string): MemberRecordRepository<T> {
  return {
    ...recordRepository<T>(on, table),
    listForMember: (ctx, memberId) => records<T>(on(ctx), `SELECT data FROM ${table} WHERE tenant_id = $1 AND member_id = $2`, [memberId]),
    async deleteForMember(ctx, memberId) { await on(ctx).query(`DELETE FROM ${table} WHERE tenant_id = $1 AND member_id = $2`, [memberId]); }
  };
}

function orientationRequestRepository(on: TenantScope): OrientationRequestRepository {
  const sql = statements('orientation_requests');
  const pending = `AND data->>'status' = 'pending'`;
  return {
    list: (ctx) => records<OrientationRequest>(on(ctx), sql.list, []),
    listForMember: (ctx, memberId) => records<OrientationRequest>(on(ctx), `${sql.list} AND member_id = $2`, [memberId]),
    findPendingForMember: (ctx, memberId) =>
      record<OrientationRequest>(on(ctx), `${sql.list} AND member_id = $2 ${pending} LIMIT 1`, [memberId]),
    findPending: (ctx, id, memberId) =>
      record<OrientationRequest>(on(ctx), `${sql.byId} ${pending} AND ($3::text IS NULL OR member_id = $3)`, [id, memberId ?? null]),
    async insert(ctx, request) { await on(ctx).query(sql.insert, [json(request)]); },
    async save(ctx, request) { await on(ctx).query(sql.replace, [request.id, json(request)]); },
    async deleteForMember(ctx, memberId) {
      await on(ctx).query('DELETE FROM orientation_requests WHERE tenant_id = $1 AND member_id = $2', [memberId]);
    },
    async deleteAll(ctx) { await on(ctx).query(sql.deleteAll, []); }
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The statements that open every runtime transaction: switch to the role row-level security binds, and name
 * the tenant whose rows the transaction may see. SET LOCAL lasts until the transaction ends, so neither
 * lingers on the pooled connection. Without a tenant (platform repositories), no tenant row is visible.
 */
function scopeTo(tenantId: string | null): string {
  if (tenantId === null) return `BEGIN; SET LOCAL ROLE ${APP_ROLE}`;
  // SET takes no parameters, so the id goes into the SQL text: only a UUID is accepted.
  if (!UUID.test(tenantId)) throw new Error(`Tenant id must be a uuid: ${tenantId}`);
  return `BEGIN; SET LOCAL ROLE ${APP_ROLE}; SET LOCAL app.tenant_id = '${tenantId}'`;
}

const UNIQUE_VIOLATION = '23505';
const EXCLUSION_VIOLATION = '23P01';

/** Turns the driver's unique and exclusion violations into the ports' errors; every other error stays as it is. */
function portError(error: unknown): unknown {
  if (!(error instanceof pg.DatabaseError)) return error;
  if (error.code === UNIQUE_VIOLATION) {
    return new DuplicateKeyError(`Another record has the same key (unique constraint ${error.constraint})`, { cause: error });
  }
  if (error.code === EXCLUSION_VIOLATION) {
    return new RoomConflictError(`Another class uses the room at the same time (constraint ${error.constraint})`, { cause: error });
  }
  return error;
}

/** The repositories. Inside a unit of work they use its transaction and serve only its tenant. */
function createRepositories(pool: pg.Pool, transactions: AsyncLocalStorage<Transaction>): Repositories {
  async function run(tenantId: string | null, sql: string, params: unknown[]): Promise<pg.QueryResult> {
    const transaction = transactions.getStore();
    if (transaction) {
      if (tenantId !== null && tenantId !== transaction.tenantId) {
        throw new Error(`This unit of work belongs to ${transaction.tenantId === null ? 'the platform' : `tenant ${transaction.tenantId}`}; tenant ${tenantId} cannot use it`);
      }
      return transaction.client.query(sql, params);
    }
    // Outside a unit of work each statement runs in a short transaction of its own, scoped to its tenant.
    return inTransaction(pool, scopeTo(tenantId), (client) => client.query(sql, params));
  }
  const query = (tenantId: string | null, sql: string, params: unknown[]) =>
    run(tenantId, sql, params).catch((error: unknown) => { throw portError(error); });
  const platform: Queryable = { query: (sql, params = []) => query(null, sql, params) };
  const on: TenantScope = (ctx) => ({ query: (sql, params = []) => query(ctx.tenantId, sql, [ctx.tenantId, ...params]) });
  return {
    tenants: tenantRepository(platform),
    tenantData: tenantDataRepository(on),
    plans: planRepository(platform),
    jobRuns: jobRunRepository(platform),
    rateLimits: rateLimitRepository(platform),
    metrics: metricsRepository(platform),
    domains: domainRepository(platform),
    usage: tenantUsageRepository(on),
    platformUsers: platformUserRepository(platform),
    platformSessions: platformSessionRepository(platform),
    platformAudit: platformAuditRepository(platform),
    members: memberRepository(on),
    locations: locationRepository(on),
    classes: classRepository(on),
    classBookings: classBookingRepository(on),
    classWaitlist: classWaitlistRepository(on),
    rooms: roomRepository(on),
    instructors: instructorRepository(on),
    classSubstitutions: classSubstitutionRepository(on),
    enrollments: enrollmentRepository(on),
    users: userRepository(on),
    sessions: sessionRepository(on),
    invites: inviteRepository(on),
    settings: settingsRepository(on),
    accessPasses: accessPassRepository(on),
    facilityAssets: facilityAssetRepository(on),
    maintenanceTickets: maintenanceTicketRepository(on),
    orientationRequests: orientationRequestRepository(on),
    maintenanceSchedules: recordRepository(on, 'maintenance_schedules'),
    hygieneAreas: recordRepository(on, 'hygiene_areas'),
    hygieneLogs: recordRepository(on, 'hygiene_logs'),
    perks: recordRepository(on, 'perks'),
    loyaltyEntries: memberRecordRepository(on, 'loyalty_entries'),
    perkCoupons: memberRecordRepository(on, 'perk_coupons'),
    referralCodes: memberRecordRepository(on, 'referral_codes'),
    referrals: recordRepository(on, 'referrals'),
    recoveryServices: recordRepository(on, 'recovery_services'),
    recoveryBookings: memberRecordRepository(on, 'recovery_bookings'),
    ptCreditEntries: memberRecordRepository(on, 'pt_credit_entries'),
    ptSessions: memberRecordRepository(on, 'pt_sessions'),
    roamingRules: recordRepository(on, 'roaming_rules'),
    networkVisits: recordRepository(on, 'network_visits'),
    networkAgreements: recordRepository(on, 'network_agreements'),
    memberPayments: recordRepository(on, 'member_payments'),
    notifications: recordRepository(on, 'notifications'),
    orientationSlots: recordRepository(on, 'orientation_slots'),
    partnerWaivers: recordRepository(on, 'partner_waivers'),
    walletPasses: memberRecordRepository(on, 'wallet_passes')
  };
}

/**
 * Runs `work` in a transaction on one pooled connection: committed when it succeeds, rolled back when it
 * fails. `begin` opens it (BEGIN, plus the runtime's role and tenant; see scopeTo).
 */
async function inTransaction<T>(pool: pg.Pool, begin: string, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(begin);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function transactionalUnitOfWork(pool: pg.Pool, transactions: AsyncLocalStorage<Transaction>, repositories: Repositories): UnitOfWork {
  /** `tenantId` is null for the platform's own units of work, which are serialized among themselves. */
  async function run<T>(tenantId: string | null, work: () => Promise<T>): Promise<T> {
    // It would wait for its own lock forever.
    if (transactions.getStore()) throw new Error('A unit of work cannot start inside another one');
    return inTransaction(pool, scopeTo(tenantId), async (client) => {
      // Held until the transaction ends: the tenant's next unit of work waits here. The schema is part
      // of the key, so deployments (or tests) sharing a database with different schemas do not wait.
      await client.query("SELECT pg_advisory_xact_lock($1, hashtext(current_schema() || ':' || $2))", [UNIT_OF_WORK_LOCK, tenantId ?? 'platform']);
      return transactions.run({ client, tenantId }, work);
    });
  }
  return {
    run: (ctx, work) => run(ctx.tenantId, () => work(repositories)),
    runPlatform: (work) => run(null, () => work(repositories))
  };
}

/** Applies the pending migrations in one transaction, one process at a time, as the connecting user. */
async function migrate(pool: pg.Pool, schema: string): Promise<void> {
  await inTransaction(pool, 'BEGIN', async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [MIGRATION_LOCK, schema]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY,
      name text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const applied = await client.query<{ version: number }>('SELECT version FROM schema_migrations');
    const done = new Set(applied.rows.map((row) => row.version));
    for (const migration of MIGRATIONS) {
      if (done.has(migration.version)) continue;
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [migration.version, migration.name]);
    }
  });
}

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export function createPostgresPersistence({ connectionString, schema, maxConnections = 10 }: PostgresOptions): Persistence {
  // The schema goes into SQL and the connection options, so only plain lower-case names are accepted.
  if (!SCHEMA_NAME.test(schema)) throw new Error(`Invalid PostgreSQL schema name: ${schema}`);
  const url = new URL(connectionString);
  const pool = new pg.Pool({
    connectionString,
    max: maxConnections,
    options: `-c search_path=${schema}`,
    // Names the connections in pg_stat_activity.
    application_name: `gym-studio-api:${schema}`
  });
  // A pooled connection that fails while idle (for example, the server restarted) is dropped by the pool;
  // without a listener the error event would end the process.
  pool.on('error', (error) => {
    log.error('PostgreSQL connection lost', error);
  });

  const transactions = new AsyncLocalStorage<Transaction>();
  const repositories = createRepositories(pool, transactions);
  return {
    name: 'PostgreSQL',
    description: 'PostgreSQL database',
    // Never the password.
    location: `postgresql://${url.host}${url.pathname} (schema ${schema})`,
    repositories,
    unitOfWork: transactionalUnitOfWork(pool, transactions, repositories),
    init: () => migrate(pool, schema),
    async schemaVersion() {
      // As the runtime role: the check runs before the API serves requests, also when it may not migrate.
      const applied = await inTransaction(pool, scopeTo(null), async (client) => {
        // A schema never migrated has no record of migrations at all.
        const exists = await client.query("SELECT to_regclass('schema_migrations') IS NOT NULL AS found");
        if (!exists.rows[0].found) return 0;
        const result = await client.query<{ applied: number | null }>('SELECT max(version) AS applied FROM schema_migrations');
        return result.rows[0].applied ?? 0;
      });
      return { applied, latest: MIGRATIONS.length };
    },
    close: () => pool.end()
  };
}
