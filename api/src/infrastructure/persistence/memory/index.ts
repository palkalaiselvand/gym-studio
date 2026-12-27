// In-memory adapter: implements the persistence ports in process memory. It is the fast adapter for tests,
// and it continuously proves that business logic does not depend on one database: it passes the same
// repository contract suite as every other adapter (api/test/contract/).
//
// - It holds any number of tenants, each in its own set of tables, so it can prove tenant isolation. As
//   with a foreign key, a tenant's tables accept writes only while the tenant exists.
// - Records are copied on the way in and out, as a database would: changing a record a caller holds never
//   changes what is stored.
// - A unit of work is a transaction: when its work fails, every write it made is undone. Units of work for
//   one tenant run one at a time. A write made outside the unit of work to a row the unit of work also
//   wrote can be overwritten by the rollback (PostgreSQL would lock the row instead); nothing relies on it.
// - Data lives only as long as the process.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Branding } from '../../../branding.js';
import type {
  OrientationSlotRecord,
  WalletPassRecord,
  PartnerWaiverRecord,
  TenantDomainRecord,
  TenantDomainRepository,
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
  Persistence,
  RecordRepository,
  ReferralCodeRecord,
  Repositories,
  RoomRepository,
  SessionRecord,
  SessionRepository,
  LocationRecord,
  NotificationRecord,
  LocationRepository,
  StoredPaymentGateway,
  StoredWaiver,
  StudioProfile,
  TenantRecord,
  TenantInviteRecord,
  TenantInviteRepository,
  TenantDataDump,
  TenantDataRepository,
  TenantRepository,
  TenantSettingsRepository,
  UnitOfWork,
  UserAccount,
  UserRepository
} from '../../../application/persistence.js';
import { DuplicateKeyError, isOpenInvite, reservationKey, RoomConflictError } from '../../../application/persistence.js';
import type { JobRunRepository, JobStatus, MetricsRepository, RateLimitRepository, TenantRequestMetric } from '../../../application/operations.js';
import type { PlatformUserRecord } from '../../../application/platform.js';
import { roomClash } from '../../../application/schedule.js';
import type { TenantContext } from '../../../application/tenancy.js';
import type {
  ClassSubstitution,
  ClassWaitlistEntry,
  FacilityAsset,
  HygieneArea,
  HygieneLog,
  Instructor,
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
  PtCreditEntry,
  PtSession,
  RecoveryBooking,
  RecoveryService,
  RoamingRule,
  Referral,
  Plan,
  PlatformAuditEvent,
  Room,
  SetupProgress,
  StudioClass,
} from '../../../types.js';
import { initialPlans, planRepository, tenantUsageRepository } from './plans.js';
import { platformAuditRepository, platformSessionRepository, platformUserRepository } from './platform.js';

// ---------------------------------------------------------------------------------------------------
// Undo journal: how a failed unit of work is rolled back

export interface Journal {
  /** Remembers how to undo one write. */
  record(undo: () => void): void;
}

class UndoLog implements Journal {
  private readonly undos: Array<() => void> = [];

  record(undo: () => void): void {
    this.undos.push(undo);
  }

  /** Undoes every recorded write, newest first. */
  rollback(): void {
    for (const undo of this.undos.reverse()) undo();
    this.undos.length = 0;
  }

  /** Hands the recorded writes to an enclosing journal. */
  moveTo(journal: Journal): void {
    for (const undo of this.undos) journal.record(undo);
    this.undos.length = 0;
  }
}

/** Runs several writes as one: when any of them fails, the earlier ones are undone too. */
function allOrNothing(journal: Journal, write: (journal: Journal) => void): void {
  const local = new UndoLog();
  try {
    write(local);
  } catch (error) {
    local.rollback();
    throw error;
  }
  local.moveTo(journal);
}

// ---------------------------------------------------------------------------------------------------
// Tables

const copy = <T>(record: T): T => structuredClone(record);

/** A field no two rows may share. A row whose value is undefined is not checked. */
type Unique<T> = readonly [field: string, valueOf: (row: T) => unknown];

/** Rows by key, with unique fields. Every row read or written is a copy. */
export class Table<T extends object> {
  private readonly rows = new Map<string, T>();

  /** With `refusal`, the table is empty and refuses every write with that reason. */
  constructor(
    private readonly label: string,
    private readonly keyName: string,
    private readonly uniques: ReadonlyArray<Unique<T>> = [],
    private readonly refusal?: string
  ) {}

  all(): T[] {
    return [...this.rows.values()].map(copy);
  }

  /** Each row with its key. */
  entries(): Array<[string, T]> {
    return [...this.rows.entries()].map(([key, row]) => [key, copy(row)]);
  }

  find(match: (row: T) => boolean): T[] {
    return [...this.rows.values()].filter(match).map(copy);
  }

  findOne(match: (row: T) => boolean): T | null {
    return this.find(match)[0] ?? null;
  }

  /** One value of every row, read without copying the rows. */
  column(valueOf: (row: T) => unknown): unknown[] {
    return [...this.rows.values()].map(valueOf);
  }

  has(key: string): boolean {
    return this.rows.has(key);
  }

  get(key: string): T | null {
    const row = this.rows.get(key);
    return row === undefined ? null : copy(row);
  }

  count(): number {
    return this.rows.size;
  }

  /** Adds a row. Rejects one whose key or unique fields are taken. */
  insert(key: string, row: T, journal: Journal): void {
    if (this.rows.has(key)) throw this.conflict(this.keyName);
    this.put(key, row, journal);
  }

  /** Adds the row, or replaces the one with the same key. */
  upsert(key: string, row: T, journal: Journal): void {
    this.put(key, row, journal);
  }

  /** Replaces the row with `change(row)`. False, and nothing changes, when there is no row or `change` returns null. */
  update(key: string, change: (row: T) => T | null, journal: Journal): boolean {
    const row = this.rows.get(key);
    if (row === undefined) return false;
    const next = change(copy(row));
    if (next === null) return false;
    this.put(key, next, journal);
    return true;
  }

  delete(key: string, journal: Journal): boolean {
    const row = this.rows.get(key);
    if (row === undefined) return false;
    this.rows.delete(key);
    journal.record(() => this.rows.set(key, row));
    return true;
  }

