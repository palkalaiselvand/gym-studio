// Persistence ports (docs/solution-architecture.md §5.1). Routes, services, and jobs depend only on these
// interfaces; adapters in infrastructure/persistence/<adapter>/ implement them, and the composition root
// (server.ts) chooses one and registers it with setPersistence().
//
// Rules for every port:
// - Domain types only. No driver types, query objects, SQL, cursors, or driver-specific fields cross the
//   boundary in either direction.
// - Tenant-owned repositories take a TenantContext first and see only that tenant's records. A tenant's
//   records can be written only once the tenant exists (TenantRepository).
// - Platform repositories take no TenantContext and hold platform metadata, never member data:
//   TenantRepository, PlanRepository, and the ones in platform.ts.
// - Records are values: changing a record a repository returned, or one a caller passed in, never changes
//   what is stored. Lists come back in no particular order unless the method says otherwise.
// - `insertMany` is all or nothing: when one record is rejected, none is stored.
// - A record that names a location (`locationId`) must name one of its own tenant's locations. A class that names a
//   room (`roomId`) must name one at its own location.
// - Records that name another record of their tenant must name one that exists: a booking or waitlist entry its
//   member and class, an access pass or orientation request its member, a maintenance ticket its asset, a class its
//   instructor (when it has one), and a substitution its class, instructor, and substitute (when it has one). The
//   check runs when the write's transaction ends: at once for a write outside a unit of work, and when the unit
//   of work ends otherwise, so its steps may come in any order. A broken reference rejects the write, or the
//   whole unit of work. (Enrollments and member accounts keep the id of a deleted member on purpose.)
// - A write that would store a second record with the same id or unique key is rejected with DuplicateKeyError.
// - A guarantee a caller relies on is stated on the method, and every adapter must provide it. The shared
//   repository contract suite (api/test/contract/) tests these guarantees on every adapter.
import type { Branding } from '../branding.js';
import type { SealedSecret } from './payments/secrets.js';
import type {
  StudioNotification,
  ClassSubstitution,
  ClassWaitlistEntry,
  DemoTemplateId,
  FacilityAsset,
  FacilityAssetStatus,
  HygieneArea,
  HygieneLog,
  Instructor,
  InviteRole,
  LoyaltyEntry,
  MaintenanceSchedule,
  MaintenanceTicket,
  Member,
  MemberPayment,
  NetworkAgreement,
  NetworkVisit,
  MembershipPricingUpdate,
  OfferingPolicy,
  OrientationRequest,
  Perk,
  PerkCoupon,
  PlanCode,
  PlanOverrides,
  PtCreditEntry,
  PtSession,
  RecoveryBooking,
  RecoveryService,
  RoamingRule,
  Referral,
  Room,
  SetupProgress,
  StudioClass,
  StudioDetails
} from '../types.js';
import type { PlanRepository, TenantUsageRepository } from './plans.js';
import type { JobRunRepository, MetricsRepository, RateLimitRepository, SchemaVersion } from './operations.js';
import type { PlatformAuditRepository, PlatformSessionRepository, PlatformUserRepository } from './platform.js';
import type { TenantContext, TenantStatus, UserRole } from './tenancy.js';

// ---------------------------------------------------------------------------------------------------
// Records that only the API stores (the shared API/UI types are in types.ts)

/** The studio record's fields that belong to a location rather than to the tenant. */
export const LOCATION_FIELDS = ['address', 'cityStateZip', 'phone', 'email', 'hours'] as const;
export type LocationField = (typeof LOCATION_FIELDS)[number];

/**
 * A physical site of the tenant (Pillar 8 §2). The tenant's first location holds the studio record's address,
 * contact details, and hours; classes, facility assets, and maintenance tickets belong to one location.
 */
export type LocationRecord = { id: string; name: string; /** IANA name */ timezone: string; createdAt: string } & Pick<StudioDetails, LocationField>;

/** The tenant-level part of the studio record: everything but the first location's fields. */
export type StudioProfile = Omit<StudioDetails, LocationField>;

export interface UserAccount {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  memberId: string | null;
  studioId: string;
  createdAt: string;
  active: boolean;
  /** A staff or franchise-owner account's locations (#76); missing for an account that works at all of them. */
  locationIds?: string[];
}