  deleteWhere(match: (row: T) => boolean, journal: Journal): void {
    for (const [key, row] of this.rows) {
      if (match(row)) this.delete(key, journal);
    }
  }

  private put(key: string, row: T, journal: Journal): void {
    if (this.refusal !== undefined) throw new Error(`Cannot store the ${this.label}: ${this.refusal}`);
    for (const [field, valueOf] of this.uniques) {
      const value = valueOf(row);
      if (value === undefined) continue;
      for (const [otherKey, other] of this.rows) {
        if (otherKey !== key && valueOf(other) === value) throw this.conflict(field);
      }
    }
    const previous = this.rows.get(key);
    this.rows.set(key, copy(row));
    journal.record(() => {
      if (previous === undefined) this.rows.delete(key);
      else this.rows.set(key, previous);
    });
  }

  private conflict(field: string): Error {
    return new DuplicateKeyError(`Cannot store the ${this.label}: another ${this.label} has the same ${field} (unique constraint)`);
  }
}

interface Setting {
  value: unknown;
}

/** A tenant's tables. With `refusal`, they are empty and refuse writes (the tenant does not exist). */
function tenantTables(refusal?: string) {
  return {
    members: new Table<Member>('member', 'id', [], refusal),
    locations: new Table<LocationRecord>('location', 'id', [], refusal),
    classes: new Table<StudioClass>('class', 'id', [], refusal),
    classBookings: new Table<ClassBooking>('class booking', 'id', [['bookingKey', (row) => row.bookingKey]], refusal),
    classWaitlist: new Table<ClassWaitlistEntry>('waitlist entry', 'id', [['waitlistKey', (row) => row.status === 'waiting' ? row.waitlistKey : undefined]], refusal),
    rooms: new Table<Room>('room', 'id', [['name', (row) => `${row.locationId}:${row.name.toLowerCase()}`]], refusal),
    instructors: new Table<Instructor>('instructor', 'id', [], refusal),
    classSubstitutions: new Table<ClassSubstitution>('class substitution', 'id', [['class and date', (row) => row.status === 'cancelled' ? undefined : `${row.classId}:${row.date}`]], refusal),
    enrollments: new Table<EnrollmentRecord>('enrollment', 'id', [['memberId', (row) => row.memberId]], refusal),
    users: new Table<UserAccount>('user', 'id', [['email', (row) => row.email]], refusal),
    sessions: new Table<SessionRecord>('session', 'tokenHash', [], refusal),
    invites: new Table<TenantInviteRecord>('invitation', 'id', [['tokenHash', (row) => row.tokenHash]], refusal),
    settings: new Table<Setting>('setting', 'key', [], refusal),
    accessPasses: new Table<AccessPassRecord>('access pass', 'memberId', [], refusal),
    facilityAssets: new Table<FacilityAsset>('facility asset', 'id', [['tagCode', (row) => row.tagCode]], refusal),
    maintenanceTickets: new Table<MaintenanceTicket>('maintenance ticket', 'id', [], refusal),
    // A slot has at most one confirmed booking.
    orientationRequests: new Table<OrientationRequest>('orientation request', 'id', [
      ['slot', (row) => (row.slotId !== undefined && row.status === 'confirmed' ? row.slotId : undefined)]
    ], refusal),
    maintenanceSchedules: new Table<MaintenanceSchedule>('maintenance schedule', 'id', [], refusal),
    hygieneAreas: new Table<HygieneArea>('hygiene area', 'id', [['name', (row) => `${row.locationId}:${row.name.toLowerCase()}`]], refusal),
    hygieneLogs: new Table<HygieneLog>('hygiene log', 'id', [], refusal),
    perks: new Table<Perk>('perk', 'id', [], refusal),
    loyaltyEntries: new Table<LoyaltyEntry>('loyalty entry', 'id', [], refusal),
    perkCoupons: new Table<PerkCoupon>('perk coupon', 'id', [['code', (row) => row.code]], refusal),
    referralCodes: new Table<ReferralCodeRecord>('referral code', 'id', [['memberId', (row) => row.memberId]], refusal),
    referrals: new Table<Referral>('referral', 'id', [['referredId', (row) => row.referredId]], refusal),
    recoveryServices: new Table<RecoveryService>('recovery service', 'id', [], refusal),
    recoveryBookings: new Table<RecoveryBooking>('recovery booking', 'id', [
      ['slot', (row) => (row.status === 'cancelled' ? undefined : `${row.serviceId}:${row.date}:${row.startTime}:${row.unit}`)]
    ], refusal),
    ptCreditEntries: new Table<PtCreditEntry>('personal-training credit', 'id', [], refusal),
    ptSessions: new Table<PtSession>('personal-training session', 'id', [], refusal),
    roamingRules: new Table<RoamingRule>('roaming rule', 'id', [['route', (row) => `${row.fromLocationId}:${row.toLocationId}`]], refusal),
    networkVisits: new Table<NetworkVisit>('network visit', 'id', [], refusal),
    networkAgreements: new Table<NetworkAgreement>('network agreement', 'id', [
      ['partner', (row) => (row.status === 'ended' ? undefined : row.partnerTenantId)]
    ], refusal),
    memberPayments: new Table<MemberPayment>('member payment', 'id', [['order', (row) => row.providerOrderId]], refusal),
    notifications: new Table<NotificationRecord>('notification', 'id', [['dedupe', (row) => row.dedupeKey]], refusal),
    orientationSlots: new Table<OrientationSlotRecord>('orientation slot', 'id', [], refusal),
    partnerWaivers: new Table<PartnerWaiverRecord>('partner waiver', 'id', [['visitor', (row) => `${row.agreementId}:${row.memberRef}`]], refusal),
    walletPasses: new Table<WalletPassRecord>('wallet pass', 'id', [], refusal)
  };
}

export type TenantTables = ReturnType<typeof tenantTables>;

/** Everything the adapter stores: the platform's records and one set of tables per tenant. */
class MemoryState {
  readonly tenantRecords = new Table<TenantRecord>('tenant', 'id', [['slug', (row) => row.slug]]);
  private readonly tenants = new Map<string, TenantTables>();
  readonly plans = initialPlans(new Table<Plan>('plan', 'code'));
  readonly platformUsers = new Table<PlatformUserRecord>('platform user', 'id', [['email', (row) => row.email]]);
  readonly platformSessions = new Table<SessionRecord>('platform session', 'tokenHash');
  readonly platformAudit = new Table<PlatformAuditEvent>('platform audit event', 'id');
  readonly jobRuns = new Table<JobStatus>('job run', 'name');
  readonly rateLimits = new Table<RateLimitCount>('rate limit count', 'key');
  readonly metrics = new Table<TenantRequestMetric>('tenant request metric', 'key');
  readonly domains = new Table<TenantDomainRecord>('tenant domain', 'domain');

  /** True while any of the tenant's tables holds a row. */
  hasData(tenantId: string): boolean {
    const tables = this.tenants.get(tenantId);
    return tables !== undefined && Object.values(tables).some((table) => table.count() > 0);
  }

  /** The tenant's tables; while the tenant does not exist, empty tables that refuse writes. */
  tables(tenantId: string): TenantTables {
    if (!this.tenantRecords.has(tenantId)) return tenantTables(`tenant ${tenantId} does not exist (foreign key)`);
    let tables = this.tenants.get(tenantId);
    if (!tables) {
      tables = tenantTables();
      this.tenants.set(tenantId, tables);
    }
    return tables;
  }
}

// ---------------------------------------------------------------------------------------------------
// Repositories

export type TablesFor = (ctx: TenantContext) => TenantTables;

function tenantRepository(table: Table<TenantRecord>, plans: Table<Plan>, metrics: Table<TenantRequestMetric>, domains: Table<TenantDomainRecord>, hasData: (id: string) => boolean, journal: Journal): TenantRepository {
  const planExists = (code: string) => {
    if (!plans.has(code)) throw new Error(`Cannot store the tenant: plan ${code} does not exist (foreign key)`);
  };
  return {
    async list() { return table.all(); },
    async findById(id) { return table.get(id); },
    async findBySlug(slug) { return table.findOne((tenant) => tenant.slug === slug); },
    async insert(tenant) {
      planExists(tenant.planCode);
      table.insert(tenant.id, tenant, journal);
    },
    async update(id, changes) {
      if (changes.planCode !== undefined) planExists(changes.planCode);
      table.update(id, (tenant) => ({ ...tenant, ...changes }), journal);
    },
    async delete(id) {
      if (hasData(id)) throw new Error(`Cannot remove tenant ${id}: its data still references it (foreign key)`);
      // Its metrics go with it (ON DELETE CASCADE in PostgreSQL).
      for (const metric of metrics.find((row) => row.tenantId === id)) metrics.delete(metricKey(metric.tenantId, metric.hour), journal);
      // So do its domains.
      domains.deleteWhere((row) => row.tenantId === id, journal);
      table.delete(id, journal);
    }
  };
}

function tenantDataRepository(tables: TablesFor, journal: Journal): TenantDataRepository {
  return {
    async exportAll(ctx) {
      const own = tables(ctx);
      const dump = Object.fromEntries(Object.entries(own).map(([name, table]) => [name, (table as Table<object>).all()])) as TenantDataDump;
      // Settings as PostgreSQL stores them: a key and a value.
      dump.settings = own.settings.entries().map(([key, { value }]) => ({ key, value }));
      return dump;
    },
    async deleteAll(ctx) {
      for (const table of Object.values(tables(ctx)) as Array<Table<object>>) table.deleteWhere(() => true, journal);
    }
  };
}