export interface SessionRecord {
  tokenHash: string;
  csrfToken: string;
  userId: string;
  expiresAt: string;
}

export interface ClassBooking {
  id: string;
  /** reservationKey(memberId, classId): one booking per member and class. */
  bookingKey: string;
  classId: string;
  memberId: string;
  cancellationStarted: boolean;
  createdAt: string;
}

export interface AccessPassRecord {
  memberId: string;
  tokenHash: string;
  expiresAt: string;
  consumed: boolean;
}

export interface EnrollmentRecord {
  id: string;
  memberId: string;
  studioId: string;
  channel: string;
  planId: string;
  status: string;
  identityReview: Record<string, unknown>;
  payment: Record<string, unknown>;
  createdAt: string;
  [field: string]: unknown;
}

/** A customer of the platform: one studio business. Platform metadata only (Pillar 8 §4). */
export interface TenantRecord {
  id: string;
  /** Unique, URL-safe name used in public addresses (/t/{slug}). */
  slug: string;
  name: string;
  status: TenantStatus;
  /** A sales demo with sample data only (milestone 6.5). */
  isDemo: boolean;
  /** Names a stored plan. */
  planCode: PlanCode;
  /** The tenant's own limits in place of the plan's. */
  overrides: PlanOverrides;
  createdAt: string;
  /** When the status last changed. Absent on tenants whose status never changed. */
  statusChangedAt?: string;
  /** A demo's template, prospect, creator, and expiry (#30). Absent on other tenants. */
  demo?: DemoRecord;
}

export interface DemoRecord {
  templateId: DemoTemplateId;
  templateVersion: number;
  /** Who the demo is for, as sales labelled it. */
  prospect: string;
  /** The platform account that created it. */
  createdBy: string;
  expiresAt: string;
}

/**
 * A write was rejected because another record has the same id or unique key: it was checked for and has been stored
 * since, by a concurrent request. The message names the key and is for the log, not for clients.
 */
export class DuplicateKeyError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DuplicateKeyError';
  }
}

/** A class was refused because another active class uses its room at an overlapping time. The message is for the log. */
export class RoomConflictError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RoomConflictError';
  }
}

/** The key that makes a member's booking, or waiting waitlist entry, unique per class. */
export function reservationKey(memberId: string, classId: string): string {
  return `${memberId}:${classId}`;
}

// ---------------------------------------------------------------------------------------------------
// Repositories

/** Platform repository: every tenant's metadata. Reachable only from platform and system use cases. */
export interface TenantRepository {
  list(): Promise<TenantRecord[]>;
  findById(id: string): Promise<TenantRecord | null>;
  /** The tenant a public URL names (/api/public/t/{slug}/…). */
  findBySlug(slug: string): Promise<TenantRecord | null>;
  /** Rejects a tenant whose id or slug is taken, or whose plan does not exist. */
  insert(tenant: TenantRecord): Promise<void>;
  /**
   * Sets the given fields and leaves the others unchanged; does nothing when there is no such tenant. Rejects a plan
   * that does not exist.
   */
  update(id: string, changes: Partial<Pick<TenantRecord, 'name' | 'status' | 'statusChangedAt' | 'planCode' | 'overrides' | 'demo'>>): Promise<void>;
  /** Removes the tenant. Rejects it while any of its data remains: remove that first with tenantData.deleteAll. */
  delete(id: string): Promise<void>;
}

/**
 * Every collection a tenant owns. An adapter's exportAll and deleteAll cover each one; the contract suite fills them
 * all and checks both, so a collection added to an adapter but not here, or the other way round, fails it.
 */
export const TENANT_COLLECTIONS = [
  'members', 'locations', 'classes', 'classBookings', 'classWaitlist', 'rooms', 'instructors', 'classSubstitutions', 'enrollments',
  'users', 'sessions', 'invites', 'settings', 'accessPasses', 'facilityAssets', 'maintenanceTickets', 'orientationRequests',
  'maintenanceSchedules', 'hygieneAreas', 'hygieneLogs', 'perks', 'loyaltyEntries', 'perkCoupons', 'referralCodes', 'referrals',
  'recoveryServices', 'recoveryBookings', 'ptCreditEntries', 'ptSessions', 'roamingRules', 'networkVisits', 'networkAgreements', 'memberPayments',
  'notifications', 'orientationSlots', 'partnerWaivers', 'walletPasses'
] as const;
export type TenantCollection = (typeof TENANT_COLLECTIONS)[number];