function memberRepository(tables: TablesFor, journal: Journal): MemberRepository {
  const t = (ctx: TenantContext) => tables(ctx).members;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async findByIds(ctx, ids) { return t(ctx).find((member) => ids.includes(member.id)); },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, member) { t(ctx).insert(member.id, member, journal); },
    async insertMany(ctx, members) {
      const table = t(ctx);
      allOrNothing(journal, (local) => {
        for (const member of members) table.insert(member.id, member, local);
      });
    },
    async save(ctx, member) { t(ctx).update(member.id, () => member, journal); },
    async delete(ctx, id) { return t(ctx).delete(id, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

/** Records that name a location; it must be one of their tenant's (a foreign key on PostgreSQL). */
function located(tables: TenantTables, record: { locationId?: string }, label: string): void {
  if (record.locationId === undefined || !tables.locations.has(record.locationId)) {
    throw new Error(`Cannot store the ${label}: location ${record.locationId} is not one of the tenant's locations (foreign key)`);
  }
}

function locationRepository(tables: TablesFor, journal: Journal): LocationRepository {
  const t = (ctx: TenantContext) => tables(ctx).locations;
  return {
    async list(ctx) {
      return t(ctx).all().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, location) { t(ctx).insert(location.id, location, journal); },
    async save(ctx, location) { t(ctx).update(location.id, () => location, journal); },
    async deleteAll(ctx) {
      const all = tables(ctx);
      if (LOCATED.some((name) => all[name].count() > 0)) {
        throw new Error('Cannot delete the locations: classes, rooms, facility records, or cleaning records name them (foreign key)');
      }
      const { locations } = all;
      locations.deleteWhere(() => true, journal);
    }
  };
}

/** The tables whose records belong to one location. */
const LOCATED = [
  'classes', 'rooms', 'facilityAssets', 'maintenanceTickets', 'maintenanceSchedules', 'hygieneAreas', 'hygieneLogs', 'recoveryServices',
  'recoveryBookings', 'ptSessions'
] as const;

/** What PostgreSQL checks on every class written: its location, that its room is there, and that the room is free. */
function checkClass(tables: TenantTables, cls: StudioClass): void {
  located(tables, cls, 'class');
  if (cls.roomId !== undefined && tables.rooms.get(cls.roomId)?.locationId !== cls.locationId) {
    throw new Error(`Cannot store the class: room ${cls.roomId} is not at its location (foreign key)`);
  }
  const other = roomClash(cls, tables.classes.all());
  if (other) throw new RoomConflictError(`Cannot store the class: class ${other.id} uses room ${cls.roomId} at the same time`);
}

function classRepository(tables: TablesFor, journal: Journal): ClassRepository {
  const t = (ctx: TenantContext) => tables(ctx).classes;
  return {
    async list(ctx, filter) {
      const category = filter?.category;
      return category ? t(ctx).find((cls) => cls.category === category) : t(ctx).all();
    },
    async findById(ctx, id) { return t(ctx).get(id); },
    async reserveSpot(ctx, id) {
      return t(ctx).update(id, (cls) => (cls.spotsLeft > 0 && cls.cancelledAt === undefined ? { ...cls, spotsLeft: cls.spotsLeft - 1 } : null), journal);
    },
    async releaseSpot(ctx, id) {
      return t(ctx).update(id, (cls) => (cls.spotsLeft < cls.capacity ? { ...cls, spotsLeft: cls.spotsLeft + 1 } : null), journal);
    },
    async count(ctx) { return t(ctx).count(); },
    async insertMany(ctx, classes) {
      const all = tables(ctx);
      allOrNothing(journal, (local) => {
        for (const cls of classes) {
          checkClass(all, cls);
          all.classes.insert(cls.id, cls, local);
        }
      });
    },
    async save(ctx, cls) {
      const all = tables(ctx);
      all.classes.update(cls.id, () => {
        checkClass(all, cls);
        return cls;
      }, journal);
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function roomRepository(tables: TablesFor, journal: Journal): RoomRepository {
  const t = (ctx: TenantContext) => tables(ctx).rooms;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async insertMany(ctx, rooms) {
      const all = tables(ctx);
      allOrNothing(journal, (local) => {
        for (const room of rooms) {
          located(all, room, 'room');
          all.rooms.insert(room.id, room, local);
        }
      });
    },
    async save(ctx, room) {
      const all = tables(ctx);
      all.rooms.update(room.id, (stored) => {
        located(all, room, 'room');
        if (stored.locationId !== room.locationId && all.classes.column((cls) => cls.roomId).includes(room.id)) {
          throw new Error(`Cannot move room ${room.id}: a class names it (foreign key)`);
        }
        return room;
      }, journal);
    },
    async deleteAll(ctx) {
      const { classes, rooms } = tables(ctx);
      if (classes.column((cls) => cls.roomId).some((roomId) => roomId !== undefined)) {
        throw new Error('Cannot delete the rooms: classes name them (foreign key)');
      }
      rooms.deleteWhere(() => true, journal);
    }
  };
}

function instructorRepository(tables: TablesFor, journal: Journal): InstructorRepository {
  const t = (ctx: TenantContext) => tables(ctx).instructors;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async insertMany(ctx, instructors) {
      const table = t(ctx);
      allOrNothing(journal, (local) => {
        for (const instructor of instructors) table.insert(instructor.id, instructor, local);
      });
    },
    async save(ctx, instructor) { t(ctx).update(instructor.id, () => instructor, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function classSubstitutionRepository(tables: TablesFor, journal: Journal): ClassSubstitutionRepository {
  const t = (ctx: TenantContext) => tables(ctx).classSubstitutions;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async insert(ctx, substitution) { t(ctx).insert(substitution.id, substitution, journal); },
    async save(ctx, substitution) { t(ctx).update(substitution.id, () => substitution, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function classBookingRepository(tables: TablesFor, journal: Journal): ClassBookingRepository {
  const t = (ctx: TenantContext) => tables(ctx).classBookings;
  return {
    async list(ctx) { return t(ctx).all(); },
    async listForMember(ctx, memberId) { return t(ctx).find((booking) => booking.memberId === memberId); },
    async findForMember(ctx, memberId, classId) {
      const key = reservationKey(memberId, classId);
      return t(ctx).findOne((booking) => booking.bookingKey === key);
    },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, booking) { t(ctx).insert(booking.id, booking, journal); },
    async delete(ctx, id) { t(ctx).delete(id, journal); },
    async claimCancellation(ctx, id) {
      return t(ctx).update(id, (booking) => (booking.cancellationStarted ? null : { ...booking, cancellationStarted: true }), journal);
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function classWaitlistRepository(tables: TablesFor, journal: Journal): ClassWaitlistRepository {
  const t = (ctx: TenantContext) => tables(ctx).classWaitlist;
  return {
    async list(ctx) { return t(ctx).all(); },
    async listWaiting(ctx, classId) {
      return t(ctx)
        .find((entry) => entry.classId === classId && entry.status === 'waiting')
        .sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime());
    },
    async listWaitingForMember(ctx, memberId) {
      return t(ctx).find((entry) => entry.memberId === memberId && entry.status === 'waiting');
    },
    async findForMember(ctx, memberId, classId) {
      const entries = t(ctx).find((entry) => entry.memberId === memberId && entry.classId === classId);
      const waiting = entries.find((entry) => entry.status === 'waiting');
      if (waiting) return waiting;
      return entries.sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())[0] ?? null;
    },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, entry) { t(ctx).insert(entry.id, entry, journal); },
    async markCancelled(ctx, id, cancelledAt) {
      t(ctx).update(id, (entry) => ({ ...entry, status: 'cancelled', cancelledAt }), journal);
    },
    async markPromoted(ctx, id, promotedAt) {
      t(ctx).update(id, (entry) => ({ ...entry, status: 'promoted', position: 0, promotedAt }), journal);
    },
    async deleteForMember(ctx, memberId) { t(ctx).deleteWhere((entry) => entry.memberId === memberId, journal); },
    async setPosition(ctx, id, position) {
      t(ctx).update(id, (entry) => ({ ...entry, position }), journal);
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function enrollmentRepository(tables: TablesFor, journal: Journal): EnrollmentRepository {
  const t = (ctx: TenantContext) => tables(ctx).enrollments;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findByMember(ctx, memberId) { return t(ctx).findOne((enrollment) => enrollment.memberId === memberId); },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, enrollment) { t(ctx).insert(enrollment.id, enrollment, journal); },
    async save(ctx, enrollment) { t(ctx).update(enrollment.id, () => enrollment, journal); },
    async delete(ctx, id) { t(ctx).delete(id, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function userRepository(tables: TablesFor, journal: Journal): UserRepository {
  const t = (ctx: TenantContext) => tables(ctx).users;
  return {
    async list(ctx) { return t(ctx).all(); },
    async listByRoles(ctx, roles) { return t(ctx).find((user) => roles.includes(user.role)); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async findActiveById(ctx, id) { return t(ctx).findOne((user) => user.id === id && user.active); },
    async findByEmail(ctx, email) { return t(ctx).findOne((user) => user.email === email); },
    async findActiveByEmail(ctx, email) { return t(ctx).findOne((user) => user.email === email && user.active); },
    async findByMemberId(ctx, memberId) { return t(ctx).findOne((user) => user.memberId === memberId); },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, user) { t(ctx).insert(user.id, user, journal); },
    async save(ctx, user) { t(ctx).update(user.id, () => user, journal); },
    async delete(ctx, id) { t(ctx).delete(id, journal); }
  };
}

function inviteRepository(tables: TablesFor, journal: Journal): TenantInviteRepository {
  const t = (ctx: TenantContext) => tables(ctx).invites;
  return {
    async insert(ctx, invite) { t(ctx).insert(invite.id, invite, journal); },
    async findByTokenHash(ctx, tokenHash) { return t(ctx).findOne((invite) => invite.tokenHash === tokenHash); },
    async listOpen(ctx, now) {
      return t(ctx).find((invite) => isOpenInvite(invite, now))
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
    },
    async claim(ctx, id, now) {
      return t(ctx).update(id, (invite) => (isOpenInvite(invite, now) ? { ...invite, usedAt: now } : null), journal);
    },
    async delete(ctx, id) { t(ctx).delete(id, journal); }
  };
}

function sessionRepository(tables: TablesFor, journal: Journal): SessionRepository {
  const t = (ctx: TenantContext) => tables(ctx).sessions;
  return {
    async insert(ctx, session) { t(ctx).insert(session.tokenHash, session, journal); },
    async findByTokenHash(ctx, tokenHash) { return t(ctx).get(tokenHash); },
    async deleteByTokenHash(ctx, tokenHash) { t(ctx).delete(tokenHash, journal); },
    async deleteForUser(ctx, userId) { t(ctx).deleteWhere((session) => session.userId === userId, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); },
    async deleteExpiredForUser(ctx, userId, now) {
      t(ctx).deleteWhere((session) => session.userId === userId && session.expiresAt < now, journal);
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

function settingValue(table: Table<Setting>, key: string): any {
  return table.get(key)?.value ?? null;
}

function settingsRepository(tables: TablesFor, journal: Journal): TenantSettingsRepository {
  const t = (ctx: TenantContext) => tables(ctx).settings;
  return {
    async getBranding(ctx) { return settingValue(t(ctx), BRANDING_KEY) as Partial<Branding> | null; },
    async saveBranding(ctx, value) { t(ctx).upsert(BRANDING_KEY, { value }, journal); },
    async getAccessPassKey(ctx) { return settingValue(t(ctx), ACCESS_PASS_KEY) as string | null; },
    async insertAccessPassKey(ctx, value) { t(ctx).insert(ACCESS_PASS_KEY, { value }, journal); },
    async deleteAccessPassKey(ctx) { t(ctx).delete(ACCESS_PASS_KEY, journal); },
    async getStudioProfile(ctx) { return settingValue(t(ctx), STUDIO_PROFILE_KEY) as StudioProfile | null; },
    async saveStudioProfile(ctx, value) { t(ctx).upsert(STUDIO_PROFILE_KEY, { value }, journal); },
    async getSetupProgress(ctx) { return settingValue(t(ctx), SETUP_PROGRESS_KEY) as SetupProgress | null; },
    async saveSetupProgress(ctx, value) { t(ctx).upsert(SETUP_PROGRESS_KEY, { value }, journal); },
    async getOfferingPolicy(ctx) { return settingValue(t(ctx), OFFERING_POLICY_KEY) as OfferingPolicy | null; },
    async saveOfferingPolicy(ctx, value) { t(ctx).upsert(OFFERING_POLICY_KEY, { value }, journal); },
    async getMembershipPricing(ctx) { return settingValue(t(ctx), MEMBERSHIP_PRICING_KEY) as MembershipPricingUpdate | null; },
    async saveMembershipPricing(ctx, value) { t(ctx).upsert(MEMBERSHIP_PRICING_KEY, { value }, journal); },
    async getWaiver(ctx) { return settingValue(t(ctx), WAIVER_KEY) as StoredWaiver | null; },
    async saveWaiver(ctx, value) { t(ctx).upsert(WAIVER_KEY, { value }, journal); },
    async getPaymentGateway(ctx) { return settingValue(t(ctx), PAYMENT_GATEWAY_KEY) as StoredPaymentGateway | null; },
    async savePaymentGateway(ctx, value) { t(ctx).upsert(PAYMENT_GATEWAY_KEY, { value }, journal); },
    async deletePaymentGateway(ctx) { t(ctx).delete(PAYMENT_GATEWAY_KEY, journal); }
  };
}

interface RateLimitCount {
  key: string;
  windowStart: string;
  count: number;
}

const counterKey = (key: string, windowStart: string) => `${key}|${windowStart}`;
const metricKey = (tenantId: string, hour: string) => `${tenantId}|${hour}`;

function rateLimitRepository(table: Table<RateLimitCount>, journal: Journal): RateLimitRepository {
  return {
    async hit(key, windowStart) {
      const count = (table.get(counterKey(key, windowStart))?.count ?? 0) + 1;
      table.upsert(counterKey(key, windowStart), { key, windowStart, count }, journal);
      return count;
    },
    async count(key, windowStart) { return table.get(counterKey(key, windowStart))?.count ?? 0; },
    async clear(key) {
      for (const row of table.find((counter) => counter.key === key)) table.delete(counterKey(row.key, row.windowStart), journal);
    },
    async deleteBefore(time) {
      for (const row of table.find((counter) => counter.windowStart < time)) table.delete(counterKey(row.key, row.windowStart), journal);
    }
  };
}

function domainRepository(table: Table<TenantDomainRecord>, tenants: Table<TenantRecord>, journal: Journal): TenantDomainRepository {
  return {
    async listForTenant(tenantId) {
      return table.find((row) => row.tenantId === tenantId).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.domain.localeCompare(b.domain));
    },
    async findByDomain(domain) { return table.get(domain); },
    async insert(record) {
      if (!tenants.has(record.tenantId)) throw new Error(`Cannot store the domain: tenant ${record.tenantId} does not exist (foreign key)`);
      table.insert(record.domain, record, journal);
    },
    async save(record) { table.update(record.domain, () => record, journal); },
    async delete(domain) { table.delete(domain, journal); }
  };
}

function metricsRepository(table: Table<TenantRequestMetric>, journal: Journal): MetricsRepository {
  return {
    async recordRequest(tenantId, hour, isError) {
      const current = table.get(metricKey(tenantId, hour)) ?? { tenantId, hour, requests: 0, errors: 0 };
      table.upsert(metricKey(tenantId, hour), { ...current, requests: current.requests + 1, errors: current.errors + (isError ? 1 : 0) }, journal);
    },
    async listForTenant(tenantId, since) {
      return table.find((row) => row.tenantId === tenantId && row.hour >= since).sort((a, b) => a.hour.localeCompare(b.hour));
    },
    async deleteBefore(hour) {
      for (const row of table.find((metric) => metric.hour < hour)) table.delete(metricKey(row.tenantId, row.hour), journal);
    },
    async deleteForTenant(tenantId) {
      for (const row of table.find((metric) => metric.tenantId === tenantId)) table.delete(metricKey(row.tenantId, row.hour), journal);
    }
  };
}

function jobRunRepository(table: Table<JobStatus>, journal: Journal): JobRunRepository {
  return {
    async record(run) {
      const lastSucceededAt = run.outcome === 'succeeded' ? run.finishedAt : table.get(run.name)?.lastSucceededAt ?? null;
      table.upsert(run.name, { name: run.name, lastRun: run, lastSucceededAt }, journal);
    },
    async list() { return table.all(); }
  };
}

function accessPassRepository(tables: TablesFor, journal: Journal): AccessPassRepository {
  const t = (ctx: TenantContext) => tables(ctx).accessPasses;
  const unconsumed = (memberId: string, tokenHash: string) => (pass: AccessPassRecord) =>
    pass.memberId === memberId && pass.tokenHash === tokenHash && !pass.consumed;
  return {
    async count(ctx) { return t(ctx).count(); },
    async issue(ctx, { memberId, tokenHash, expiresAt }) {
      t(ctx).upsert(memberId, { memberId, tokenHash, expiresAt, consumed: false }, journal);
    },
    async findUnconsumed(ctx, memberId, tokenHash) { return t(ctx).findOne(unconsumed(memberId, tokenHash)); },
    async consume(ctx, memberId, tokenHash) {
      const match = unconsumed(memberId, tokenHash);
      return t(ctx).update(memberId, (pass) => (match(pass) ? { ...pass, consumed: true } : null), journal);
    },
    async deleteForMember(ctx, memberId) { t(ctx).delete(memberId, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function facilityAssetRepository(tables: TablesFor, journal: Journal): FacilityAssetRepository {
  const t = (ctx: TenantContext) => tables(ctx).facilityAssets;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async count(ctx) { return t(ctx).count(); },
    async insertMany(ctx, assets) {
      const all = tables(ctx);
      allOrNothing(journal, (local) => {
        for (const asset of assets) {
          located(all, asset, 'facility asset');
          all.facilityAssets.insert(asset.id, asset, local);
        }
      });
    },
    async setStatus(ctx, id, status, updatedAt) {
      t(ctx).update(id, (asset) => ({ ...asset, status, updatedAt }), journal);
    },
    async save(ctx, asset) {
      const all = tables(ctx);
      all.facilityAssets.update(asset.id, () => {
        located(all, asset, 'facility asset');
        return asset;
      }, journal);
    },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function maintenanceTicketRepository(tables: TablesFor, journal: Journal): MaintenanceTicketRepository {
  const t = (ctx: TenantContext) => tables(ctx).maintenanceTickets;
  return {
    async list(ctx) { return t(ctx).all(); },
    async findById(ctx, id) { return t(ctx).get(id); },
    async count(ctx) { return t(ctx).count(); },
    async insert(ctx, ticket) {
      const all = tables(ctx);
      located(all, ticket, 'maintenance ticket');
      all.maintenanceTickets.insert(ticket.id, ticket, journal);
    },
    async insertMany(ctx, tickets) {
      const all = tables(ctx);
      allOrNothing(journal, (local) => {
        for (const ticket of tickets) {
          located(all, ticket, 'maintenance ticket');
          all.maintenanceTickets.insert(ticket.id, ticket, local);
        }
      });
    },
    async update(ctx, id, changes) { t(ctx).update(id, (ticket) => ({ ...ticket, ...changes }), journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

function orientationRequestRepository(tables: TablesFor, journal: Journal): OrientationRequestRepository {
  const t = (ctx: TenantContext) => tables(ctx).orientationRequests;
  return {
    async list(ctx) { return t(ctx).all(); },
    async listForMember(ctx, memberId) { return t(ctx).find((request) => request.memberId === memberId); },
    async findPendingForMember(ctx, memberId) {
      return t(ctx).findOne((request) => request.memberId === memberId && request.status === 'pending');
    },
    async findPending(ctx, id, memberId) {
      return t(ctx).findOne((request) =>
        request.id === id && request.status === 'pending' && (memberId === undefined || request.memberId === memberId));
    },
    async insert(ctx, request) { t(ctx).insert(request.id, request, journal); },
    async save(ctx, request) { t(ctx).update(request.id, () => request, journal); },
    async deleteForMember(ctx, memberId) { t(ctx).deleteWhere((request) => request.memberId === memberId, journal); },
    async deleteAll(ctx) { t(ctx).deleteWhere(() => true, journal); }
  };
}

/**
 * A kind of record that needs only list, find, insert, save, and delete. `check` is what PostgreSQL checks on every
 * row written, beyond the keys and references every write is checked for.
 */
function recordRepository<T extends { id: string }>(
  tables: TablesFor, journal: Journal, pick: (all: TenantTables) => Table<T>, check: (all: TenantTables, record: T) => void
): RecordRepository<T> {
  return {
    async list(ctx) { return pick(tables(ctx)).all(); },
    async findById(ctx, id) { return pick(tables(ctx)).get(id); },
    async insert(ctx, record) {
      const all = tables(ctx);
      check(all, record);
      pick(all).insert(record.id, record, journal);
    },
    async save(ctx, record) {
      const all = tables(ctx);
      pick(all).update(record.id, () => {
        check(all, record);
        return record;
      }, journal);
    },
    async delete(ctx, id) { return pick(tables(ctx)).delete(id, journal); },
    async deleteAll(ctx) { pick(tables(ctx)).deleteWhere(() => true, journal); }
  };
}

/** Records at one location: PostgreSQL refuses a location that is not the tenant's. */
const atLocation = (label: string) => <T extends { locationId?: string }>(all: TenantTables, record: T): void => located(all, record, label);
/** Records with no check beyond their keys and references. */
const unchecked = (): void => undefined;

function memberRecordRepository<T extends { id: string; memberId: string }>(
  tables: TablesFor, journal: Journal, pick: (all: TenantTables) => Table<T>, check: (all: TenantTables, record: T) => void = unchecked
): MemberRecordRepository<T> {
  return {
    ...recordRepository(tables, journal, pick, check),
    async listForMember(ctx, memberId) { return pick(tables(ctx)).find((row) => row.memberId === memberId); },
    async deleteForMember(ctx, memberId) { pick(tables(ctx)).deleteWhere((row) => row.memberId === memberId, journal); }
  };
}

// ---------------------------------------------------------------------------------------------------
// References between a tenant's records (the deferred foreign keys on PostgreSQL)

/** Each is checked when a write's transaction ends: after a write outside a unit of work, or at the unit of work's end. */
const REFERENCES = [
  ['classBookings', 'memberId', 'members'],
  ['classBookings', 'classId', 'classes'],
  ['classWaitlist', 'memberId', 'members'],
  ['classWaitlist', 'classId', 'classes'],
  ['accessPasses', 'memberId', 'members'],
  ['orientationRequests', 'memberId', 'members'],
  ['maintenanceTickets', 'assetId', 'facilityAssets'],
  ['classes', 'instructorId', 'instructors'],
  ['classSubstitutions', 'classId', 'classes'],
  ['classSubstitutions', 'instructorId', 'instructors'],
  ['classSubstitutions', 'substituteId', 'instructors'],
  ['maintenanceSchedules', 'assetId', 'facilityAssets'],
  ['hygieneLogs', 'areaId', 'hygieneAreas'],
  ['loyaltyEntries', 'memberId', 'members'],
  ['walletPasses', 'memberId', 'members'],
  ['perkCoupons', 'memberId', 'members'],
  ['perkCoupons', 'perkId', 'perks'],
  ['referralCodes', 'memberId', 'members'],
  ['referrals', 'referrerId', 'members'],
  ['referrals', 'referredId', 'members'],
  ['recoveryBookings', 'memberId', 'members'],
  ['recoveryBookings', 'serviceId', 'recoveryServices'],
  ['ptCreditEntries', 'memberId', 'members'],
  ['ptSessions', 'memberId', 'members'],
  ['ptSessions', 'instructorId', 'instructors'],
  ['roamingRules', 'fromLocationId', 'locations'],
  ['roamingRules', 'toLocationId', 'locations']
] as const;

/** The tenant's broken references, one "<table>.<field> <value>" per referring row. A missing value refers to nothing. */
function brokenReferences(tables: TenantTables): string[] {
  return REFERENCES.flatMap(([child, field, parent]) =>
    (tables[child] as Table<object>).column((row) => (row as Record<string, unknown>)[field])
      .filter((value) => value !== undefined && value !== null && !tables[parent].has(value as string))
      .map((value) => `${child}.${field} ${value}`));
}

function referenceError(broken: readonly string[]): Error {
  return new Error(`Cannot store the change: ${broken.join(', ')} names a record that does not exist (foreign key)`);
}

/** The references in `after` that `before` did not already have (as many times). */
function addedReferences(before: readonly string[], after: readonly string[]): string[] {
  const remaining = [...before];
  return after.filter((reference) => {
    const index = remaining.indexOf(reference);
    if (index === -1) return true;
    remaining.splice(index, 1);
    return false;
  });
}

/** The journal of the repository call outside a unit of work that is running now, if any. */
class StatementJournal implements Journal {
  current: UndoLog | null = null;

  record(undo: () => void): void {
    this.current?.record(undo);
  }
}

/**
 * The repositories outside units of work: each call is a transaction of its own. Its writes are recorded and
 * undone when it leaves a reference broken that was not broken before (another tenant's unit of work, or this
 * tenant's, may be half done). Repository bodies run synchronously, so no other call's writes interleave.
 */
function autocommitRepositories(state: MemoryState): Repositories {
  const statement = new StatementJournal();
  const repos = createRepositories(state, statement);
  const platform = new Set(['tenants', 'plans', 'platformUsers', 'platformSessions', 'platformAudit', 'jobRuns', 'rateLimits', 'metrics', 'domains']);
  const wrapped: Record<string, Record<string, unknown>> = {};
  for (const [name, repository] of Object.entries(repos)) {
    if (platform.has(name)) {
      wrapped[name] = repository;
      continue;
    }
    wrapped[name] = Object.fromEntries(Object.entries(repository).map(([method, call]) => [method, (ctx: TenantContext, ...rest: unknown[]) => {
      const before = brokenReferences(state.tables(ctx.tenantId));
      const log = new UndoLog();
      statement.current = log;
      const result = (call as (...args: unknown[]) => Promise<unknown>)(ctx, ...rest);
      statement.current = null;
      const added = addedReferences(before, brokenReferences(state.tables(ctx.tenantId)));
      if (added.length > 0) {
        log.rollback();
        return Promise.reject(referenceError(added));
      }
      return result;
    }]));
  }
  return wrapped as unknown as Repositories;
}

/**
 * The repositories over the state. `journal` records their writes for a rollback. With `boundTenant`
 * (inside a unit of work), they serve only that tenant, or no tenant when it is null (the platform's own).
 */
function createRepositories(state: MemoryState, journal: Journal, boundTenant?: string | null): Repositories {
  const tables: TablesFor = (ctx) => {
    if (boundTenant !== undefined && ctx.tenantId !== boundTenant) {
      throw new Error(`This unit of work belongs to ${boundTenant === null ? 'the platform' : `tenant ${boundTenant}`}; tenant ${ctx.tenantId} cannot use it`);
    }
    return state.tables(ctx.tenantId);
  };
  return {
    tenants: tenantRepository(state.tenantRecords, state.plans, state.metrics, state.domains, (id) => state.hasData(id), journal),
    domains: domainRepository(state.domains, state.tenantRecords, journal),
    tenantData: tenantDataRepository(tables, journal),
    plans: planRepository(state.plans, journal),
    jobRuns: jobRunRepository(state.jobRuns, journal),
    rateLimits: rateLimitRepository(state.rateLimits, journal),
    metrics: metricsRepository(state.metrics, journal),
    usage: tenantUsageRepository(tables),
    platformUsers: platformUserRepository(state.platformUsers, journal),
    platformSessions: platformSessionRepository(state.platformSessions, journal),
    platformAudit: platformAuditRepository(state.platformAudit, journal),
    members: memberRepository(tables, journal),
    locations: locationRepository(tables, journal),
    classes: classRepository(tables, journal),
    classBookings: classBookingRepository(tables, journal),
    classWaitlist: classWaitlistRepository(tables, journal),
    rooms: roomRepository(tables, journal),
    instructors: instructorRepository(tables, journal),
    classSubstitutions: classSubstitutionRepository(tables, journal),
    enrollments: enrollmentRepository(tables, journal),
    users: userRepository(tables, journal),
    sessions: sessionRepository(tables, journal),
    invites: inviteRepository(tables, journal),
    settings: settingsRepository(tables, journal),
    accessPasses: accessPassRepository(tables, journal),
    facilityAssets: facilityAssetRepository(tables, journal),
    maintenanceTickets: maintenanceTicketRepository(tables, journal),
    orientationRequests: orientationRequestRepository(tables, journal),
    maintenanceSchedules: recordRepository(tables, journal, (all) => all.maintenanceSchedules, atLocation('maintenance schedule')),
    hygieneAreas: recordRepository(tables, journal, (all) => all.hygieneAreas, atLocation('hygiene area')),
    hygieneLogs: recordRepository(tables, journal, (all) => all.hygieneLogs, atLocation('hygiene log')),
    perks: recordRepository(tables, journal, (all) => all.perks, unchecked),
    loyaltyEntries: memberRecordRepository(tables, journal, (all) => all.loyaltyEntries),
    perkCoupons: memberRecordRepository(tables, journal, (all) => all.perkCoupons),
    referralCodes: memberRecordRepository(tables, journal, (all) => all.referralCodes),
    referrals: recordRepository(tables, journal, (all) => all.referrals, unchecked),
    recoveryServices: recordRepository(tables, journal, (all) => all.recoveryServices, atLocation('recovery service')),
    recoveryBookings: memberRecordRepository(tables, journal, (all) => all.recoveryBookings, atLocation('recovery booking')),
    ptCreditEntries: memberRecordRepository(tables, journal, (all) => all.ptCreditEntries),
    ptSessions: memberRecordRepository(tables, journal, (all) => all.ptSessions, atLocation('personal-training session')),
    roamingRules: recordRepository(tables, journal, (all) => all.roamingRules, unchecked),
    networkVisits: recordRepository(tables, journal, (all) => all.networkVisits, unchecked),
    networkAgreements: recordRepository(tables, journal, (all) => all.networkAgreements, unchecked),
    memberPayments: recordRepository(tables, journal, (all) => all.memberPayments, unchecked),
    notifications: recordRepository(tables, journal, (all) => all.notifications, unchecked),
    orientationSlots: recordRepository(tables, journal, (all) => all.orientationSlots, unchecked),
    partnerWaivers: recordRepository(tables, journal, (all) => all.partnerWaivers, unchecked),
    walletPasses: memberRecordRepository(tables, journal, (all) => all.walletPasses)
  };
}

/** Runs a tenant's (or the platform's) units of work one at a time, and undoes all of a unit of work's writes when it fails. */
function transactionalUnitOfWork(state: MemoryState): UnitOfWork {
  const tails = new Map<string | null, Promise<void>>();
  const inUnitOfWork = new AsyncLocalStorage<true>();
  async function run<T>(tenantId: string | null, work: (repos: Repositories) => Promise<T>): Promise<T> {
    // It would wait for itself forever.
    if (inUnitOfWork.getStore()) throw new Error('A unit of work cannot start inside another one');
    const previous = tails.get(tenantId) ?? Promise.resolve();
    let release!: () => void;
    tails.set(tenantId, new Promise<void>((resolve) => {
      release = resolve;
    }));
    await previous;
    const log = new UndoLog();
    try {
      const result = await inUnitOfWork.run(true, () => work(createRepositories(state, log, tenantId)));
      // The end of the transaction: its references must hold now, whatever order its steps came in.
      const broken = tenantId === null ? [] : brokenReferences(state.tables(tenantId));
      if (broken.length > 0) throw referenceError(broken);
      return result;
    } catch (error) {
      log.rollback();
      throw error;
    } finally {
      release();
    }
  }
  return {
    run: (ctx, work) => run(ctx.tenantId, work),
    runPlatform: (work) => run(null, work)
  };
}

export function createMemoryPersistence(): Persistence {
  const state = new MemoryState();
  return {
    name: 'In-memory',
    description: 'In-memory store (data is lost when the process exits)',
    location: 'process memory',
    repositories: autocommitRepositories(state),
    unitOfWork: transactionalUnitOfWork(state),
    async init() {},
    // No migrations: the tables are made in code.
    async schemaVersion() { return null; },
    async close() {}
  };
}