/** One tenant's stored rows, by collection, as stored: settings as `{ key, value }`. Holds secrets; never send it as is. */
export type TenantDataDump = Record<TenantCollection, unknown[]>;

/** All of one tenant's data at once (#33 purging demos, #39 export, #40 hard delete). */
export interface TenantDataRepository {
  /** Every record the tenant owns, in every collection. */
  exportAll(ctx: TenantContext): Promise<TenantDataDump>;
  /** Removes every record the tenant owns, in every table. */
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface MemberRepository {
  list(ctx: TenantContext): Promise<Member[]>;
  findById(ctx: TenantContext, id: string): Promise<Member | null>;
  findByIds(ctx: TenantContext, ids: readonly string[]): Promise<Member[]>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a second member with the same id. */
  insert(ctx: TenantContext, member: Member): Promise<void>;
  insertMany(ctx: TenantContext, members: readonly Member[]): Promise<void>;
  /** Replaces the stored member that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, member: Member): Promise<void>;
  /** False when there was no such member. */
  delete(ctx: TenantContext, id: string): Promise<boolean>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

/**
 * The tenant's locations. Classes, rooms, facility assets, and maintenance tickets name one of them (`locationId`),
 * and a location cannot be removed while any of them does.
 */
export interface LocationRepository {
  /** In the order they were created (`createdAt`, then id): the first is the tenant's main location. */
  list(ctx: TenantContext): Promise<LocationRecord[]>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a location whose id is taken. */
  insert(ctx: TenantContext, location: LocationRecord): Promise<void>;
  /** Replaces the stored location that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, location: LocationRecord): Promise<void>;
  /** Rejects, and removes nothing, while a class, room, facility asset, or maintenance ticket names a location. */
  deleteAll(ctx: TenantContext): Promise<void>;
}

/**
 * Classes, active and cancelled (`cancelledAt`). Two active classes can never hold the same room at overlapping times:
 * a write that would do so is rejected with RoomConflictError, and of several concurrent ones at most one succeeds.
 */
export interface ClassRepository {
  list(ctx: TenantContext, filter?: { category?: string }): Promise<StudioClass[]>;
  findById(ctx: TenantContext, id: string): Promise<StudioClass | null>;
  /** Atomically takes one spot. False, and nothing changes, when the class is full, cancelled, or missing. */
  reserveSpot(ctx: TenantContext, id: string): Promise<boolean>;
  /** Atomically gives one spot back. False, and nothing changes, when the class is already at capacity or missing. */
  releaseSpot(ctx: TenantContext, id: string): Promise<boolean>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a class whose id is taken, or whose `locationId` is not one of the tenant's locations. */
  insertMany(ctx: TenantContext, classes: readonly StudioClass[]): Promise<void>;
  /**
   * Replaces the stored class that has the same id, `spotsLeft` included; does nothing when there is none. Read and
   * save it in one unit of work, so no booking is lost in between.
   */
  save(ctx: TenantContext, cls: StudioClass): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

/** The rooms and zones of the tenant's locations. */
export interface RoomRepository {
  list(ctx: TenantContext): Promise<Room[]>;
  findById(ctx: TenantContext, id: string): Promise<Room | null>;
  /** Rejects a room whose id is taken, or whose name another room of the same location has (ignoring case). */
  insertMany(ctx: TenantContext, rooms: readonly Room[]): Promise<void>;
  /**
   * Replaces the stored room that has the same id; does nothing when there is none. Rejects a name another room of
   * the location has, and a new location while a class names the room.
   */
  save(ctx: TenantContext, room: Room): Promise<void>;
  /** Rejects, and removes nothing, while a class names a room. */
  deleteAll(ctx: TenantContext): Promise<void>;
}

/** The tenant's instructor roster. */
export interface InstructorRepository {
  list(ctx: TenantContext): Promise<Instructor[]>;
  findById(ctx: TenantContext, id: string): Promise<Instructor | null>;
  insertMany(ctx: TenantContext, instructors: readonly Instructor[]): Promise<void>;
  /** Replaces the stored instructor that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, instructor: Instructor): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

/** Requests for a substitute, one date of one class each, kept as history once cancelled or past. */
export interface ClassSubstitutionRepository {
  list(ctx: TenantContext): Promise<ClassSubstitution[]>;
  findById(ctx: TenantContext, id: string): Promise<ClassSubstitution | null>;
  /** Rejects a request while another one that is not cancelled exists for the same class and date. */
  insert(ctx: TenantContext, substitution: ClassSubstitution): Promise<void>;
  /** Replaces the stored request that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, substitution: ClassSubstitution): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface ClassBookingRepository {
  list(ctx: TenantContext): Promise<ClassBooking[]>;
  listForMember(ctx: TenantContext, memberId: string): Promise<ClassBooking[]>;
  findForMember(ctx: TenantContext, memberId: string, classId: string): Promise<ClassBooking | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a second booking with the same bookingKey. */
  insert(ctx: TenantContext, booking: ClassBooking): Promise<void>;
  delete(ctx: TenantContext, id: string): Promise<void>;
  /**
   * Atomically marks the booking as being cancelled. False when another request already claimed it, or there
   * is no such booking. A claim made in a unit of work that fails is undone with it.
   */
  claimCancellation(ctx: TenantContext, id: string): Promise<boolean>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface ClassWaitlistRepository {
  list(ctx: TenantContext): Promise<ClassWaitlistEntry[]>;
  /** Entries still waiting for the class, oldest first. */
  listWaiting(ctx: TenantContext, classId: string): Promise<ClassWaitlistEntry[]>;
  listWaitingForMember(ctx: TenantContext, memberId: string): Promise<ClassWaitlistEntry[]>;
  /**
   * The member's entry for the class, whatever its status: the one still waiting, else the newest. A member who
   * left, or was promoted, may join again, so older entries stay as history.
   */
  findForMember(ctx: TenantContext, memberId: string, classId: string): Promise<ClassWaitlistEntry | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a waiting entry while another one with the same waitlistKey is waiting. */
  insert(ctx: TenantContext, entry: ClassWaitlistEntry): Promise<void>;
  markCancelled(ctx: TenantContext, id: string, cancelledAt: string): Promise<void>;
  markPromoted(ctx: TenantContext, id: string, promotedAt: string): Promise<void>;
  setPosition(ctx: TenantContext, id: string, position: number): Promise<void>;
  /** Removes all of the member's entries, whatever their status. */
  deleteForMember(ctx: TenantContext, memberId: string): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface EnrollmentRepository {
  list(ctx: TenantContext): Promise<EnrollmentRecord[]>;
  findByMember(ctx: TenantContext, memberId: string): Promise<EnrollmentRecord | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a second enrollment with the same id or for the same member. */
  insert(ctx: TenantContext, enrollment: EnrollmentRecord): Promise<void>;
  /** Replaces the stored enrollment that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, enrollment: EnrollmentRecord): Promise<void>;
  delete(ctx: TenantContext, id: string): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface UserRepository {
  list(ctx: TenantContext): Promise<UserAccount[]>;
  listByRoles(ctx: TenantContext, roles: readonly UserRole[]): Promise<UserAccount[]>;
  findById(ctx: TenantContext, id: string): Promise<UserAccount | null>;
  findActiveById(ctx: TenantContext, id: string): Promise<UserAccount | null>;
  /** Emails are stored lower-case; pass a normalized email. */
  findByEmail(ctx: TenantContext, email: string): Promise<UserAccount | null>;
  findActiveByEmail(ctx: TenantContext, email: string): Promise<UserAccount | null>;
  findByMemberId(ctx: TenantContext, memberId: string): Promise<UserAccount | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a second account with the same id or email. */
  insert(ctx: TenantContext, user: UserAccount): Promise<void>;
  /** Replaces the stored account that has the same id; does nothing when there is none. Rejects an email another account has. */
  save(ctx: TenantContext, user: UserAccount): Promise<void>;
  delete(ctx: TenantContext, id: string): Promise<void>;
}

/**
 * A single-use invitation to create a tenant account (issues #25, #26). Only the hash of its token is stored; the
 * token itself is in the link and is shown once. An open invitation reserves a seat (see TenantUsageRepository).
 */
export interface TenantInviteRecord {
  id: string;
  tokenHash: string;
  /** Stored lower-case. */
  email: string;
  role: InviteRole;
  expiresAt: string;
  /** When the link was used; null while it is open. */
  usedAt: string | null;
  createdAt: string;
  /** Who issued it: a platform account id (PLU-...) or a tenant account id (USR-...). */
  createdBy: string;
}

export interface TenantInviteRepository {
  /** Rejects a second invitation with the same id or token hash. */
  insert(ctx: TenantContext, invite: TenantInviteRecord): Promise<void>;
  /** Whatever its state: callers decide whether it is still usable (see isOpenInvite). */
  findByTokenHash(ctx: TenantContext, tokenHash: string): Promise<TenantInviteRecord | null>;
  /** Unused invitations that have not expired at `now` (an ISO timestamp), oldest first. */
  listOpen(ctx: TenantContext, now: string): Promise<TenantInviteRecord[]>;
  /**
   * Marks the invitation used at `now`, only if it is still open then. True when this call used it: of several
   * concurrent calls, exactly one succeeds.
   */
  claim(ctx: TenantContext, id: string, now: string): Promise<boolean>;
  /** Removes it, whatever its state; does nothing when there is none. */
  delete(ctx: TenantContext, id: string): Promise<void>;
}

/** Unused and not expired at `now`. */
export function isOpenInvite(invite: TenantInviteRecord, now: string): boolean {
  return invite.usedAt === null && invite.expiresAt > now;
}

export interface SessionRepository {
  /** Rejects a second session with the same token hash. */
  insert(ctx: TenantContext, session: SessionRecord): Promise<void>;
  findByTokenHash(ctx: TenantContext, tokenHash: string): Promise<SessionRecord | null>;
  deleteByTokenHash(ctx: TenantContext, tokenHash: string): Promise<void>;
  deleteForUser(ctx: TenantContext, userId: string): Promise<void>;
  /** Removes the user's sessions that expired before `now` (an ISO timestamp). */
  deleteExpiredForUser(ctx: TenantContext, userId: string, now: string): Promise<void>;
  /** Removes every session of the tenant (#28). */
  deleteAll(ctx: TenantContext): Promise<void>;
}

/** Per-tenant settings and secrets. */
export interface TenantSettingsRepository {
  /** The saved branding, or null when the tenant has never saved any. */
  getBranding(ctx: TenantContext): Promise<Partial<Branding> | null>;
  saveBranding(ctx: TenantContext, branding: Branding): Promise<void>;
  /** The hex-encoded access-pass signing key, or null when none was created yet. */
  getAccessPassKey(ctx: TenantContext): Promise<string | null>;
  /** Stores the key. Rejects when a key already exists, so concurrent creators agree on one key. */
  insertAccessPassKey(ctx: TenantContext, key: string): Promise<void>;
  deleteAccessPassKey(ctx: TenantContext): Promise<void>;
  /** The tenant-level part of the studio record, or null when the tenant has none. */
  getStudioProfile(ctx: TenantContext): Promise<StudioProfile | null>;
  /** Stores the profile, replacing any earlier one. */
  saveStudioProfile(ctx: TenantContext, profile: StudioProfile): Promise<void>;
  /** The first-run checklist's state, or null when the admin has not touched it. */
  getSetupProgress(ctx: TenantContext): Promise<SetupProgress | null>;
  saveSetupProgress(ctx: TenantContext, progress: SetupProgress): Promise<void>;
  /** The no-show policy (#72), or null when the studio keeps the default. */
  getOfferingPolicy(ctx: TenantContext): Promise<OfferingPolicy | null>;
  saveOfferingPolicy(ctx: TenantContext, policy: OfferingPolicy): Promise<void>;
  /** The studio's membership tiers, prices, and GSTIN, or null when it keeps the defaults. */
  getMembershipPricing(ctx: TenantContext): Promise<MembershipPricingUpdate | null>;
  saveMembershipPricing(ctx: TenantContext, pricing: MembershipPricingUpdate): Promise<void>;
  /** The studio's own waiver, or null when it keeps the default text. */
  getWaiver(ctx: TenantContext): Promise<StoredWaiver | null>;
  saveWaiver(ctx: TenantContext, waiver: StoredWaiver): Promise<void>;
  /** The studio's own Razorpay account (Phase 7), its secrets sealed, or null when none is connected. */
  getPaymentGateway(ctx: TenantContext): Promise<StoredPaymentGateway | null>;
  savePaymentGateway(ctx: TenantContext, gateway: StoredPaymentGateway): Promise<void>;
  deletePaymentGateway(ctx: TenantContext): Promise<void>;
}

/** A studio's payment account. The secrets are sealed with the server's PAYMENT_SECRETS_KEY (`payments/secrets.ts`). */
export interface StoredPaymentGateway {
  provider: 'razorpay';
  keyId: string;
  keySecret: SealedSecret;
  webhookSecret: SealedSecret;
  connectedAt: string;
}

/** A studio's own waiver text, with the version new enrollments record. */
export interface StoredWaiver {
  version: string;
  text: string;
  updatedAt: string;
}

export interface AccessPassRepository {
  count(ctx: TenantContext): Promise<number>;
  /** Stores the member's current pass, replacing any earlier one, as not yet consumed. */
  issue(ctx: TenantContext, pass: Omit<AccessPassRecord, 'consumed'>): Promise<void>;
  findUnconsumed(ctx: TenantContext, memberId: string, tokenHash: string): Promise<AccessPassRecord | null>;
  /** Atomically consumes the pass. False when it was already consumed (or replaced). */
  consume(ctx: TenantContext, memberId: string, tokenHash: string): Promise<boolean>;
  deleteForMember(ctx: TenantContext, memberId: string): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface FacilityAssetRepository {
  list(ctx: TenantContext): Promise<FacilityAsset[]>;
  findById(ctx: TenantContext, id: string): Promise<FacilityAsset | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects an asset whose id or tag code is taken, or whose `locationId` is not one of the tenant's locations. */
  insertMany(ctx: TenantContext, assets: readonly FacilityAsset[]): Promise<void>;
  setStatus(ctx: TenantContext, id: string, status: FacilityAssetStatus, updatedAt: string): Promise<void>;
  /** Replaces the stored asset that has the same id; does nothing when there is none. Rejects a tag code another asset has. */
  save(ctx: TenantContext, asset: FacilityAsset): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

/**
 * A tenant's records of one kind that need only these operations (the feature depth of #72–#75). Each kind's
 * references (its location, asset, member, ...) are checked like any other record's: a write that names a record
 * that does not exist is rejected.
 */
export interface RecordRepository<T extends { id: string }> {
  list(ctx: TenantContext): Promise<T[]>;
  findById(ctx: TenantContext, id: string): Promise<T | null>;
  /** Rejects a record whose id, or unique field, is taken. */
  insert(ctx: TenantContext, record: T): Promise<void>;
  /** Replaces the stored record that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, record: T): Promise<void>;
  /** False when there was none. */
  delete(ctx: TenantContext, id: string): Promise<boolean>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

/** Records that each belong to one member, and go when the member does. */
export interface MemberRecordRepository<T extends { id: string; memberId: string }> extends RecordRepository<T> {
  listForMember(ctx: TenantContext, memberId: string): Promise<T[]>;
  deleteForMember(ctx: TenantContext, memberId: string): Promise<void>;
}

/** A member's referral code (#74): the code is the id. */
export interface ReferralCodeRecord {
  id: string;
  memberId: string;
  createdAt: string;
}

export interface MaintenanceTicketRepository {
  list(ctx: TenantContext): Promise<MaintenanceTicket[]>;
  findById(ctx: TenantContext, id: string): Promise<MaintenanceTicket | null>;
  count(ctx: TenantContext): Promise<number>;
  /** Rejects a ticket whose id is taken, or whose `locationId` is not one of the tenant's locations. */
  insert(ctx: TenantContext, ticket: MaintenanceTicket): Promise<void>;
  insertMany(ctx: TenantContext, tickets: readonly MaintenanceTicket[]): Promise<void>;
  /** Sets the given fields and leaves the others unchanged; does nothing when there is no such ticket. */
  update(ctx: TenantContext, id: string, changes: Partial<MaintenanceTicket>): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

export interface OrientationRequestRepository {
  list(ctx: TenantContext): Promise<OrientationRequest[]>;
  listForMember(ctx: TenantContext, memberId: string): Promise<OrientationRequest[]>;
  findPendingForMember(ctx: TenantContext, memberId: string): Promise<OrientationRequest | null>;
  /** The pending request with this id; with `memberId`, only when it belongs to that member. */
  findPending(ctx: TenantContext, id: string, memberId?: string): Promise<OrientationRequest | null>;
  /** Rejects a request whose id is taken. */
  insert(ctx: TenantContext, request: OrientationRequest): Promise<void>;
  /** Replaces the stored request that has the same id; does nothing when there is none. */
  save(ctx: TenantContext, request: OrientationRequest): Promise<void>;
  deleteForMember(ctx: TenantContext, memberId: string): Promise<void>;
  deleteAll(ctx: TenantContext): Promise<void>;
}

/** A studio's own domain as stored (#78): a platform record, since a domain names its tenant before any session. */
export interface TenantDomainRecord {
  domain: string;
  tenantId: string;
  /** The random part of the TXT record's value. */
  token: string;
  status: 'pending' | 'verified';
  createdAt: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
}

/** Each domain belongs to at most one tenant, and goes with it. */
export interface TenantDomainRepository {
  listForTenant(tenantId: string): Promise<TenantDomainRecord[]>;
  findByDomain(domain: string): Promise<TenantDomainRecord | null>;
  /** Rejects a domain another record has (DuplicateKeyError), or a tenant that does not exist. */
  insert(record: TenantDomainRecord): Promise<void>;
  /** Replaces the stored record of that domain; does nothing when there is none. */
  save(record: TenantDomainRecord): Promise<void>;
  delete(domain: string): Promise<void>;
}

/** The repositories that belong to no tenant. */
export interface PlatformRepositories {
  tenants: TenantRepository;
  plans: PlanRepository;
  platformUsers: PlatformUserRepository;
  platformSessions: PlatformSessionRepository;
  platformAudit: PlatformAuditRepository;
  jobRuns: JobRunRepository;
  rateLimits: RateLimitRepository;
  metrics: MetricsRepository;
  domains: TenantDomainRepository;
}

export interface Repositories extends PlatformRepositories {
  usage: TenantUsageRepository;
  tenantData: TenantDataRepository;
  members: MemberRepository;
  locations: LocationRepository;
  classes: ClassRepository;
  classBookings: ClassBookingRepository;
  classWaitlist: ClassWaitlistRepository;
  rooms: RoomRepository;
  instructors: InstructorRepository;
  classSubstitutions: ClassSubstitutionRepository;
  enrollments: EnrollmentRepository;
  users: UserRepository;
  sessions: SessionRepository;
  invites: TenantInviteRepository;
  settings: TenantSettingsRepository;
  accessPasses: AccessPassRepository;
  facilityAssets: FacilityAssetRepository;
  maintenanceTickets: MaintenanceTicketRepository;
  orientationRequests: OrientationRequestRepository;
  /** Preventive maintenance of an asset, at the asset's location. */
  maintenanceSchedules: RecordRepository<MaintenanceSchedule>;
  /** Unique by location and name, ignoring case. */
  hygieneAreas: RecordRepository<HygieneArea>;
  /** Each names one of the areas. */
  hygieneLogs: RecordRepository<HygieneLog>;
  /** The perk catalog (#74). */
  perks: RecordRepository<Perk>;
  /** Each member's points, one entry per change. */
  loyaltyEntries: MemberRecordRepository<LoyaltyEntry>;
  /** Codes are unique. Each names its member and its perk. */
  perkCoupons: MemberRecordRepository<PerkCoupon>;
  /** One per member. */
  referralCodes: MemberRecordRepository<ReferralCodeRecord>;
  /** At most one per referred member; each names both members. */
  referrals: RecordRepository<Referral>;
  /** Recovery amenities, each at one location (#72). */
  recoveryServices: RecordRepository<RecoveryService>;
  /** A unit of a slot is held by at most one booking that is not cancelled. Each names its member and its service. */
  recoveryBookings: MemberRecordRepository<RecoveryBooking>;
  /** Each member's personal-training credits, one entry per change. */
  ptCreditEntries: MemberRecordRepository<PtCreditEntry>;
  /** Each names its member and instructor, at one location. */
  ptSessions: MemberRecordRepository<PtSession>;
  /** At most one rule from one location to another (#75). Each names both locations. */
  roamingRules: RecordRepository<RoamingRule>;
  /** The usage ledger. Entries are only added, and removed with their member. */
  networkVisits: RecordRepository<NetworkVisit>;
  /** This tenant's copies of its agreements with other tenants; at most one with a partner that has not ended. */
  networkAgreements: RecordRepository<NetworkAgreement>;
  /**
   * Online payments (Phase 7), one per Razorpay order; the order id is unique. Financial records: they name their
   * member but do not go with it.
   */
  memberPayments: RecordRepository<MemberPayment>;
  /** The studio's outgoing messages (#77); the dedupe key is unique, so a message is never queued twice. */
  notifications: RecordRepository<NotificationRecord>;
  /** Orientation times trainers offer. A slot is booked by the one confirmed request that names it. */
  orientationSlots: RecordRepository<OrientationSlotRecord>;
  /**
   * Partner studios' members who accepted this studio's waiver before a first visit (#75), one per agreement and
   * member reference. They name the visitor only by that reference and the name they signed with.
   */
  partnerWaivers: RecordRepository<PartnerWaiverRecord>;
  /** Members' Apple and Google Wallet passes (#84). Only a hash of each pass's code is kept. */
  walletPasses: MemberRecordRepository<WalletPassRecord>;
}

export interface WalletPassRecord {
  /** The pass's serial number, also the first part of its code. */
  id: string;
  memberId: string;
  platform: 'apple' | 'google';
  /** SHA-256 of the code on the pass. */
  tokenHash: string;
  issuedAt: string;
  /** Set when a newer pass replaced it or staff withdrew it; the desk refuses it from then on. */
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface OrientationSlotRecord {
  id: string;
  date: string;
  time: string;
  durationMinutes: number;
  trainerName: string;
  locationId: string;
  notes: string;
  createdAt: string;
  createdBy: string;
}

export interface PartnerWaiverRecord {
  id: string;
  /** This studio's copy of the agreement. */
  agreementId: string;
  memberRef: string;
  signerName: string;
  waiverVersion: string;
  signedAt: string;
}

/** An outgoing message as stored: what the list shows, plus its text and the key that keeps it from going twice. */
export interface NotificationRecord extends StudioNotification {
  body: string;
  dedupeKey: string;
}

// ---------------------------------------------------------------------------------------------------
// Unit of work and the persistence adapter

/**
 * Groups a multi-record change. Use the repositories passed to `work`, not repositories(), inside it.
 *
 * - Units of work for the same tenant never interleave: each one sees the effects of those before it.
 * - The repositories passed to `work` serve only the tenant of `ctx`.
 * - Atomicity: every adapter commits all of the work or none of it, including writes to the
 *   platform repositories. Work that fails must rethrow, so the adapter rolls back.
 * - A unit of work started inside another one is rejected.
 */
export interface UnitOfWork {
  run<T>(ctx: TenantContext, work: (repos: Repositories) => Promise<T>): Promise<T>;
  /**
   * The same guarantees for a change to the platform's own records: these units of work never interleave with each
   * other, and they serve no tenant. A change to one tenant's plan or status belongs in that tenant's `run`, which
   * serves the platform repositories too.
   */
  runPlatform<T>(work: (repos: PlatformRepositories) => Promise<T>): Promise<T>;
}

export interface Persistence {
  /** Short storage name, reported by support diagnostics. */
  readonly name: string;
  /** One-line description, reported by the health check. */
  readonly description: string;
  /** Where the data lives, for startup logs. */
  readonly location: string;
  readonly repositories: Repositories;
  readonly unitOfWork: UnitOfWork;
  /** Prepares the store (indexes, migrations) before the API serves requests. Safe to run again. */
  init(): Promise<void>;
  /** The applied and the latest schema version; null for a store without migrations. */
  schemaVersion(): Promise<SchemaVersion | null>;
  /** Releases connections. The adapter cannot be used afterwards. */
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------------
// Registry: the composition root registers the adapter; everything else reads it from here.

let active: Persistence | null = null;

export function setPersistence(persistence: Persistence): void {
  active = persistence;
}

export function getPersistence(): Persistence {
  if (!active) throw new Error('Persistence is not configured: the composition root must call setPersistence() first');
  return active;
}

export function repositories(): Repositories {
  return getPersistence().repositories;
}

export function unitOfWork(): UnitOfWork {
  return getPersistence().unitOfWork;
}
