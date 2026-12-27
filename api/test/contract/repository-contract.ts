// The shared repository contract suite (docs/solution-architecture.md §5.1). It tests the guarantees the
// persistence ports promise (api/src/application/persistence.ts) through the ports alone, so it runs
// unchanged against every adapter. An adapter is done only when it passes. Each adapter has a small test
// file in this folder that calls repositoryContract() with a factory for an empty store.
//
// Records come from the demo seed where one exists, so whole, nested documents must survive the round trip.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DuplicateKeyError,
  type NotificationRecord, type OrientationSlotRecord, type PartnerWaiverRecord,
  reservationKey,
  RoomConflictError,
  TENANT_COLLECTIONS,
  type ClassBooking,
  type EnrollmentRecord,
  type LocationRecord,
  type Persistence,
  type Repositories,
  type SessionRecord,
  type TenantInviteRecord,
  type TenantRecord,
  type UserAccount
} from '../../src/application/persistence.js';
import { systemContext, type TenantContext } from '../../src/application/tenancy.js';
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
  OrientationRequest,
  Perk,
  PerkCoupon,
  MemberPayment,
  NetworkAgreement,
  NetworkVisit,
  PtCreditEntry,
  PtSession,
  RecoveryBooking,
  RecoveryService,
  Referral,
  RoamingRule,
  Room,
  StudioClass,
  StudioDetails
} from '../../src/types.js';
import { getStudio, saveStudio } from '../../src/application/studio.js';
import { tenantRecord } from '../helpers/tenants.js';

export interface ContractAdapter {
  /** A new, empty store. Every adapter holds any number of tenants and rolls back failed units of work. */
  create(): Promise<Persistence>;
}

const SEEDS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/seeds/demo');
const seed = <T>(file: string): T => JSON.parse(fs.readFileSync(path.join(SEEDS, file), 'utf-8')) as T;
const seedMembers = seed<Member[]>('members.json');
const seedStudio = seed<StudioDetails>('studio.json');
// Every tenant gets this main location before each test (see beforeEach); the seeded records name it.
const MAIN = 'LOC-MAIN';
const atMain = <T extends object>(records: T[]): T[] => records.map((record) => ({ ...record, locationId: MAIN }));
const seedClasses = atMain(seedStudio.classes);
const seedAssets = atMain(seedStudio.facilityAssets as FacilityAsset[]);
const seedTickets = atMain(seedStudio.maintenanceTickets as MaintenanceTicket[]);

const ctx = systemContext('contract');
const tenantB: TenantContext = { ...ctx, tenantId: '00000000-0000-4000-8000-0000000000b2' };

const byId = <T extends { id: string }>(records: T[]): T[] => [...records].sort((a, b) => a.id.localeCompare(b.id));
const ids = (records: Array<{ id: string }>): string[] => records.map((record) => record.id).sort();

/** How many of the promises fulfilled, and what they fulfilled with. */
async function settle<T>(attempts: Array<Promise<T>>): Promise<{ fulfilled: T[]; rejected: number }> {
  const results = await Promise.allSettled(attempts);
  const fulfilled = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  return { fulfilled, rejected: results.length - fulfilled.length };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function studioClass(id: string, overrides: Partial<StudioClass> = {}): StudioClass {
  return { ...seedClasses[0], id, ...overrides };
}

function maintenanceSchedule(id: string, overrides: Partial<MaintenanceSchedule> = {}): MaintenanceSchedule {
  return {
    id, locationId: MAIN, assetId: seedAssets[0].id, title: 'Belt check', intervalDays: 30, checklist: ['Check the belt', 'Lubricate the deck'],
    nextDueOn: '2026-12-10', active: true, createdAt: '2026-12-01T00:00:00.000Z',
    completions: [{ completedOn: '2026-11-10', at: '2026-11-10T09:00:00.000Z', by: 'staff@example.test', notes: 'Fine', photoUrls: [] }],
    ...overrides
  };
}

function hygieneArea(id: string, overrides: Partial<HygieneArea> = {}): HygieneArea {
  return { id, locationId: MAIN, name: `Area ${id}`, intervalMinutes: 60, active: true, createdAt: '2026-12-01T00:00:00.000Z', ...overrides };
}

function hygieneLog(id: string, areaId: string, overrides: Partial<HygieneLog> = {}): HygieneLog {
  return { id, locationId: MAIN, areaId, at: '2026-12-01T10:00:00.000Z', by: 'staff@example.test', notes: '', ...overrides };
}

function perk(id: string, overrides: Partial<Perk> = {}): Perk {
  return {
    id, merchantName: 'Ridge & Root Coffee', category: 'Coffee', offer: 'Free oat milk', benefit: '', pointsCost: 75, validDays: 30,
    limitPerMember: 1, active: true, createdAt: '2026-12-01T00:00:00.000Z', ...overrides
  };
}

function loyaltyEntry(id: string, memberId: string, overrides: Partial<LoyaltyEntry> = {}): LoyaltyEntry {
  return { id, memberId, activity: 'check-in', points: 10, at: '2026-12-01T10:00:00.000Z', note: 'Studio check-in', ...overrides };
}

function coupon(id: string, memberId: string, perkId: string, overrides: Partial<PerkCoupon> = {}): PerkCoupon {
  return {
    id, memberId, perkId, merchantName: 'Ridge & Root Coffee', offer: 'Free oat milk', pointsCost: 75, code: `CODE-${id}`,
    issuedAt: '2026-12-01T10:00:00.000Z', expiresAt: '2026-12-31T10:00:00.000Z', usedAt: null, ...overrides
  };
}

function referral(id: string, referrerId: string, referredId: string, overrides: Partial<Referral> = {}): Referral {
  return { id, referrerId, referredId, status: 'pending', createdAt: '2026-12-01T10:00:00.000Z', ...overrides };
}

function recoveryService(id: string, overrides: Partial<RecoveryService> = {}): RecoveryService {
  return {
    id, locationId: MAIN, name: 'Sauna', description: '', slotMinutes: 30, units: 2, opensAt: '06:00', closesAt: '22:00',
    monthlyCaps: { Basic: 0, Silver: 2, Gold: 4, Platinum: null, VIP: null }, active: true, createdAt: '2026-12-01T00:00:00.000Z', ...overrides
  };
}

function recoveryBooking(id: string, memberId: string, overrides: Partial<RecoveryBooking> = {}): RecoveryBooking {
  return {
    id, serviceId: 'RCV-1', locationId: MAIN, memberId, date: '2026-12-10', startTime: '07:00', unit: 1, status: 'booked',
    createdAt: '2026-12-01T00:00:00.000Z', ...overrides
  };
}

function creditEntry(id: string, memberId: string, overrides: Partial<PtCreditEntry> = {}): PtCreditEntry {
  return { id, memberId, credits: 10, reason: 'package', expiresOn: '2027-03-01', at: '2026-12-01T00:00:00.000Z', by: 'staff@example.test', note: '10 pack', ...overrides };
}

function ptSession(id: string, memberId: string, overrides: Partial<PtSession> = {}): PtSession {
  return {
    id, memberId, instructorId: 'INS-1', locationId: MAIN, date: '2026-12-10', startTime: '09:00', durationMinutes: 60, status: 'booked',
    creditExpiresOn: '2027-03-01', createdAt: '2026-12-01T00:00:00.000Z', ...overrides
  };
}

const OPEN_TERMS = { monthlyFreeVisits: null, overQuotaFeeCents: null, tiers: [] };

function roamingRule(id: string, overrides: Partial<RoamingRule> = {}): RoamingRule {
  return { id, fromLocationId: MAIN, toLocationId: 'LOC-2', ...OPEN_TERMS, monthlyFreeVisits: 4, active: true, createdAt: '2026-12-01T00:00:00.000Z', ...overrides };
}

function networkVisit(id: string, overrides: Partial<NetworkVisit> = {}): NetworkVisit {
  return {
    id, kind: 'location', memberId: 'MEM-1', memberRef: null, homeLocationId: MAIN, visitedLocationId: 'LOC-2', agreementId: null, partnerName: null,
    feeCents: 0, month: '2026-12', at: '2026-12-02T00:00:00.000Z', ...overrides
  };
}

function agreement(id: string, overrides: Partial<NetworkAgreement> = {}): NetworkAgreement {
  return {
    id, pairId: 'PAIR-1', partnerTenantId: TENANT_C, partnerName: 'Partner', status: 'awaiting-partner', ourTerms: OPEN_TERMS, partnerTerms: null,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...overrides
  };
}

function memberPayment(id: string, overrides: Partial<MemberPayment> = {}): MemberPayment {
  return {
    id, memberId: 'MEM-1', purpose: 'activation', months: 1, amount: 999, currency: 'INR', provider: 'razorpay', status: 'created',
    providerOrderId: `order_${id}`, providerPaymentId: null, createdAt: '2026-12-01T00:00:00.000Z', paidAt: null, ...overrides
  };
}

const SEALED = { v: 1 as const, nonce: 'bm9uY2U=', data: 'ZGF0YQ==', tag: 'dGFn' };

function notification(id: string, overrides: Partial<NotificationRecord> = {}): NotificationRecord {
  return {
    id, channel: 'email', to: 'member@example.test', template: 'renewal-due', subject: 'Your membership ends soon', status: 'queued',
    attempts: 0, memberId: 'MEM-1', createdAt: '2026-12-01T00:00:00.000Z', sendAfter: '2026-12-01T00:00:00.000Z', sentAt: null, error: null,
    body: 'Hi', dedupeKey: `renewal-due:MEM-1:${id}:email`, ...overrides
  };
}

function room(id: string, overrides: Partial<Room> = {}): Room {
  return { id, locationId: MAIN, name: `Room ${id}`, active: true, createdAt: '2026-12-01T10:00:00.000Z', ...overrides };
}

function instructor(id: string, overrides: Partial<Instructor> = {}): Instructor {
  return { id, name: `Instructor ${id}`, specialties: ['Yoga', 'Pilates'], active: true, createdAt: '2026-12-01T10:00:00.000Z', ...overrides };
}

function substitution(id: string, classId: string, date: string, overrides: Partial<ClassSubstitution> = {}): ClassSubstitution {
  return {
    id, classId, date, instructorId: 'INS-1', substituteId: null, status: 'open', createdAt: '2026-12-01T10:00:00.000Z',
    history: [{ at: '2026-12-01T10:00:00.000Z', action: 'requested', by: 'staff@example.test' }],
    ...overrides
  };
}

function booking(memberId: string, classId: string, id = `BKG-${memberId}-${classId}`): ClassBooking {
  return {
    id,
    bookingKey: reservationKey(memberId, classId),
    classId,
    memberId,
    cancellationStarted: false,
    createdAt: '2026-12-01T10:00:00.000Z'
  };
}

function waitlistEntry(memberId: string, classId: string, createdAt: string, overrides: Partial<ClassWaitlistEntry> = {}): ClassWaitlistEntry {
  return {
    id: `WL-${memberId}-${classId}`,
    classId,
    memberId,
    waitlistKey: reservationKey(memberId, classId),
    status: 'waiting',
    position: 1,
    createdAt,
    ...overrides
  };
}

function enrollment(id: string, memberId: string): EnrollmentRecord {
  return {
    id,
    memberId,
    studioId: 'apex-main',
    channel: 'web',
    planId: 'PLAN-CORE',
    status: 'pending_payment',
    identityReview: { status: 'unverified', candidateMemberIds: [] },
    payment: { status: 'pending', amount: 89 },
    createdAt: '2026-12-01T10:00:00.000Z',
    referralCode: 'FRIEND-10'
  };
}

function user(id: string, email: string, overrides: Partial<UserAccount> = {}): UserAccount {
  return {
    id,
    email,
    passwordHash: `scrypt$${id}`,
    role: 'staff',
    memberId: null,
    studioId: 'apex-main',
    createdAt: '2026-12-01T10:00:00.000Z',
    active: true,
    ...overrides
  };
}

function session(tokenHash: string, userId: string, expiresAt: string): SessionRecord {
  return { tokenHash, csrfToken: `csrf-${tokenHash}`, userId, expiresAt };
}

function location(id: string, tenantId: string, overrides: Partial<LocationRecord> = {}): LocationRecord {
  return {
    id,
    name: `Location ${id} of ${tenantId}`,
    timezone: 'Asia/Kolkata',
    createdAt: '2026-12-01T10:00:00.000Z',
    address: '1 Main Street',
    cityStateZip: 'Anytown, ST 00000',
    phone: '555-0100',
    email: 'front-desk@example.test',
    hours: { weekdays: '6-22', saturday: '8-20', sunday: '8-18' },
    ...overrides
  };
}


const TENANT_C = '00000000-0000-4000-8000-0000000000c3';

const orientationSlot = (id: string): OrientationSlotRecord => ({
  id, date: '2027-01-10', time: '07:00', durationMinutes: 30, trainerName: 'Asha', locationId: MAIN, notes: '', createdAt: '2026-12-27T00:00:00.000Z', createdBy: 'USR-1'
});
const partnerWaiver = (id: string, overrides: Partial<PartnerWaiverRecord> = {}): PartnerWaiverRecord => ({
  id, agreementId: 'AGR-1', memberRef: 'NET-ABC', signerName: 'Priya Sharma', waiverVersion: 'studio-v1', signedAt: '2026-12-27T00:00:00.000Z', ...overrides
});

function orientation(id: string, memberId: string, status: OrientationRequest['status'] = 'pending'): OrientationRequest {
  return {
    id,
    memberId,
    memberName: `Member ${memberId}`,
    memberEmail: `${memberId.toLowerCase()}@example.test`,
    preferredDate: '2026-12-20',
    preferredTime: '09:00',
    notes: 'First visit',
    status,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z'
  };
}

export function repositoryContract(adapter: ContractAdapter): void {
  let persistence: Persistence;
  let repos: Repositories;

  beforeEach(async () => {
    persistence = await adapter.create();
    await persistence.init();
    repos = persistence.repositories;
    // A tenant's records can be written only once the tenant exists.
    await repos.tenants.insert(tenantRecord(ctx.tenantId, 'tenant-a'));
    await repos.tenants.insert(tenantRecord(tenantB.tenantId, 'tenant-b'));
    await repos.locations.insert(ctx, location(MAIN, ctx.tenantId));
    await repos.locations.insert(tenantB, location(MAIN, tenantB.tenantId));
  });

  afterEach(async () => {
    await persistence.close();
  });

  /** The members (MEM-1 to MEM-4) and classes (CLS-A, CLS-B) that bookings, waitlist entries, passes, and requests name. */
  async function parents(tenant: TenantContext): Promise<void> {
    await repos.members.insertMany(tenant, ['MEM-1', 'MEM-2', 'MEM-3', 'MEM-4'].map((id) => ({ ...seedMembers[0], id })));
    await repos.classes.insertMany(tenant, [studioClass('CLS-A', { capacity: 5, spotsLeft: 2 }), studioClass('CLS-B')]);
  }

  describe('setup', () => {
    it('can prepare the store again without losing data', async () => {
      await repos.members.insert(ctx, seedMembers[0]);
      await persistence.init();
      expect(await repos.members.list(ctx)).toEqual([seedMembers[0]]);
    });
  });

  describe('tenants', () => {
    it('stores, finds, and lists tenants, as copies', async () => {
      const third = tenantRecord(TENANT_C, 'tenant-c', { status: 'suspended' });
      await repos.tenants.insert(third);
      third.name = 'changed by the caller';
      expect(await repos.tenants.findById(TENANT_C)).toEqual(tenantRecord(TENANT_C, 'tenant-c', { status: 'suspended' }));
      expect(await repos.tenants.findById('00000000-0000-4000-8000-0000000000ff')).toBeNull();
      expect(await repos.tenants.findBySlug('tenant-c')).toEqual(tenantRecord(TENANT_C, 'tenant-c', { status: 'suspended' }));
      expect(await repos.tenants.findBySlug('no-such-tenant')).toBeNull();
      expect((await repos.tenants.list()).map((row) => row.slug).sort()).toEqual(['tenant-a', 'tenant-b', 'tenant-c']);
    });

    it('rejects a tenant whose id or slug is taken', async () => {
      await expect(repos.tenants.insert(tenantRecord(ctx.tenantId, 'other-slug'))).rejects.toThrow(DuplicateKeyError);
      await expect(repos.tenants.insert(tenantRecord(TENANT_C, 'tenant-a'))).rejects.toThrow(DuplicateKeyError);
      expect(await repos.tenants.list()).toHaveLength(2);
    });

    it('changes the given fields of a tenant, and ignores a tenant that does not exist', async () => {
      const overrides = { maxSeats: 12, maxLocations: null, maxActiveMembers: null };
      await repos.tenants.update(ctx.tenantId, { planCode: 'GROWTH', overrides });
      await repos.tenants.update(ctx.tenantId, { status: 'suspended', name: 'Renamed' });
      expect(await repos.tenants.findById(ctx.tenantId)).toEqual(
        tenantRecord(ctx.tenantId, 'tenant-a', { planCode: 'GROWTH', overrides, status: 'suspended', name: 'Renamed' }));
      expect(await repos.tenants.findById(tenantB.tenantId)).toEqual(tenantRecord(tenantB.tenantId, 'tenant-b'));
      await repos.tenants.update(TENANT_C, { name: 'Nobody' });
      expect(await repos.tenants.list()).toHaveLength(2);
    });

    it('refuses a tenant on a plan that does not exist', async () => {
      const planCode = 'MISSING' as never;
      await expect(repos.tenants.insert(tenantRecord(TENANT_C, 'tenant-c', { planCode }))).rejects.toThrow(/foreign key/);
      await expect(repos.tenants.update(ctx.tenantId, { planCode })).rejects.toThrow(/foreign key/);
      expect(await repos.tenants.findById(ctx.tenantId)).toEqual(tenantRecord(ctx.tenantId, 'tenant-a'));
    });

    it("refuses writes for a tenant that does not exist, and shows it no records", async () => {
      const missing = { ...ctx, tenantId: TENANT_C };
      await expect(repos.members.insert(missing, seedMembers[0])).rejects.toThrow();
      await expect(repos.members.insertMany(missing, [seedMembers[0]])).rejects.toThrow();
      await expect(repos.locations.insert(missing, location('LOC-X', TENANT_C))).rejects.toThrow();
      await expect(repos.settings.saveStudioProfile(missing, { name: 'Nobody' } as never)).rejects.toThrow();
      await expect(repos.classes.insertMany(missing, [studioClass('CLS-A')])).rejects.toThrow();
      await expect(repos.classBookings.insert(missing, booking('MEM-1', 'CLS-A'))).rejects.toThrow();
      await expect(repos.users.insert(missing, user('USR-1', 'one@example.test'))).rejects.toThrow();
      await expect(repos.sessions.insert(missing, session('hash', 'USR-1', '2027-01-01T00:00:00.000Z'))).rejects.toThrow();
      await expect(repos.settings.saveBranding(missing, { studioName: 'Nobody' } as any)).rejects.toThrow();
      await expect(repos.accessPasses.issue(missing, { memberId: 'MEM-1', tokenHash: 'hash', expiresAt: '2027-01-01T00:00:00.000Z' })).rejects.toThrow();
      await expect(repos.orientationRequests.insert(missing, orientation('ORI-1', 'MEM-1'))).rejects.toThrow();
      expect(await repos.members.count(missing)).toBe(0);
      expect(await repos.settings.getBranding(missing)).toBeNull();

      // Once the tenant exists, its records can be written.
      await repos.tenants.insert(tenantRecord(TENANT_C, 'tenant-c'));
      await repos.members.insert(missing, seedMembers[0]);
      expect(await repos.members.count(missing)).toBe(1);
    });

    it('undoes a tenant created in a unit of work that fails, with its records', async () => {
      const created = { ...ctx, tenantId: TENANT_C };
      await expect(persistence.unitOfWork.run(created, async (tx) => {
        await tx.tenants.insert(tenantRecord(TENANT_C, 'tenant-c'));
        await tx.members.insert(created, seedMembers[0]);
        throw new Error('provisioning failed');
      })).rejects.toThrow('provisioning failed');
      expect(await repos.tenants.findById(TENANT_C)).toBeNull();
      expect(await repos.members.count(created)).toBe(0);
      await expect(repos.members.insert(created, seedMembers[0])).rejects.toThrow();
    });
  });

  describe('members', () => {
    it('stores whole member records and finds them by id', async () => {
      await repos.members.insertMany(ctx, seedMembers);
      expect(await repos.members.count(ctx)).toBe(seedMembers.length);
      expect(byId(await repos.members.list(ctx))).toEqual(byId(seedMembers));
      expect(await repos.members.findById(ctx, seedMembers[1].id)).toEqual(seedMembers[1]);
      expect(await repos.members.findById(ctx, 'MEM-MISSING')).toBeNull();
      const [first, second] = seedMembers;
      expect(byId(await repos.members.findByIds(ctx, [second.id, 'MEM-MISSING', first.id]))).toEqual(byId([first, second]));
      expect(await repos.members.findByIds(ctx, [])).toEqual([]);
    });

    it('stores copies: changing a record afterwards does not change what is stored', async () => {
      const member = structuredClone(seedMembers[0]);
      await repos.members.insert(ctx, member);
      member.name = 'Changed by the caller';
      const read = (await repos.members.findById(ctx, member.id))!;
      read.membership.status = 'cancelled';
      (await repos.members.list(ctx))[0].email = 'changed@example.test';
      expect(await repos.members.findById(ctx, member.id)).toEqual(seedMembers[0]);
    });

    it('rejects a member whose id is taken, and stores none of a batch that has one', async () => {
      const [first, second, third] = seedMembers;
      await repos.members.insert(ctx, first);
      await expect(repos.members.insert(ctx, { ...first, name: 'Twin' })).rejects.toThrow(DuplicateKeyError);
      await expect(repos.members.insertMany(ctx, [second, { ...first, name: 'Twin' }, third])).rejects.toThrow(DuplicateKeyError);
      expect(await repos.members.list(ctx)).toEqual([first]);
    });

    it('replaces a member on save, and ignores a save for a member that does not exist', async () => {
      const member: Member = { ...seedMembers[0], healthScreening: { flagged: true, physicianClearanceRequired: false } };
      await repos.members.insert(ctx, member);
      // A field the saved record no longer has must be gone: save replaces, it does not merge.
      const { healthScreening: _removed, ...rest } = member;
      await repos.members.save(ctx, { ...rest, name: 'Renamed' });
      expect(await repos.members.findById(ctx, rest.id)).toEqual({ ...rest, name: 'Renamed' });

      await repos.members.save(ctx, { ...rest, id: 'MEM-NEW' });
      expect(await repos.members.findById(ctx, 'MEM-NEW')).toBeNull();
      expect(await repos.members.count(ctx)).toBe(1);
    });

    it('deletes one member, reporting whether it existed, or all of them', async () => {
      await repos.members.insertMany(ctx, seedMembers);
      expect(await repos.members.delete(ctx, seedMembers[0].id)).toBe(true);
      expect(await repos.members.delete(ctx, seedMembers[0].id)).toBe(false);
      expect(await repos.members.count(ctx)).toBe(seedMembers.length - 1);
      await repos.members.deleteAll(ctx);
      expect(await repos.members.list(ctx)).toEqual([]);
    });
  });

  describe('locations', () => {
    it('stores locations whole and lists them in the order they were created, as copies', async () => {
      const later = location('LOC-B', ctx.tenantId, { createdAt: '2026-12-02T10:00:00.000Z' });
      const sameTime = location('LOC-A', ctx.tenantId, { createdAt: '2026-12-02T10:00:00.000Z', hours: { weekdays: 'closed', saturday: 'closed', sunday: 'closed' } });
      await repos.locations.insert(ctx, later);
      await repos.locations.insert(ctx, sameTime);
      later.name = 'changed by the caller';
      expect(await repos.locations.list(ctx)).toEqual([
        location(MAIN, ctx.tenantId),
        sameTime,
        location('LOC-B', ctx.tenantId, { createdAt: '2026-12-02T10:00:00.000Z' })
      ]);
      expect(await repos.locations.count(ctx)).toBe(3);
    });

    it('rejects a location whose id is taken, and replaces one on save', async () => {
      await expect(repos.locations.insert(ctx, location(MAIN, ctx.tenantId, { name: 'Duplicate' }))).rejects.toThrow(DuplicateKeyError);
      const { phone: _removed, ...rest } = location(MAIN, ctx.tenantId);
      await repos.locations.save(ctx, { ...rest, name: 'Renamed' } as LocationRecord);
      await repos.locations.save(ctx, location('LOC-MISSING', ctx.tenantId));
      expect(await repos.locations.list(ctx)).toEqual([{ ...rest, name: 'Renamed' }]);
    });

    it('refuses classes, assets, and tickets that name no location, or one that is not their tenant\'s', async () => {
      for (const locationId of [undefined, 'LOC-UNKNOWN']) {
        await expect(repos.classes.insertMany(ctx, [studioClass('CLS-A', { locationId })])).rejects.toThrow();
        await expect(repos.facilityAssets.insertMany(ctx, [{ ...seedAssets[0], locationId }])).rejects.toThrow();
        await expect(repos.maintenanceTickets.insert(ctx, { ...seedTickets[0], locationId })).rejects.toThrow();
        await expect(repos.maintenanceTickets.insertMany(ctx, [{ ...seedTickets[0], locationId }])).rejects.toThrow();
      }
      // A location of tenant B, named by tenant A's record.
      await repos.locations.insert(tenantB, location('LOC-B-ONLY', tenantB.tenantId));
      await expect(repos.classes.insertMany(ctx, [studioClass('CLS-A', { locationId: 'LOC-B-ONLY' })])).rejects.toThrow();
      expect(await repos.classes.count(ctx)).toBe(0);
      expect(await repos.facilityAssets.count(ctx)).toBe(0);
      expect(await repos.maintenanceTickets.count(ctx)).toBe(0);
    });

    it('deletes the tenant\'s locations only once no class, asset, or ticket names them', async () => {
      const removeBlocked = async (insert: () => Promise<void>, removeAll: () => Promise<void>) => {
        await insert();
        await expect(repos.locations.deleteAll(ctx)).rejects.toThrow();
        expect(await repos.locations.count(ctx)).toBe(1);
        await removeAll();
      };
      await removeBlocked(() => repos.classes.insertMany(ctx, [studioClass('CLS-A')]), () => repos.classes.deleteAll(ctx));
      await removeBlocked(() => repos.facilityAssets.insertMany(ctx, [seedAssets[0]]), () => repos.facilityAssets.deleteAll(ctx));
      await removeBlocked(async () => {
        await repos.facilityAssets.insertMany(ctx, seedAssets);
        await repos.maintenanceTickets.insert(ctx, seedTickets[0]);
      }, async () => {
        await repos.maintenanceTickets.deleteAll(ctx);
        await repos.facilityAssets.deleteAll(ctx);
      });
      await repos.locations.deleteAll(ctx);
      expect(await repos.locations.list(ctx)).toEqual([]);
      expect(await repos.locations.count(tenantB)).toBe(1);
    });
  });

  describe('studio profile', () => {
    it('has none until one is saved, then stores it whole and replaces it', async () => {
      expect(await repos.settings.getStudioProfile(ctx)).toBeNull();
      const { address: _a, cityStateZip: _c, phone: _p, email: _e, hours: _h, ...profile } = seedStudio;
      await repos.settings.saveStudioProfile(ctx, profile);
      expect(await repos.settings.getStudioProfile(ctx)).toEqual(profile);
      const { tagline: _removed, ...rest } = profile;
      await repos.settings.saveStudioProfile(ctx, { ...rest, name: 'Renamed Studio' } as never);
      expect(await repos.settings.getStudioProfile(ctx)).toEqual({ ...rest, name: 'Renamed Studio' });
    });

    it('composes the studio record from the profile and the main location, and splits it on save', async () => {
      // Through application/studio.ts, which every adapter must support with the ports alone.
      const id = await persistence.unitOfWork.run(ctx, (tx) => saveStudio(ctx, seedStudio, tx));
      expect(id).toBe(MAIN);
      // The studio record is public, so it leaves out the seed's maintenance tickets.
      const { maintenanceTickets, ...publicStudio } = seedStudio;
      expect(await getStudio(ctx, repos)).toEqual(publicStudio);
      const [main] = await repos.locations.list(ctx);
      expect(main).toEqual({ ...location(MAIN, ctx.tenantId), address: seedStudio.address, cityStateZip: seedStudio.cityStateZip, phone: seedStudio.phone, email: seedStudio.email, hours: seedStudio.hours });
      const profile = await repos.settings.getStudioProfile(ctx);
      expect(profile).not.toHaveProperty('address');
      expect(profile).not.toHaveProperty('maintenanceTickets');
      // A profile stored before tickets were left out still holds them; reading it does not show them.
      await repos.settings.saveStudioProfile(ctx, { ...profile!, maintenanceTickets });
      expect(await getStudio(ctx, repos)).toEqual(publicStudio);
    });
  });

  describe('classes', () => {
    it('lists all classes or one category, and finds a class by id', async () => {
      await repos.classes.insertMany(ctx, seedClasses);
      expect(await repos.classes.count(ctx)).toBe(seedClasses.length);
      expect(byId(await repos.classes.list(ctx))).toEqual(byId(seedClasses));
      expect(byId(await repos.classes.list(ctx, {}))).toEqual(byId(seedClasses));
      const category = seedClasses[0].category;
      expect(byId(await repos.classes.list(ctx, { category }))).toEqual(byId(seedClasses.filter((cls) => cls.category === category)));
      expect(await repos.classes.list(ctx, { category: 'Underwater' })).toEqual([]);
      expect(await repos.classes.findById(ctx, seedClasses[2].id)).toEqual(seedClasses[2]);
      expect(await repos.classes.findById(ctx, 'CLS-MISSING')).toBeNull();
    });

    it('rejects a batch with a class id that is taken, storing none of it', async () => {
      await repos.classes.insertMany(ctx, [studioClass('CLS-A')]);
      await expect(repos.classes.insertMany(ctx, [studioClass('CLS-B'), studioClass('CLS-A')])).rejects.toThrow(DuplicateKeyError);
      expect(ids(await repos.classes.list(ctx))).toEqual(['CLS-A']);
      await repos.classes.deleteAll(ctx);
      expect(await repos.classes.count(ctx)).toBe(0);
    });

    it('reserves spots until the class is full, and releases them up to its capacity', async () => {
      await repos.classes.insertMany(ctx, [studioClass('CLS-A', { capacity: 3, spotsLeft: 1 })]);
      expect(await repos.classes.reserveSpot(ctx, 'CLS-A')).toBe(true);
      expect(await repos.classes.reserveSpot(ctx, 'CLS-A')).toBe(false);
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(0);

      expect(await repos.classes.releaseSpot(ctx, 'CLS-A')).toBe(true);
      expect(await repos.classes.releaseSpot(ctx, 'CLS-A')).toBe(true);
      expect(await repos.classes.releaseSpot(ctx, 'CLS-A')).toBe(true);
      expect(await repos.classes.releaseSpot(ctx, 'CLS-A')).toBe(false);
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(3);

      expect(await repos.classes.reserveSpot(ctx, 'CLS-MISSING')).toBe(false);
      expect(await repos.classes.releaseSpot(ctx, 'CLS-MISSING')).toBe(false);
    });

    it('never oversells or overfills a class under concurrent requests', async () => {
      await repos.classes.insertMany(ctx, [studioClass('CLS-A', { capacity: 5, spotsLeft: 3 })]);
      const reserved = await Promise.all(Array.from({ length: 12 }, () => repos.classes.reserveSpot(ctx, 'CLS-A')));
      expect(reserved.filter(Boolean)).toHaveLength(3);
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(0);

      const released = await Promise.all(Array.from({ length: 12 }, () => repos.classes.releaseSpot(ctx, 'CLS-A')));
      expect(released.filter(Boolean)).toHaveLength(5);
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(5);
    });
  });

  describe('classes: changes', () => {
    it('replaces a class on save, and ignores a save for a class that does not exist', async () => {
      await repos.classes.insertMany(ctx, [studioClass('CLS-A'), studioClass('CLS-B')]);
      const { startTime: _removed, ...rest } = studioClass('CLS-A', { name: 'Renamed', capacity: 30, spotsLeft: 12 });
      await repos.classes.save(ctx, rest);
      await repos.classes.save(ctx, studioClass('CLS-MISSING'));
      expect(byId(await repos.classes.list(ctx))).toEqual([rest, studioClass('CLS-B')]);
    });

    it('gives no spot in a cancelled class, but still takes one back', async () => {
      await repos.classes.insertMany(ctx, [studioClass('CLS-A', { capacity: 3, spotsLeft: 1, cancelledAt: '2026-12-02T10:00:00.000Z' })]);
      expect(await repos.classes.reserveSpot(ctx, 'CLS-A')).toBe(false);
      expect(await repos.classes.releaseSpot(ctx, 'CLS-A')).toBe(true);
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(2);
    });
  });

  describe('rooms', () => {
    /** A class in ROOM-1 on Monday and Wednesday, 07:00 to 07:50 unless overridden. */
    const inRoom = (id: string, overrides: Partial<StudioClass> = {}) =>
      studioClass(id, { roomId: 'ROOM-1', days: ['Mon', 'Wed'], startTime: '07:00', durationMinutes: 50, ...overrides });

    beforeEach(async () => {
      await repos.locations.insert(ctx, location('LOC-SECOND', ctx.tenantId));
      await repos.rooms.insertMany(ctx, [room('ROOM-1'), room('ROOM-2'), room('ROOM-FAR', { locationId: 'LOC-SECOND' })]);
    });

    it('stores rooms whole, finds them, and replaces one on save', async () => {
      await repos.rooms.save(ctx, room('ROOM-2', { name: 'Loft', active: false }));
      await repos.rooms.save(ctx, room('ROOM-MISSING'));
      expect(byId(await repos.rooms.list(ctx))).toEqual([room('ROOM-1'), room('ROOM-2', { name: 'Loft', active: false }), room('ROOM-FAR', { locationId: 'LOC-SECOND' })]);
      expect(await repos.rooms.findById(ctx, 'ROOM-1')).toEqual(room('ROOM-1'));
      expect(await repos.rooms.findById(ctx, 'ROOM-MISSING')).toBeNull();
    });

    it('keeps ids unique, and names unique within a location, ignoring case', async () => {
      await expect(repos.rooms.insertMany(ctx, [room('ROOM-3'), room('ROOM-1', { name: 'Other' })])).rejects.toThrow(DuplicateKeyError);
      await expect(repos.rooms.insertMany(ctx, [room('ROOM-3', { name: 'room room-1' })])).rejects.toThrow(DuplicateKeyError);
      await expect(repos.rooms.save(ctx, room('ROOM-2', { name: 'ROOM ROOM-1' }))).rejects.toThrow(DuplicateKeyError);
      expect(await repos.rooms.list(ctx)).toHaveLength(3);
      // Another location may use the name.
      await repos.rooms.insertMany(ctx, [room('ROOM-3', { name: 'Room ROOM-1', locationId: 'LOC-SECOND' })]);
    });

    it('refuses a room or a class at a location or in a room that is not theirs', async () => {
      await expect(repos.rooms.insertMany(ctx, [room('ROOM-3', { locationId: 'LOC-UNKNOWN' })])).rejects.toThrow();
      await expect(repos.rooms.save(ctx, room('ROOM-1', { locationId: 'LOC-UNKNOWN' }))).rejects.toThrow();
      for (const roomId of ['ROOM-UNKNOWN', 'ROOM-FAR']) {
        await expect(repos.classes.insertMany(ctx, [inRoom('CLS-A', { roomId })])).rejects.toThrow();
      }
      // A room of tenant A, named by tenant B's record.
      await expect(repos.classes.insertMany(tenantB, [inRoom('CLS-A')])).rejects.toThrow();
      await repos.classes.insertMany(ctx, [inRoom('CLS-A')]);
      await expect(repos.classes.save(ctx, inRoom('CLS-A', { roomId: 'ROOM-FAR' }))).rejects.toThrow();
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.roomId).toBe('ROOM-1');
      expect(await repos.classes.count(tenantB)).toBe(0);
    });

    it('neither deletes nor moves a room that a class names', async () => {
      await repos.classes.insertMany(ctx, [inRoom('CLS-A')]);
      await expect(repos.rooms.deleteAll(ctx)).rejects.toThrow();
      await expect(repos.rooms.save(ctx, room('ROOM-1', { locationId: 'LOC-SECOND' }))).rejects.toThrow();
      await expect(repos.locations.deleteAll(ctx)).rejects.toThrow();
      await repos.rooms.save(ctx, room('ROOM-2', { locationId: 'LOC-SECOND' }));
      await repos.classes.deleteAll(ctx);
      // The rooms still hold the locations.
      await expect(repos.locations.deleteAll(ctx)).rejects.toThrow();
      await repos.rooms.deleteAll(ctx);
      await repos.locations.deleteAll(ctx);
      expect(await repos.rooms.list(ctx)).toEqual([]);
    });

    it('refuses a class that overlaps another active class in its room', async () => {
      await repos.classes.insertMany(ctx, [inRoom('CLS-A')]);
      const overlapping: Array<Partial<StudioClass>> = [
        {}, { days: ['Wed'] }, { startTime: '06:30', durationMinutes: 31 }, { startTime: '07:49', durationMinutes: 5 }, { startTime: '06:00', durationMinutes: 180 }
      ];
      for (const overrides of overlapping) {
        await expect(repos.classes.insertMany(ctx, [inRoom('CLS-X', overrides)]), JSON.stringify(overrides)).rejects.toThrow(RoomConflictError);
      }
      // Neither can be stored when both are new and overlap.
      await expect(repos.classes.insertMany(ctx, [inRoom('CLS-X', { days: ['Fri'] }), inRoom('CLS-Y', { days: ['Fri'] })])).rejects.toThrow(RoomConflictError);
      expect(ids(await repos.classes.list(ctx))).toEqual(['CLS-A']);
    });

    it('accepts classes that share a room at other times, or a time in other rooms', async () => {
      const free = [
        inRoom('CLS-A'),
        inRoom('CLS-BEFORE', { startTime: '06:00', durationMinutes: 60 }),
        inRoom('CLS-AFTER', { startTime: '07:50' }),
        inRoom('CLS-OTHER-DAY', { days: ['Tue', 'Sun'], startTime: '23:00', durationMinutes: 60 }),
        inRoom('CLS-OTHER-ROOM', { roomId: 'ROOM-2' }),
        inRoom('CLS-CANCELLED', { cancelledAt: '2026-12-02T10:00:00.000Z' }),
        // No known time: it reserves nothing.
        inRoom('CLS-NO-TIME', { startTime: undefined, durationMinutes: undefined }),
        studioClass('CLS-NO-ROOM'),
        studioClass('CLS-NO-ROOM-EITHER')
      ];
      await repos.classes.insertMany(ctx, free);
      expect(ids(await repos.classes.list(ctx))).toEqual(ids(free));
      // Another tenant has a room of the same id.
      await repos.rooms.insertMany(tenantB, [room('ROOM-1')]);
      await repos.classes.insertMany(tenantB, [inRoom('CLS-A')]);
    });

    it('checks the room again when a class changes, and frees it when the class is cancelled', async () => {
      await repos.classes.insertMany(ctx, [inRoom('CLS-A'), inRoom('CLS-B', { startTime: '09:00' })]);
      await expect(repos.classes.save(ctx, inRoom('CLS-B', { startTime: '07:30' }))).rejects.toThrow(RoomConflictError);
      expect(await repos.classes.findById(ctx, 'CLS-B')).toEqual(inRoom('CLS-B', { startTime: '09:00' }));
      // Its own time does not count against it.
      await repos.classes.save(ctx, inRoom('CLS-B', { startTime: '09:10' }));

      await repos.classes.save(ctx, inRoom('CLS-A', { cancelledAt: '2026-12-02T10:00:00.000Z' }));
      await repos.classes.save(ctx, inRoom('CLS-B'));
      await expect(repos.classes.save(ctx, inRoom('CLS-A'))).rejects.toThrow(RoomConflictError);
    });

    it('lets exactly one of several concurrent classes have the room', async () => {
      const outside = await settle(['CLS-1', 'CLS-2', 'CLS-3', 'CLS-4'].map((id, index) =>
        repos.classes.insertMany(ctx, [inRoom(id, { startTime: `07:${index}0` })])));
      expect(outside.fulfilled).toHaveLength(1);
      expect(await repos.classes.count(ctx)).toBe(1);

      const results = await Promise.allSettled(['CLS-5', 'CLS-6', 'CLS-7', 'CLS-8'].map((id) =>
        persistence.unitOfWork.run(ctx, (tx) => tx.classes.insertMany(ctx, [inRoom(id, { roomId: 'ROOM-2' })]))));
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(RoomConflictError);
      }
      expect(await repos.classes.count(ctx)).toBe(2);
    });

    it('lets exactly one of two classes move into the same free time at once', async () => {
      await repos.classes.insertMany(ctx, [inRoom('CLS-1', { days: ['Fri'] }), inRoom('CLS-2', { days: ['Sat'] })]);
      const moves = await settle(['CLS-1', 'CLS-2'].map((id) => repos.classes.save(ctx, inRoom(id, { days: ['Sun'] }))));
      expect(moves.fulfilled).toHaveLength(1);
      expect((await repos.classes.list(ctx)).filter((cls) => cls.days.includes('Sun'))).toHaveLength(1);
    });
  });

  describe('instructors', () => {
    it('stores instructors whole, finds them, replaces one on save, and deletes them all', async () => {
      await repos.instructors.insertMany(ctx, [instructor('INS-1'), instructor('INS-2')]);
      await expect(repos.instructors.insertMany(ctx, [instructor('INS-3'), instructor('INS-1')])).rejects.toThrow(DuplicateKeyError);
      await repos.instructors.save(ctx, instructor('INS-2', { name: 'Renamed', active: false }));
      await repos.instructors.save(ctx, instructor('INS-MISSING'));
      expect(byId(await repos.instructors.list(ctx))).toEqual([instructor('INS-1'), instructor('INS-2', { name: 'Renamed', active: false })]);
      expect(await repos.instructors.findById(ctx, 'INS-1')).toEqual(instructor('INS-1'));
      expect(await repos.instructors.findById(ctx, 'INS-MISSING')).toBeNull();
      await repos.instructors.deleteAll(ctx);
      expect(await repos.instructors.list(ctx)).toEqual([]);
    });
  });

  describe('class substitutions', () => {
    beforeEach(async () => {
      await parents(ctx);
      await repos.instructors.insertMany(ctx, [instructor('INS-1'), instructor('INS-2')]);
    });

    it('stores requests whole, finds them, replaces one on save, and deletes them all', async () => {
      await repos.classSubstitutions.insert(ctx, substitution('SUB-1', 'CLS-A', '2026-12-07'));
      const assigned = substitution('SUB-1', 'CLS-A', '2026-12-07', { status: 'assigned', substituteId: 'INS-2' });
      await repos.classSubstitutions.save(ctx, assigned);
      await repos.classSubstitutions.save(ctx, substitution('SUB-MISSING', 'CLS-A', '2026-12-14'));
      expect(await repos.classSubstitutions.list(ctx)).toEqual([assigned]);
      expect(await repos.classSubstitutions.findById(ctx, 'SUB-1')).toEqual(assigned);
      expect(await repos.classSubstitutions.findById(ctx, 'SUB-MISSING')).toBeNull();
      await repos.classSubstitutions.deleteAll(ctx);
      expect(await repos.classSubstitutions.list(ctx)).toEqual([]);
    });

    it('accepts one request per class and date that is not cancelled, even when they race', async () => {
      const race = await settle(['SUB-1', 'SUB-2', 'SUB-3'].map((id) => repos.classSubstitutions.insert(ctx, substitution(id, 'CLS-A', '2026-12-07'))));
      expect(race.fulfilled).toHaveLength(1);
      const [first] = await repos.classSubstitutions.list(ctx);
      await expect(repos.classSubstitutions.insert(ctx, substitution('SUB-9', 'CLS-A', '2026-12-07'))).rejects.toThrow(DuplicateKeyError);
      await repos.classSubstitutions.insert(ctx, substitution('SUB-OTHER-DAY', 'CLS-A', '2026-12-09'));
      await repos.classSubstitutions.insert(ctx, substitution('SUB-OTHER-CLASS', 'CLS-B', '2026-12-07'));
      await repos.classSubstitutions.save(ctx, { ...first, status: 'cancelled' });
      await repos.classSubstitutions.insert(ctx, substitution('SUB-9', 'CLS-A', '2026-12-07'));
      expect(await repos.classSubstitutions.list(ctx)).toHaveLength(4);
    });

    it('names classes and instructors that exist', async () => {
      const refused = [
        substitution('SUB-1', 'CLS-MISSING', '2026-12-07'),
        substitution('SUB-1', 'CLS-A', '2026-12-07', { instructorId: 'INS-MISSING' }),
        substitution('SUB-1', 'CLS-A', '2026-12-07', { substituteId: 'INS-MISSING', status: 'assigned' })
      ];
      for (const request of refused) await expect(repos.classSubstitutions.insert(ctx, request)).rejects.toThrow();
      await expect(repos.classes.insertMany(ctx, [studioClass('CLS-C', { instructorId: 'INS-MISSING' })])).rejects.toThrow();
      expect(await repos.classSubstitutions.list(ctx)).toEqual([]);

      await repos.classSubstitutions.insert(ctx, substitution('SUB-1', 'CLS-A', '2026-12-07'));
      await expect(repos.classes.deleteAll(ctx)).rejects.toThrow();
      await expect(repos.instructors.deleteAll(ctx)).rejects.toThrow();
      expect(await repos.instructors.list(ctx)).toHaveLength(2);
    });
  });

  describe('class bookings', () => {
    beforeEach(() => parents(ctx));

    it('stores bookings and finds them by member and class', async () => {
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A'));
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-B'));
      await repos.classBookings.insert(ctx, booking('MEM-2', 'CLS-A'));
      expect(await repos.classBookings.count(ctx)).toBe(3);
      expect(ids(await repos.classBookings.list(ctx))).toEqual(['BKG-MEM-1-CLS-A', 'BKG-MEM-1-CLS-B', 'BKG-MEM-2-CLS-A']);
      expect(ids(await repos.classBookings.listForMember(ctx, 'MEM-1'))).toEqual(['BKG-MEM-1-CLS-A', 'BKG-MEM-1-CLS-B']);
      expect(await repos.classBookings.findForMember(ctx, 'MEM-2', 'CLS-A')).toEqual(booking('MEM-2', 'CLS-A'));
      expect(await repos.classBookings.findForMember(ctx, 'MEM-2', 'CLS-B')).toBeNull();

      await repos.classBookings.delete(ctx, 'BKG-MEM-1-CLS-A');
      expect(await repos.classBookings.findForMember(ctx, 'MEM-1', 'CLS-A')).toBeNull();
      await repos.classBookings.deleteAll(ctx);
      expect(await repos.classBookings.count(ctx)).toBe(0);
    });

    it('accepts exactly one of several concurrent bookings of the same class by the same member', async () => {
      const attempts = Array.from({ length: 6 }, (_, index) => repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A', `BKG-${index}`)));
      expect(await settle(attempts)).toMatchObject({ fulfilled: [undefined], rejected: 5 });
      expect(await repos.classBookings.count(ctx)).toBe(1);
      await expect(repos.classBookings.insert(ctx, booking('MEM-2', 'CLS-A', (await repos.classBookings.list(ctx))[0].id)))
        .rejects.toThrow(DuplicateKeyError);
    });

    it('lets exactly one concurrent request claim a cancellation', async () => {
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A'));
      const claims = await Promise.all(Array.from({ length: 6 }, () => repos.classBookings.claimCancellation(ctx, 'BKG-MEM-1-CLS-A')));
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(await repos.classBookings.findForMember(ctx, 'MEM-1', 'CLS-A')).toMatchObject({ cancellationStarted: true });
      expect(await repos.classBookings.claimCancellation(ctx, 'BKG-MISSING')).toBe(false);
    });

    it('undoes a cancellation whose unit of work fails: the claim, the freed spot, and the removed booking', async () => {
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A'));

      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        expect(await tx.classBookings.claimCancellation(ctx, 'BKG-MEM-1-CLS-A')).toBe(true);
        expect(await tx.classes.releaseSpot(ctx, 'CLS-A')).toBe(true);
        await tx.classBookings.delete(ctx, 'BKG-MEM-1-CLS-A');
        throw new Error('a later step failed');
      })).rejects.toThrow('a later step failed');

      expect(await repos.classBookings.findForMember(ctx, 'MEM-1', 'CLS-A')).toEqual(booking('MEM-1', 'CLS-A'));
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(2);
      expect(await repos.classBookings.claimCancellation(ctx, 'BKG-MEM-1-CLS-A')).toBe(true);
    });
  });

  describe('class waitlist', () => {
    beforeEach(() => parents(ctx));

    it('lists the entries still waiting for a class, oldest first', async () => {
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-3', 'CLS-A', '2026-12-01T10:03:00.000Z'));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-A', '2026-12-01T10:01:00.000Z'));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-2', 'CLS-A', '2026-12-01T10:02:00.000Z'));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-4', 'CLS-A', '2026-12-01T10:00:00.000Z', { status: 'cancelled' }));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-B', '2026-12-01T09:00:00.000Z'));
      expect((await repos.classWaitlist.listWaiting(ctx, 'CLS-A')).map((entry) => entry.memberId)).toEqual(['MEM-1', 'MEM-2', 'MEM-3']);
      expect(ids(await repos.classWaitlist.listWaitingForMember(ctx, 'MEM-1'))).toEqual(['WL-MEM-1-CLS-A', 'WL-MEM-1-CLS-B']);
      expect(await repos.classWaitlist.listWaitingForMember(ctx, 'MEM-4')).toEqual([]);
      expect(await repos.classWaitlist.count(ctx)).toBe(5);
      expect(await repos.classWaitlist.list(ctx)).toHaveLength(5);
      await repos.classWaitlist.deleteAll(ctx);
      expect(await repos.classWaitlist.count(ctx)).toBe(0);
    });

    it('records cancellation, promotion, and position, and finds an entry whatever its status', async () => {
      const entry = waitlistEntry('MEM-1', 'CLS-A', '2026-12-01T10:00:00.000Z', { position: 2 });
      await repos.classWaitlist.insert(ctx, entry);
      await repos.classWaitlist.setPosition(ctx, entry.id, 1);
      expect(await repos.classWaitlist.findForMember(ctx, 'MEM-1', 'CLS-A')).toEqual({ ...entry, position: 1 });

      await repos.classWaitlist.markPromoted(ctx, entry.id, '2026-12-02T00:00:00.000Z');
      expect(await repos.classWaitlist.findForMember(ctx, 'MEM-1', 'CLS-A'))
        .toEqual({ ...entry, status: 'promoted', position: 0, promotedAt: '2026-12-02T00:00:00.000Z' });

      await repos.classWaitlist.markCancelled(ctx, entry.id, '2026-12-03T00:00:00.000Z');
      expect(await repos.classWaitlist.findForMember(ctx, 'MEM-1', 'CLS-A')).toMatchObject({ status: 'cancelled', cancelledAt: '2026-12-03T00:00:00.000Z' });
      expect(await repos.classWaitlist.listWaiting(ctx, 'CLS-A')).toEqual([]);
      expect(await repos.classWaitlist.findForMember(ctx, 'MEM-2', 'CLS-A')).toBeNull();
    });

    it('lets a member who left, or was promoted, wait again, and finds the waiting entry, else the newest', async () => {
      const { classWaitlist } = repos;
      const find = async () => (await classWaitlist.findForMember(ctx, 'MEM-1', 'CLS-A'))!.id;
      await classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-A', '2026-12-01T10:00:00.000Z', { id: 'WL-LEFT' }));
      await classWaitlist.markCancelled(ctx, 'WL-LEFT', '2026-12-01T11:00:00.000Z');
      await classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-A', '2026-12-02T10:00:00.000Z', { id: 'WL-PROMOTED' }));
      await expect(classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-A', '2026-12-02T10:00:00.000Z', { id: 'WL-TWICE' }))).rejects.toThrow(DuplicateKeyError);
      await classWaitlist.markPromoted(ctx, 'WL-PROMOTED', '2026-12-02T11:00:00.000Z');
      expect(await find()).toBe('WL-PROMOTED');
      // The waiting entry wins over a newer one that is not.
      await classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-A', '2026-11-30T10:00:00.000Z', { id: 'WL-WAITING' }));
      expect(await find()).toBe('WL-WAITING');
      expect(ids(await classWaitlist.listWaiting(ctx, 'CLS-A'))).toEqual(['WL-WAITING']);
      expect(await classWaitlist.count(ctx)).toBe(3);
    });

    it('accepts exactly one of several concurrent waitlist entries for the same member and class', async () => {
      const attempts = Array.from({ length: 6 }, (_, index) =>
        repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-A', '2026-12-01T10:00:00.000Z', { id: `WL-${index}` })));
      expect(await settle(attempts)).toMatchObject({ fulfilled: [undefined], rejected: 5 });
      expect(await repos.classWaitlist.count(ctx)).toBe(1);
    });
  });

  describe('enrollments', () => {
    it('stores enrollments with their extra fields, finds them by member, replaces, and deletes them', async () => {
      await repos.enrollments.insert(ctx, enrollment('ENR-1', 'MEM-1'));
      await repos.enrollments.insert(ctx, enrollment('ENR-2', 'MEM-2'));
      expect(await repos.enrollments.count(ctx)).toBe(2);
      expect(ids(await repos.enrollments.list(ctx))).toEqual(['ENR-1', 'ENR-2']);
      expect(await repos.enrollments.findByMember(ctx, 'MEM-1')).toEqual(enrollment('ENR-1', 'MEM-1'));
      expect(await repos.enrollments.findByMember(ctx, 'MEM-3')).toBeNull();

      const activated = { ...enrollment('ENR-1', 'MEM-1'), status: 'active', payment: { status: 'confirmed', amount: 89 } };
      await repos.enrollments.save(ctx, activated);
      expect(await repos.enrollments.findByMember(ctx, 'MEM-1')).toEqual(activated);

      await repos.enrollments.delete(ctx, 'ENR-1');
      expect(await repos.enrollments.findByMember(ctx, 'MEM-1')).toBeNull();
      await repos.enrollments.deleteAll(ctx);
      expect(await repos.enrollments.count(ctx)).toBe(0);
    });

    it('accepts one enrollment per member and per id', async () => {
      await repos.enrollments.insert(ctx, enrollment('ENR-1', 'MEM-1'));
      await expect(repos.enrollments.insert(ctx, enrollment('ENR-2', 'MEM-1'))).rejects.toThrow(DuplicateKeyError);
      await expect(repos.enrollments.insert(ctx, enrollment('ENR-1', 'MEM-2'))).rejects.toThrow(DuplicateKeyError);
      expect(await repos.enrollments.list(ctx)).toEqual([enrollment('ENR-1', 'MEM-1')]);
    });
  });

  describe('users', () => {
    beforeEach(async () => {
      await repos.users.insert(ctx, user('USR-ADMIN', 'admin@example.test', { role: 'admin' }));
      await repos.users.insert(ctx, user('USR-STAFF', 'staff@example.test'));
      await repos.users.insert(ctx, user('USR-GONE', 'gone@example.test', { active: false }));
      await repos.users.insert(ctx, user('USR-MEMBER', 'member@example.test', { role: 'member', memberId: 'MEM-1' }));
    });

    it('lists accounts, all or by role', async () => {
      expect(await repos.users.count(ctx)).toBe(4);
      expect(ids(await repos.users.list(ctx))).toEqual(['USR-ADMIN', 'USR-GONE', 'USR-MEMBER', 'USR-STAFF']);
      expect(ids(await repos.users.listByRoles(ctx, ['admin', 'member']))).toEqual(['USR-ADMIN', 'USR-MEMBER']);
      expect(await repos.users.listByRoles(ctx, ['franchise-owner'])).toEqual([]);
    });

    it('finds an account by id, email, or member, and only active ones when asked', async () => {
      expect(await repos.users.findById(ctx, 'USR-GONE')).toEqual(user('USR-GONE', 'gone@example.test', { active: false }));
      expect(await repos.users.findById(ctx, 'USR-MISSING')).toBeNull();
      expect(await repos.users.findActiveById(ctx, 'USR-STAFF')).toEqual(user('USR-STAFF', 'staff@example.test'));
      expect(await repos.users.findActiveById(ctx, 'USR-GONE')).toBeNull();
      expect(await repos.users.findByEmail(ctx, 'gone@example.test')).toMatchObject({ id: 'USR-GONE' });
      expect(await repos.users.findByEmail(ctx, 'nobody@example.test')).toBeNull();
      expect(await repos.users.findActiveByEmail(ctx, 'admin@example.test')).toMatchObject({ id: 'USR-ADMIN' });
      expect(await repos.users.findActiveByEmail(ctx, 'gone@example.test')).toBeNull();
      expect(await repos.users.findByMemberId(ctx, 'MEM-1')).toMatchObject({ id: 'USR-MEMBER' });
      expect(await repos.users.findByMemberId(ctx, 'MEM-2')).toBeNull();
    });

    it('replaces an account on save and deletes it', async () => {
      await repos.users.save(ctx, user('USR-STAFF', 'staff@example.test', { active: false, passwordHash: 'scrypt$new' }));
      expect(await repos.users.findById(ctx, 'USR-STAFF')).toEqual(user('USR-STAFF', 'staff@example.test', { active: false, passwordHash: 'scrypt$new' }));
      await repos.users.save(ctx, user('USR-NEW', 'new@example.test'));
      expect(await repos.users.findById(ctx, 'USR-NEW')).toBeNull();

      await repos.users.delete(ctx, 'USR-STAFF');
      expect(await repos.users.findById(ctx, 'USR-STAFF')).toBeNull();
      expect(await repos.users.count(ctx)).toBe(3);
    });

    it('keeps emails unique: on insert, under concurrency, and on save', async () => {
      await expect(repos.users.insert(ctx, user('USR-TWIN', 'staff@example.test'))).rejects.toThrow(DuplicateKeyError);
      await expect(repos.users.insert(ctx, user('USR-STAFF', 'other@example.test'))).rejects.toThrow(DuplicateKeyError);
      const attempts = Array.from({ length: 6 }, (_, index) => repos.users.insert(ctx, user(`USR-NEW-${index}`, 'new@example.test')));
      expect(await settle(attempts)).toMatchObject({ fulfilled: [undefined], rejected: 5 });

      await expect(repos.users.save(ctx, user('USR-STAFF', 'admin@example.test'))).rejects.toThrow(DuplicateKeyError);
      expect(await repos.users.findById(ctx, 'USR-STAFF')).toEqual(user('USR-STAFF', 'staff@example.test'));
      expect(await repos.users.count(ctx)).toBe(5);
    });
  });

  describe('sessions', () => {
    it('stores sessions by token hash and deletes them by token, by user, or once expired', async () => {
      await repos.sessions.insert(ctx, session('hash-1', 'USR-1', '2026-12-01T00:00:00.000Z'));
      await repos.sessions.insert(ctx, session('hash-2', 'USR-1', '2026-12-31T00:00:00.000Z'));
      await repos.sessions.insert(ctx, session('hash-3', 'USR-2', '2026-12-01T00:00:00.000Z'));
      await repos.sessions.insert(ctx, session('hash-4', 'USR-2', '2026-12-31T00:00:00.000Z'));
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-1')).toEqual(session('hash-1', 'USR-1', '2026-12-01T00:00:00.000Z'));
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-missing')).toBeNull();
      await expect(repos.sessions.insert(ctx, session('hash-1', 'USR-3', '2026-12-31T00:00:00.000Z'))).rejects.toThrow(DuplicateKeyError);

      await repos.sessions.deleteExpiredForUser(ctx, 'USR-1', '2026-12-15T00:00:00.000Z');
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-1')).toBeNull();
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-2')).not.toBeNull();
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-3')).not.toBeNull();

      await repos.sessions.deleteByTokenHash(ctx, 'hash-2');
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-2')).toBeNull();
      await repos.sessions.deleteForUser(ctx, 'USR-2');
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-3')).toBeNull();
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-4')).toBeNull();
    });

    it('deletes every session of one tenant, and no other tenant\'s', async () => {
      await repos.sessions.insert(tenantB, session('hash-a', 'USR-1', '2026-12-31T00:00:00.000Z'));
      await repos.sessions.insert(ctx, session('hash-a', 'USR-1', '2026-12-31T00:00:00.000Z'));
      await repos.sessions.insert(ctx, session('hash-b', 'USR-2', '2026-12-31T00:00:00.000Z'));
      await repos.sessions.deleteAll(ctx);
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-a')).toBeNull();
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-b')).toBeNull();
      expect(await repos.sessions.findByTokenHash(tenantB, 'hash-a')).not.toBeNull();
    });
  });

  describe('tenant invites', () => {
    const invite = (id: string, overrides: Partial<TenantInviteRecord> = {}): TenantInviteRecord => ({
      id, tokenHash: `hash-${id}`, email: `${id.toLowerCase()}@example.test`, role: 'staff',
      expiresAt: '2026-12-10T00:00:00.000Z', usedAt: null, createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'USR-ADMIN', ...overrides
    });
    const NOW = '2026-12-05T00:00:00.000Z';

    it('stores invitations by token hash and lists the open ones, oldest first, then by id', async () => {
      await repos.invites.insert(ctx, invite('INV-0', { createdAt: '2026-12-02T00:00:00.000Z' }));
      await repos.invites.insert(ctx, invite('INV-B'));
      await repos.invites.insert(ctx, invite('INV-A'));
      await repos.invites.insert(ctx, invite('INV-USED', { usedAt: '2026-12-03T00:00:00.000Z' }));
      await repos.invites.insert(ctx, invite('INV-OLD', { expiresAt: '2026-12-04T00:00:00.000Z' }));
      expect(await repos.invites.findByTokenHash(ctx, 'hash-INV-USED')).toEqual(invite('INV-USED', { usedAt: '2026-12-03T00:00:00.000Z' }));
      expect(await repos.invites.findByTokenHash(ctx, 'hash-missing')).toBeNull();
      expect((await repos.invites.listOpen(ctx, NOW)).map((open) => open.id)).toEqual(['INV-A', 'INV-B', 'INV-0']);
      await expect(repos.invites.insert(ctx, invite('INV-C', { tokenHash: 'hash-INV-A' }))).rejects.toThrow(DuplicateKeyError);
      await expect(repos.invites.insert(ctx, invite('INV-A', { tokenHash: 'hash-other' }))).rejects.toThrow(DuplicateKeyError);
      await repos.invites.delete(ctx, 'INV-A');
      await repos.invites.delete(ctx, 'INV-MISSING');
      expect((await repos.invites.listOpen(ctx, NOW)).map((open) => open.id)).toEqual(['INV-B', 'INV-0']);
    });

    it('uses an open invitation exactly once, even when uses race, and never an expired one', async () => {
      await repos.invites.insert(ctx, invite('INV-1'));
      await repos.invites.insert(ctx, invite('INV-2', { expiresAt: '2026-12-04T00:00:00.000Z' }));
      const claims = await settle([1, 2, 3, 4].map(() => repos.invites.claim(ctx, 'INV-1', NOW)));
      expect(claims.fulfilled.sort()).toEqual([false, false, false, true]);
      expect((await repos.invites.findByTokenHash(ctx, 'hash-INV-1'))!.usedAt).toBe(NOW);
      expect(await repos.invites.claim(ctx, 'INV-2', NOW)).toBe(false);
      expect(await repos.invites.claim(ctx, 'INV-MISSING', NOW)).toBe(false);
      expect(await repos.invites.listOpen(ctx, NOW)).toEqual([]);
    });
  });

  describe('tenant settings', () => {
    it('stores the setup checklist, replacing what was saved before', async () => {
      expect(await repos.settings.getSetupProgress(ctx)).toBeNull();
      await repos.settings.saveSetupProgress(ctx, { done: ['branding'], dismissed: false });
      await repos.settings.saveSetupProgress(ctx, { done: ['branding', 'staff'], dismissed: true });
      expect(await repos.settings.getSetupProgress(ctx)).toEqual({ done: ['branding', 'staff'], dismissed: true });
      expect(await repos.settings.getBranding(ctx)).toBeNull();
    });

    it('stores branding, replacing what was saved before', async () => {
      expect(await repos.settings.getBranding(ctx)).toBeNull();
      await repos.settings.saveBranding(ctx, { studioName: 'First', primaryColor: '#112233' } as any);
      await repos.settings.saveBranding(ctx, { studioName: 'Second', currency: 'EUR' } as any);
      expect(await repos.settings.getBranding(ctx)).toEqual({ studioName: 'Second', currency: 'EUR' });
    });

    it('creates the access-pass key once, even when creators race, until it is deleted', async () => {
      expect(await repos.settings.getAccessPassKey(ctx)).toBeNull();
      const attempts = ['key-a', 'key-b', 'key-c'].map((key) => repos.settings.insertAccessPassKey(ctx, key));
      expect(await settle(attempts)).toMatchObject({ fulfilled: [undefined], rejected: 2 });
      expect(['key-a', 'key-b', 'key-c']).toContain(await repos.settings.getAccessPassKey(ctx));

      await repos.settings.deleteAccessPassKey(ctx);
      expect(await repos.settings.getAccessPassKey(ctx)).toBeNull();
      await repos.settings.insertAccessPassKey(ctx, 'key-d');
      expect(await repos.settings.getAccessPassKey(ctx)).toBe('key-d');
      expect(await repos.settings.getBranding(ctx)).toBeNull();
    });
  });


  describe('access passes', () => {
    beforeEach(() => parents(ctx));

    it('consumes an issued pass once, and a newer pass replaces the older one', async () => {
      await repos.accessPasses.issue(ctx, { memberId: 'MEM-1', tokenHash: 'pass-1', expiresAt: '2026-12-31T00:00:00.000Z' });
      await repos.accessPasses.issue(ctx, { memberId: 'MEM-2', tokenHash: 'pass-2', expiresAt: '2026-12-31T00:00:00.000Z' });
      expect(await repos.accessPasses.count(ctx)).toBe(2);
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-1', 'pass-1'))
        .toEqual({ memberId: 'MEM-1', tokenHash: 'pass-1', expiresAt: '2026-12-31T00:00:00.000Z', consumed: false });
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-1', 'pass-2')).toBeNull();
      expect(await repos.accessPasses.consume(ctx, 'MEM-1', 'pass-2')).toBe(false);

      expect(await repos.accessPasses.consume(ctx, 'MEM-1', 'pass-1')).toBe(true);
      expect(await repos.accessPasses.consume(ctx, 'MEM-1', 'pass-1')).toBe(false);
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-1', 'pass-1')).toBeNull();

      await repos.accessPasses.issue(ctx, { memberId: 'MEM-2', tokenHash: 'pass-3', expiresAt: '2027-01-31T00:00:00.000Z' });
      expect(await repos.accessPasses.count(ctx)).toBe(2);
      expect(await repos.accessPasses.consume(ctx, 'MEM-2', 'pass-2')).toBe(false);
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-2', 'pass-3')).toMatchObject({ expiresAt: '2027-01-31T00:00:00.000Z' });
      expect(await repos.accessPasses.consume(ctx, 'MEM-3', 'pass-3')).toBe(false);

      await repos.accessPasses.issue(ctx, { memberId: 'MEM-1', tokenHash: 'pass-4', expiresAt: '2026-12-31T00:00:00.000Z' });
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-1', 'pass-4')).toMatchObject({ consumed: false });
      await repos.accessPasses.deleteAll(ctx);
      expect(await repos.accessPasses.count(ctx)).toBe(0);
    });

    it('lets exactly one of several concurrent check-ins consume a pass', async () => {
      await repos.accessPasses.issue(ctx, { memberId: 'MEM-1', tokenHash: 'pass-1', expiresAt: '2026-12-31T00:00:00.000Z' });
      const consumed = await Promise.all(Array.from({ length: 6 }, () => repos.accessPasses.consume(ctx, 'MEM-1', 'pass-1')));
      expect(consumed.filter(Boolean)).toHaveLength(1);
    });
  });

  describe('facility assets', () => {
    it('stores whole assets, finds them, and changes their status', async () => {
      await repos.facilityAssets.insertMany(ctx, seedAssets);
      expect(await repos.facilityAssets.count(ctx)).toBe(seedAssets.length);
      expect(byId(await repos.facilityAssets.list(ctx))).toEqual(byId(seedAssets));
      const [asset] = seedAssets;
      expect(await repos.facilityAssets.findById(ctx, asset.id)).toEqual(asset);
      expect(await repos.facilityAssets.findById(ctx, 'AST-MISSING')).toBeNull();

      await repos.facilityAssets.setStatus(ctx, asset.id, 'Out of Service', '2026-12-16T00:00:00.000Z');
      expect(await repos.facilityAssets.findById(ctx, asset.id)).toEqual({ ...asset, status: 'Out of Service', updatedAt: '2026-12-16T00:00:00.000Z' });
      await repos.facilityAssets.deleteAll(ctx);
      expect(await repos.facilityAssets.count(ctx)).toBe(0);
    });

    it('rejects a batch with a taken asset id or tag code, storing none of it', async () => {
      const [asset, other] = seedAssets;
      await repos.facilityAssets.insertMany(ctx, [asset]);
      await expect(repos.facilityAssets.insertMany(ctx, [other, { ...asset, tagCode: 'NEW-TAG' }])).rejects.toThrow(DuplicateKeyError);
      await expect(repos.facilityAssets.insertMany(ctx, [other, { ...other, id: 'AST-NEW', tagCode: asset.tagCode }])).rejects.toThrow(DuplicateKeyError);
      expect(await repos.facilityAssets.list(ctx)).toEqual([asset]);
    });
  });

  describe('maintenance tickets', () => {
    it('stores whole tickets, finds them, and updates only the given fields', async () => {
      await repos.facilityAssets.insertMany(ctx, seedAssets);
      await repos.maintenanceTickets.insertMany(ctx, seedTickets);
      const ticket: MaintenanceTicket = { ...seedTickets[0], id: 'TKT-NEW', eta: null };
      await repos.maintenanceTickets.insert(ctx, ticket);
      expect(await repos.maintenanceTickets.count(ctx)).toBe(seedTickets.length + 1);
      expect(byId(await repos.maintenanceTickets.list(ctx))).toEqual(byId([...seedTickets, ticket]));
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-NEW')).toEqual(ticket);
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-MISSING')).toBeNull();

      await repos.maintenanceTickets.update(ctx, 'TKT-NEW', { status: 'Resolved', resolvedAt: '2026-12-16T00:00:00.000Z' });
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-NEW')).toEqual({ ...ticket, status: 'Resolved', resolvedAt: '2026-12-16T00:00:00.000Z' });
      await repos.maintenanceTickets.update(ctx, 'TKT-MISSING', { status: 'Closed' });
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-MISSING')).toBeNull();

      await expect(repos.maintenanceTickets.insert(ctx, ticket)).rejects.toThrow(DuplicateKeyError);
      await expect(repos.maintenanceTickets.insertMany(ctx, [{ ...ticket, id: 'TKT-OTHER' }, ticket])).rejects.toThrow(DuplicateKeyError);
      expect(await repos.maintenanceTickets.findById(ctx, 'TKT-OTHER')).toBeNull();
      await repos.maintenanceTickets.deleteAll(ctx);
      expect(await repos.maintenanceTickets.count(ctx)).toBe(0);
    });
  });

  describe('maintenance schedules and cleaning records', () => {
    beforeEach(async () => {
      await repos.locations.insert(ctx, location('LOC-SECOND', ctx.tenantId));
      await repos.facilityAssets.insertMany(ctx, seedAssets);
    });

    it('stores records whole, finds them, and replaces one on save', async () => {
      await repos.maintenanceSchedules.insert(ctx, maintenanceSchedule('PMS-1'));
      await repos.maintenanceSchedules.insert(ctx, maintenanceSchedule('PMS-2', { active: false }));
      await repos.maintenanceSchedules.save(ctx, maintenanceSchedule('PMS-2', { nextDueOn: '2027-01-01', completions: [] }));
      await repos.maintenanceSchedules.save(ctx, maintenanceSchedule('PMS-MISSING'));
      expect(byId(await repos.maintenanceSchedules.list(ctx))).toEqual([
        maintenanceSchedule('PMS-1'), maintenanceSchedule('PMS-2', { nextDueOn: '2027-01-01', completions: [] })
      ]);
      expect(await repos.maintenanceSchedules.findById(ctx, 'PMS-1')).toEqual(maintenanceSchedule('PMS-1'));
      expect(await repos.maintenanceSchedules.findById(ctx, 'PMS-MISSING')).toBeNull();
      await expect(repos.maintenanceSchedules.insert(ctx, maintenanceSchedule('PMS-1'))).rejects.toThrow(DuplicateKeyError);
      await repos.maintenanceSchedules.deleteAll(ctx);
      expect(await repos.maintenanceSchedules.list(ctx)).toEqual([]);
    });

    it('keeps area names unique within a location, ignoring case', async () => {
      await repos.hygieneAreas.insert(ctx, hygieneArea('HYA-1', { name: 'Locker room' }));
      await repos.hygieneAreas.insert(ctx, hygieneArea('HYA-2', { name: 'Showers' }));
      await expect(repos.hygieneAreas.insert(ctx, hygieneArea('HYA-3', { name: 'LOCKER ROOM' }))).rejects.toThrow(DuplicateKeyError);
      await expect(repos.hygieneAreas.save(ctx, hygieneArea('HYA-2', { name: 'locker room' }))).rejects.toThrow(DuplicateKeyError);
      await repos.hygieneAreas.insert(ctx, hygieneArea('HYA-3', { name: 'Locker room', locationId: 'LOC-SECOND' }));
      expect(await repos.hygieneAreas.list(ctx)).toHaveLength(3);
    });

    it('refuses a record at a location that is not one of the tenant\'s, or naming a record that does not exist', async () => {
      await expect(repos.maintenanceSchedules.insert(ctx, maintenanceSchedule('PMS-1', { locationId: 'LOC-UNKNOWN' }))).rejects.toThrow();
      await expect(repos.maintenanceSchedules.insert(ctx, maintenanceSchedule('PMS-1', { assetId: 'AST-UNKNOWN' }))).rejects.toThrow();
      await expect(repos.hygieneLogs.insert(ctx, hygieneLog('HYL-1', 'HYA-UNKNOWN'))).rejects.toThrow();
      await repos.hygieneAreas.insert(ctx, hygieneArea('HYA-1'));
      await expect(repos.hygieneAreas.save(ctx, hygieneArea('HYA-1', { locationId: 'LOC-UNKNOWN' }))).rejects.toThrow();
      // Tenant A's area, named by tenant B's record.
      await expect(repos.hygieneLogs.insert(tenantB, hygieneLog('HYL-1', 'HYA-1', { locationId: MAIN }))).rejects.toThrow();
      await repos.hygieneLogs.insert(ctx, hygieneLog('HYL-1', 'HYA-1'));
      expect(await repos.hygieneLogs.list(ctx)).toEqual([hygieneLog('HYL-1', 'HYA-1')]);
      expect(await repos.hygieneAreas.findById(ctx, 'HYA-1')).toEqual(hygieneArea('HYA-1'));
      expect(await repos.hygieneLogs.list(tenantB)).toEqual([]);
      // An area cannot go while its log names it.
      await expect(repos.hygieneAreas.deleteAll(ctx)).rejects.toThrow();
      await expect(repos.locations.deleteAll(ctx)).rejects.toThrow();
    });

    it('replaces a facility asset on save, keeping tag codes unique', async () => {
      const [first, second] = seedAssets;
      await repos.facilityAssets.save(ctx, { ...first, make: 'Rebuilt', locationId: 'LOC-SECOND' });
      expect(await repos.facilityAssets.findById(ctx, first.id)).toEqual({ ...first, make: 'Rebuilt', locationId: 'LOC-SECOND' });
      await expect(repos.facilityAssets.save(ctx, { ...second, tagCode: first.tagCode })).rejects.toThrow(DuplicateKeyError);
      await expect(repos.facilityAssets.save(ctx, { ...second, locationId: 'LOC-UNKNOWN' })).rejects.toThrow();
      await repos.facilityAssets.save(ctx, { ...first, id: 'AST-MISSING', tagCode: 'NEW-TAG' });
      expect(await repos.facilityAssets.findById(ctx, 'AST-MISSING')).toBeNull();
    });
  });

  describe('loyalty records', () => {
    beforeEach(async () => {
      await repos.members.insertMany(ctx, seedMembers);
      await repos.perks.insert(ctx, perk('PRK-1'));
    });
    const [first, second] = seedMembers;

    it('keeps each member\'s entries, finds them, and deletes them with the member, or one by one', async () => {
      await repos.loyaltyEntries.insert(ctx, loyaltyEntry('LYE-1', first.id));
      await repos.loyaltyEntries.insert(ctx, loyaltyEntry('LYE-2', first.id, { activity: 'redemption', points: -75 }));
      await repos.loyaltyEntries.insert(ctx, loyaltyEntry('LYE-3', second.id));
      expect(byId(await repos.loyaltyEntries.listForMember(ctx, first.id))).toEqual([
        loyaltyEntry('LYE-1', first.id), loyaltyEntry('LYE-2', first.id, { activity: 'redemption', points: -75 })
      ]);
      expect(await repos.loyaltyEntries.listForMember(tenantB, first.id)).toEqual([]);
      expect(await repos.loyaltyEntries.delete(ctx, 'LYE-2')).toBe(true);
      expect(await repos.loyaltyEntries.delete(ctx, 'LYE-2')).toBe(false);
      await repos.loyaltyEntries.deleteForMember(ctx, first.id);
      expect(await repos.loyaltyEntries.list(ctx)).toEqual([loyaltyEntry('LYE-3', second.id)]);
      await expect(repos.loyaltyEntries.insert(ctx, loyaltyEntry('LYE-4', 'MEM-UNKNOWN'))).rejects.toThrow();
      // A member cannot go while an entry names them.
      await expect(repos.members.deleteAll(ctx)).rejects.toThrow();
    });

    it('keeps coupon codes unique, and refuses a coupon of a perk or member that does not exist', async () => {
      await repos.perkCoupons.insert(ctx, coupon('CPN-1', first.id, 'PRK-1'));
      await expect(repos.perkCoupons.insert(ctx, coupon('CPN-2', second.id, 'PRK-1', { code: 'CODE-CPN-1' }))).rejects.toThrow(DuplicateKeyError);
      await expect(repos.perkCoupons.insert(ctx, coupon('CPN-2', first.id, 'PRK-UNKNOWN'))).rejects.toThrow();
      await repos.perkCoupons.save(ctx, coupon('CPN-1', first.id, 'PRK-1', { usedAt: '2026-12-02T00:00:00.000Z' }));
      expect((await repos.perkCoupons.findById(ctx, 'CPN-1'))!.usedAt).toBe('2026-12-02T00:00:00.000Z');
      await expect(repos.perks.deleteAll(ctx)).rejects.toThrow();
      await repos.perks.save(ctx, perk('PRK-1', { active: false }));
      expect(await repos.perks.findById(ctx, 'PRK-1')).toEqual(perk('PRK-1', { active: false }));
    });

    it('gives each member one referral code, and each member at most one referral', async () => {
      await repos.referralCodes.insert(ctx, { id: 'REF-A', memberId: first.id, createdAt: 'c' });
      await expect(repos.referralCodes.insert(ctx, { id: 'REF-B', memberId: first.id, createdAt: 'c' })).rejects.toThrow(DuplicateKeyError);
      await expect(repos.referralCodes.insert(ctx, { id: 'REF-A', memberId: second.id, createdAt: 'c' })).rejects.toThrow(DuplicateKeyError);
      expect(await repos.referralCodes.listForMember(ctx, first.id)).toEqual([{ id: 'REF-A', memberId: first.id, createdAt: 'c' }]);

      await repos.referrals.insert(ctx, referral('RFL-1', first.id, second.id));
      await expect(repos.referrals.insert(ctx, referral('RFL-2', first.id, second.id))).rejects.toThrow(DuplicateKeyError);
      await expect(repos.referrals.insert(ctx, referral('RFL-2', first.id, 'MEM-UNKNOWN'))).rejects.toThrow();
      await repos.referrals.save(ctx, referral('RFL-1', first.id, second.id, { status: 'converted', convertedAt: 'x' }));
      expect(await repos.referrals.list(ctx)).toEqual([referral('RFL-1', first.id, second.id, { status: 'converted', convertedAt: 'x' })]);
    });
  });

  describe('roaming rules, the usage ledger, and network agreements', () => {
    beforeEach(async () => {
      await repos.locations.insert(ctx, location('LOC-2', ctx.tenantId));
    });

    it('keeps one rule from a location to another, each naming locations that exist', async () => {
      await repos.roamingRules.insert(ctx, roamingRule('RMR-1'));
      await expect(repos.roamingRules.insert(ctx, roamingRule('RMR-2'))).rejects.toThrow(DuplicateKeyError);
      await repos.roamingRules.insert(ctx, roamingRule('RMR-2', { fromLocationId: 'LOC-2', toLocationId: MAIN }));
      await expect(repos.roamingRules.insert(ctx, roamingRule('RMR-3', { toLocationId: 'LOC-UNKNOWN' }))).rejects.toThrow();
      await expect(repos.roamingRules.insert(ctx, roamingRule('RMR-3', { fromLocationId: 'LOC-UNKNOWN', toLocationId: MAIN }))).rejects.toThrow();
      await repos.roamingRules.save(ctx, roamingRule('RMR-1', { monthlyFreeVisits: 2, overQuotaFeeCents: 500, tiers: ['Gold'] }));
      expect(await repos.roamingRules.findById(ctx, 'RMR-1')).toEqual(roamingRule('RMR-1', { monthlyFreeVisits: 2, overQuotaFeeCents: 500, tiers: ['Gold'] }));
      expect(await repos.roamingRules.list(tenantB)).toEqual([]);
    });

    it('keeps ledger entries that name no other record', async () => {
      await repos.networkVisits.insert(ctx, networkVisit('NVS-1'));
      await repos.networkVisits.insert(ctx, networkVisit('NVS-2', { kind: 'partner-in', memberId: null, memberRef: 'NET-ABC', homeLocationId: null, agreementId: 'AGR-GONE', partnerName: 'Partner' }));
      expect(byId(await repos.networkVisits.list(ctx)).map((visit) => visit.kind)).toEqual(['location', 'partner-in']);
      expect(await repos.networkVisits.delete(ctx, 'NVS-1')).toBe(true);
      expect(await repos.networkVisits.delete(ctx, 'NVS-1')).toBe(false);
    });

    it('keeps one agreement with a partner that has not ended', async () => {
      await repos.networkAgreements.insert(ctx, agreement('AGR-1'));
      await expect(repos.networkAgreements.insert(ctx, agreement('AGR-2', { status: 'active' }))).rejects.toThrow(DuplicateKeyError);
      await repos.networkAgreements.save(ctx, agreement('AGR-1', { status: 'ended' }));
      await repos.networkAgreements.insert(ctx, agreement('AGR-2', { status: 'awaiting-us', ourTerms: null, partnerTerms: OPEN_TERMS }));
      await repos.networkAgreements.insert(tenantB, agreement('AGR-3'));
      expect(byId(await repos.networkAgreements.list(ctx)).map((one) => one.status)).toEqual(['ended', 'awaiting-us']);
    });
  });

  describe('notifications', () => {
    it('keeps one message per dedupe key, replaces it on save, and outlasts its member', async () => {
      await repos.notifications.insert(ctx, notification('MSG-1', { memberId: 'MEM-GONE' }));
      await expect(repos.notifications.insert(ctx, notification('MSG-2', { dedupeKey: 'renewal-due:MEM-1:MSG-1:email' }))).rejects.toThrow(DuplicateKeyError);
      await repos.notifications.insert(tenantB, notification('MSG-1'));
      await repos.notifications.save(ctx, notification('MSG-1', { memberId: 'MEM-GONE', status: 'sent', attempts: 1, sentAt: '2026-12-02T00:00:00.000Z' }));
      expect(await repos.notifications.findById(ctx, 'MSG-1')).toEqual(
        notification('MSG-1', { memberId: 'MEM-GONE', status: 'sent', attempts: 1, sentAt: '2026-12-02T00:00:00.000Z' })
      );
      expect(await repos.notifications.list(ctx)).toHaveLength(1);
    });
  });

  describe('orientation slots and partner waivers', () => {
    it('allow one confirmed booking per slot, and any number cancelled or declined', async () => {
      await repos.members.insertMany(ctx, seedMembers.slice(0, 2));
      await repos.orientationSlots.insert(ctx, orientationSlot('ORS-1'));
      expect(await repos.orientationSlots.findById(ctx, 'ORS-1')).toEqual(orientationSlot('ORS-1'));
      const booking = (id: string, memberId: string, status: OrientationRequest['status']) => ({ ...orientation(id, memberId, status), slotId: 'ORS-1', trainerName: 'Asha' });
      await repos.orientationRequests.insert(ctx, booking('ORI-1', seedMembers[0].id, 'cancelled'));
      await repos.orientationRequests.insert(ctx, booking('ORI-2', seedMembers[0].id, 'confirmed'));
      await expect(repos.orientationRequests.insert(ctx, booking('ORI-3', seedMembers[1].id, 'confirmed'))).rejects.toThrow(DuplicateKeyError);
      await repos.orientationRequests.insert(ctx, orientation('ORI-4', seedMembers[1].id, 'confirmed'));
      await repos.orientationRequests.save(ctx, booking('ORI-2', seedMembers[0].id, 'declined'));
      await repos.orientationRequests.insert(ctx, booking('ORI-3', seedMembers[1].id, 'confirmed'));
      expect((await repos.orientationRequests.list(ctx)).filter((one) => one.status === 'confirmed').map((one) => one.id).sort()).toEqual(['ORI-3', 'ORI-4']);
    });

    it('keep one accepted waiver per agreement and visitor', async () => {
      await repos.partnerWaivers.insert(ctx, partnerWaiver('PWV-1'));
      await expect(repos.partnerWaivers.insert(ctx, partnerWaiver('PWV-2'))).rejects.toThrow(DuplicateKeyError);
      await repos.partnerWaivers.insert(ctx, partnerWaiver('PWV-3', { memberRef: 'NET-DEF' }));
      await repos.partnerWaivers.insert(ctx, partnerWaiver('PWV-4', { agreementId: 'AGR-2' }));
      await repos.partnerWaivers.insert(tenantB, partnerWaiver('PWV-1'));
      expect((await repos.partnerWaivers.list(ctx)).map((one) => one.id).sort()).toEqual(['PWV-1', 'PWV-3', 'PWV-4']);
    });
  });

  describe('member payments', () => {
    it('keeps one payment per Razorpay order, replaces it on save, and outlasts its member', async () => {
      await repos.memberPayments.insert(ctx, memberPayment('PAY-1', { memberId: 'MEM-GONE' }));
      await expect(repos.memberPayments.insert(ctx, memberPayment('PAY-2', { providerOrderId: 'order_PAY-1' }))).rejects.toThrow(DuplicateKeyError);
      await repos.memberPayments.insert(tenantB, memberPayment('PAY-1'));
      await repos.memberPayments.save(ctx, memberPayment('PAY-1', { memberId: 'MEM-GONE', status: 'paid', providerPaymentId: 'pay_1', paidAt: '2026-12-02T00:00:00.000Z' }));
      expect(await repos.memberPayments.findById(ctx, 'PAY-1')).toEqual(
        memberPayment('PAY-1', { memberId: 'MEM-GONE', status: 'paid', providerPaymentId: 'pay_1', paidAt: '2026-12-02T00:00:00.000Z' })
      );
      expect(await repos.memberPayments.list(ctx)).toHaveLength(1);
    });

    it('keeps each tenant\'s payment account, replaces it on save, and removes it', async () => {
      expect(await repos.settings.getPaymentGateway(ctx)).toBeNull();
      const gateway = { provider: 'razorpay' as const, keyId: 'rzp_test_abc123', keySecret: SEALED, webhookSecret: SEALED, connectedAt: '2026-12-26T00:00:00.000Z' };
      await repos.settings.savePaymentGateway(ctx, gateway);
      await repos.settings.savePaymentGateway(ctx, { ...gateway, keyId: 'rzp_live_abc123' });
      expect(await repos.settings.getPaymentGateway(ctx)).toEqual({ ...gateway, keyId: 'rzp_live_abc123' });
      expect(await repos.settings.getPaymentGateway(tenantB)).toBeNull();
      await repos.settings.deletePaymentGateway(ctx);
      await repos.settings.deletePaymentGateway(ctx);
      expect(await repos.settings.getPaymentGateway(ctx)).toBeNull();
    });
  });

  describe('recovery bookings and personal training', () => {
    beforeEach(async () => {
      await repos.members.insertMany(ctx, seedMembers);
      await repos.instructors.insertMany(ctx, [instructor('INS-1')]);
      await repos.recoveryServices.insert(ctx, recoveryService('RCV-1'));
    });
    const [first, second] = seedMembers;

    it('keeps a unit of a slot to one booking that is not cancelled', async () => {
      await repos.recoveryBookings.insert(ctx, recoveryBooking('RCB-1', first.id));
      await expect(repos.recoveryBookings.insert(ctx, recoveryBooking('RCB-2', second.id))).rejects.toThrow(DuplicateKeyError);
      await repos.recoveryBookings.insert(ctx, recoveryBooking('RCB-2', second.id, { unit: 2 }));
      await repos.recoveryBookings.save(ctx, recoveryBooking('RCB-1', first.id, { status: 'cancelled', lateCancellation: true }));
      await repos.recoveryBookings.insert(ctx, recoveryBooking('RCB-3', second.id, { startTime: '07:30' }));
      await repos.recoveryBookings.insert(ctx, recoveryBooking('RCB-4', second.id, { date: '2026-12-11' }));
      // The cancelled booking freed its unit.
      await repos.recoveryBookings.insert(ctx, recoveryBooking('RCB-5', first.id));
      expect((await repos.recoveryBookings.listForMember(ctx, first.id)).map((booking) => booking.id).sort()).toEqual(['RCB-1', 'RCB-5']);
      await expect(repos.recoveryBookings.save(ctx, recoveryBooking('RCB-1', first.id))).rejects.toThrow(DuplicateKeyError);
    });

    it('refuses a booking or session that names a service, member, instructor, or location that does not exist', async () => {
      await expect(repos.recoveryBookings.insert(ctx, recoveryBooking('RCB-1', first.id, { serviceId: 'RCV-UNKNOWN' }))).rejects.toThrow();
      await expect(repos.recoveryBookings.insert(ctx, recoveryBooking('RCB-1', 'MEM-UNKNOWN'))).rejects.toThrow();
      await expect(repos.recoveryBookings.insert(ctx, recoveryBooking('RCB-1', first.id, { locationId: 'LOC-UNKNOWN' }))).rejects.toThrow();
      await expect(repos.recoveryServices.insert(ctx, recoveryService('RCV-2', { locationId: 'LOC-UNKNOWN' }))).rejects.toThrow();
      await expect(repos.ptSessions.insert(ctx, ptSession('PTS-1', first.id, { instructorId: 'INS-UNKNOWN' }))).rejects.toThrow();
      await expect(repos.ptSessions.insert(ctx, ptSession('PTS-1', first.id, { locationId: 'LOC-UNKNOWN' }))).rejects.toThrow();
      await expect(repos.ptCreditEntries.insert(ctx, creditEntry('PTC-1', 'MEM-UNKNOWN'))).rejects.toThrow();
      await repos.ptSessions.insert(ctx, ptSession('PTS-1', first.id));
      await repos.ptCreditEntries.insert(ctx, creditEntry('PTC-1', first.id));
      await repos.ptCreditEntries.insert(ctx, creditEntry('PTC-2', first.id, { credits: -1, reason: 'session' }));
      expect(byId(await repos.ptCreditEntries.listForMember(ctx, first.id))).toEqual([
        creditEntry('PTC-1', first.id), creditEntry('PTC-2', first.id, { credits: -1, reason: 'session' })
      ]);
      await repos.ptSessions.save(ctx, ptSession('PTS-1', first.id, { status: 'attended' }));
      expect((await repos.ptSessions.findById(ctx, 'PTS-1'))!.status).toBe('attended');
      await expect(repos.instructors.deleteAll(ctx)).rejects.toThrow();
    });

    it('keeps the no-show policy per tenant', async () => {
      expect(await repos.settings.getOfferingPolicy(ctx)).toBeNull();
      const policy = { cancelCutoffHours: 12, noShowLimit: 2, windowDays: 60, blockDays: 14 };
      await repos.settings.saveOfferingPolicy(ctx, policy);
      await repos.settings.saveOfferingPolicy(ctx, { ...policy, blockDays: 3 });
      expect(await repos.settings.getOfferingPolicy(ctx)).toEqual({ ...policy, blockDays: 3 });
      expect(await repos.settings.getOfferingPolicy(tenantB)).toBeNull();
    });

    it('keeps the membership pricing and the waiver per tenant, replacing each on save', async () => {
      expect(await repos.settings.getMembershipPricing(ctx)).toBeNull();
      expect(await repos.settings.getWaiver(ctx)).toBeNull();
      const plan = { id: 'Basic' as const, name: 'Basic', monthlyPrice: 999, description: 'Floor', perks: ['Lockers'], offered: true };
      await repos.settings.saveMembershipPricing(ctx, { plans: [plan], gstin: null });
      await repos.settings.saveMembershipPricing(ctx, { plans: [{ ...plan, monthlyPrice: 1099 }], gstin: '29ABCDE1234F1Z5' });
      expect(await repos.settings.getMembershipPricing(ctx)).toEqual({ plans: [{ ...plan, monthlyPrice: 1099 }], gstin: '29ABCDE1234F1Z5' });
      await repos.settings.saveWaiver(ctx, { version: 'studio-v1', text: 'First', updatedAt: '2026-12-26T00:00:00.000Z' });
      await repos.settings.saveWaiver(ctx, { version: 'studio-v2', text: 'Second', updatedAt: '2026-12-27T00:00:00.000Z' });
      expect(await repos.settings.getWaiver(ctx)).toEqual({ version: 'studio-v2', text: 'Second', updatedAt: '2026-12-27T00:00:00.000Z' });
      expect(await repos.settings.getMembershipPricing(tenantB)).toBeNull();
      expect(await repos.settings.getWaiver(tenantB)).toBeNull();
    });
  });

  describe('orientation requests', () => {
    beforeEach(async () => {
      await parents(ctx);
      await repos.orientationRequests.insert(ctx, orientation('ORI-1', 'MEM-1', 'confirmed'));
      await repos.orientationRequests.insert(ctx, orientation('ORI-2', 'MEM-1'));
      await repos.orientationRequests.insert(ctx, orientation('ORI-3', 'MEM-2'));
    });

    it('lists requests and finds pending ones, for a member or by id', async () => {
      expect(ids(await repos.orientationRequests.list(ctx))).toEqual(['ORI-1', 'ORI-2', 'ORI-3']);
      expect(ids(await repos.orientationRequests.listForMember(ctx, 'MEM-1'))).toEqual(['ORI-1', 'ORI-2']);
      expect(await repos.orientationRequests.findPendingForMember(ctx, 'MEM-1')).toEqual(orientation('ORI-2', 'MEM-1'));
      expect(await repos.orientationRequests.findPendingForMember(ctx, 'MEM-3')).toBeNull();

      expect(await repos.orientationRequests.findPending(ctx, 'ORI-2')).toEqual(orientation('ORI-2', 'MEM-1'));
      expect(await repos.orientationRequests.findPending(ctx, 'ORI-2', 'MEM-1')).toEqual(orientation('ORI-2', 'MEM-1'));
      expect(await repos.orientationRequests.findPending(ctx, 'ORI-2', 'MEM-2')).toBeNull();
      expect(await repos.orientationRequests.findPending(ctx, 'ORI-1')).toBeNull();
      expect(await repos.orientationRequests.findPending(ctx, 'ORI-MISSING')).toBeNull();
    });

    it('replaces a request on save, rejects a taken id, and deletes by member or all', async () => {
      const confirmed = { ...orientation('ORI-2', 'MEM-1', 'confirmed'), confirmedAt: '2026-12-16T00:00:00.000Z', confirmedBy: 'USR-STAFF' };
      await repos.orientationRequests.save(ctx, confirmed);
      expect(await repos.orientationRequests.findPendingForMember(ctx, 'MEM-1')).toBeNull();
      expect((await repos.orientationRequests.listForMember(ctx, 'MEM-1')).find((request) => request.id === 'ORI-2')).toEqual(confirmed);
      await expect(repos.orientationRequests.insert(ctx, orientation('ORI-3', 'MEM-4'))).rejects.toThrow(DuplicateKeyError);

      await repos.orientationRequests.deleteForMember(ctx, 'MEM-1');
      expect(ids(await repos.orientationRequests.list(ctx))).toEqual(['ORI-3']);
      await repos.orientationRequests.deleteAll(ctx);
      expect(await repos.orientationRequests.list(ctx)).toEqual([]);
    });
  });

  describe('references between records', () => {
    beforeEach(async () => {
      await parents(ctx);
      await repos.facilityAssets.insertMany(ctx, seedAssets);
    });

    it('refuses a record that names a member, class, or asset that does not exist', async () => {
      await expect(repos.classBookings.insert(ctx, booking('MEM-MISSING', 'CLS-A'))).rejects.toThrow();
      await expect(repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-MISSING'))).rejects.toThrow();
      await expect(repos.classWaitlist.insert(ctx, waitlistEntry('MEM-MISSING', 'CLS-A', '2026-12-01T10:00:00.000Z'))).rejects.toThrow();
      await expect(repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-MISSING', '2026-12-01T10:00:00.000Z'))).rejects.toThrow();
      await expect(repos.accessPasses.issue(ctx, { memberId: 'MEM-MISSING', tokenHash: 'pass', expiresAt: '2027-01-01T00:00:00.000Z' })).rejects.toThrow();
      await expect(repos.orientationRequests.insert(ctx, orientation('ORI-1', 'MEM-MISSING'))).rejects.toThrow();
      await expect(repos.maintenanceTickets.insert(ctx, { ...seedTickets[0], id: 'TKT-X', assetId: 'AST-MISSING' })).rejects.toThrow();
      await expect(repos.maintenanceTickets.insertMany(ctx, [{ ...seedTickets[0], id: 'TKT-Y', assetId: 'AST-MISSING' }])).rejects.toThrow();
      // A member of tenant B, named by a record of tenant A.
      await repos.members.insert(tenantB, { ...seedMembers[0], id: 'MEM-B-ONLY' });
      await expect(repos.classBookings.insert(ctx, booking('MEM-B-ONLY', 'CLS-A'))).rejects.toThrow();
      expect(await repos.classBookings.count(ctx)).toBe(0);
      expect(await repos.classWaitlist.count(ctx)).toBe(0);
      expect(await repos.accessPasses.count(ctx)).toBe(0);
      expect(await repos.orientationRequests.list(ctx)).toEqual([]);
      expect(await repos.maintenanceTickets.count(ctx)).toBe(0);
    });

    it('refuses to delete a member, class, or asset that a record names, outside a unit of work', async () => {
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A'));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-2', 'CLS-B', '2026-12-01T10:00:00.000Z'));
      await repos.accessPasses.issue(ctx, { memberId: 'MEM-3', tokenHash: 'pass', expiresAt: '2027-01-01T00:00:00.000Z' });
      await repos.orientationRequests.insert(ctx, orientation('ORI-1', 'MEM-4'));
      await repos.maintenanceTickets.insert(ctx, { ...seedTickets[0], id: 'TKT-1', assetId: seedAssets[0].id });
      for (const id of ['MEM-1', 'MEM-2', 'MEM-3', 'MEM-4']) {
        await expect(repos.members.delete(ctx, id)).rejects.toThrow();
      }
      await expect(repos.members.deleteAll(ctx)).rejects.toThrow();
      await expect(repos.classes.deleteAll(ctx)).rejects.toThrow();
      await expect(repos.facilityAssets.deleteAll(ctx)).rejects.toThrow();
      expect(await repos.members.count(ctx)).toBe(4);
      expect(await repos.classes.count(ctx)).toBe(2);
      expect(await repos.facilityAssets.count(ctx)).toBe(seedAssets.length);

      // Once nothing names them, they can go.
      await repos.classWaitlist.deleteForMember(ctx, 'MEM-2');
      expect(await repos.members.delete(ctx, 'MEM-2')).toBe(true);
      await repos.accessPasses.deleteForMember(ctx, 'MEM-3');
      expect(await repos.members.delete(ctx, 'MEM-3')).toBe(true);
    });

    it('checks references when a unit of work ends, so its steps may come in any order', async () => {
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A'));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-B', '2026-12-01T10:00:00.000Z'));
      // Member first, then what names it: accepted.
      await persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.members.delete(ctx, 'MEM-1');
        await tx.classBookings.delete(ctx, booking('MEM-1', 'CLS-A').id);
        await tx.classWaitlist.deleteForMember(ctx, 'MEM-1');
      });
      expect(await repos.members.findById(ctx, 'MEM-1')).toBeNull();
      // A booking before its member: accepted too.
      await persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.classBookings.insert(ctx, booking('MEM-NEW', 'CLS-A'));
        await tx.members.insert(ctx, { ...seedMembers[0], id: 'MEM-NEW' });
      });
      // A member removed while a booking still names it: the whole unit of work is undone.
      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.orientationRequests.insert(ctx, orientation('ORI-9', 'MEM-2'));
        await tx.members.delete(ctx, 'MEM-NEW');
      })).rejects.toThrow();
      expect(await repos.members.findById(ctx, 'MEM-NEW')).not.toBeNull();
      expect(await repos.orientationRequests.list(ctx)).toEqual([]);
    });

    it('does not blame a write outside a unit of work for the unfinished steps of a unit of work', async () => {
      await repos.classBookings.insert(ctx, booking('MEM-1', 'CLS-A'));
      const halfDone = deferred();
      const mayFinish = deferred();
      const work = persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.members.delete(ctx, 'MEM-1');
        halfDone.resolve();
        await mayFinish.promise;
        await tx.classBookings.delete(ctx, booking('MEM-1', 'CLS-A').id);
      });
      // Fails fast instead of waiting forever if the unit of work fails before it is half done.
      await Promise.race([halfDone.promise, work]);
      // MEM-1's booking names a member the unit of work has removed for now; this write has nothing to do with it.
      await repos.classBookings.insert(ctx, booking('MEM-2', 'CLS-B'));
      mayFinish.resolve();
      await work;
      expect(ids(await repos.classBookings.list(ctx))).toEqual(['BKG-MEM-2-CLS-B']);
    });

    it('deletes a member\'s waitlist entries and access pass, and only theirs', async () => {
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-A', '2026-12-01T10:00:00.000Z'));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-1', 'CLS-B', '2026-12-01T10:00:00.000Z', { status: 'cancelled' }));
      await repos.classWaitlist.insert(ctx, waitlistEntry('MEM-2', 'CLS-A', '2026-12-01T10:01:00.000Z'));
      await repos.accessPasses.issue(ctx, { memberId: 'MEM-1', tokenHash: 'pass-1', expiresAt: '2027-01-01T00:00:00.000Z' });
      await repos.accessPasses.issue(ctx, { memberId: 'MEM-2', tokenHash: 'pass-2', expiresAt: '2027-01-01T00:00:00.000Z' });
      await repos.classWaitlist.deleteForMember(ctx, 'MEM-1');
      await repos.accessPasses.deleteForMember(ctx, 'MEM-1');
      expect(ids(await repos.classWaitlist.list(ctx))).toEqual(['WL-MEM-2-CLS-A']);
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-1', 'pass-1')).toBeNull();
      expect(await repos.accessPasses.findUnconsumed(ctx, 'MEM-2', 'pass-2')).not.toBeNull();
    });
  });

  describe('unit of work', () => {
    it('returns the result of its work and keeps the writes', async () => {
      const result = await persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.members.insert(ctx, seedMembers[0]);
        await tx.users.insert(ctx, user('USR-1', 'one@example.test'));
        return 'done';
      });
      expect(result).toBe('done');
      expect(await repos.members.findById(ctx, seedMembers[0].id)).toEqual(seedMembers[0]);
      expect(await repos.users.count(ctx)).toBe(1);
    });

    it('runs units of work for one tenant one at a time, in the order they started', async () => {
      const events: string[] = [];
      const firstMayFinish = deferred();
      const first = persistence.unitOfWork.run(ctx, async () => {
        events.push('first started');
        await firstMayFinish.promise;
        events.push('first finished');
        return 1;
      });
      const second = persistence.unitOfWork.run(ctx, async () => {
        events.push('second started');
        return 2;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(events).toEqual(['first started']);
      firstMayFinish.resolve();
      expect(await Promise.all([first, second])).toEqual([1, 2]);
      expect(events).toEqual(['first started', 'first finished', 'second started']);
    });

    it('passes on the failure of its work and then runs the next one', async () => {
      await expect(persistence.unitOfWork.run(ctx, async () => {
        throw new Error('work failed');
      })).rejects.toThrow('work failed');
      expect(await persistence.unitOfWork.run(ctx, async () => 'next')).toBe('next');
    });

    it('refuses to start a unit of work inside another one', async () => {
      await expect(persistence.unitOfWork.run(ctx, () => persistence.unitOfWork.run(ctx, async () => 'inner')))
        .rejects.toThrow('A unit of work cannot start inside another one');
      expect(await persistence.unitOfWork.run(ctx, async () => 'next')).toBe('next');
    });

    it('undoes every write of work that fails', async () => {
      const [kept, changed, removed] = seedMembers;
      await repos.members.insertMany(ctx, [kept, changed, removed]);
      await repos.classes.insertMany(ctx, [studioClass('CLS-A', { capacity: 5, spotsLeft: 2 })]);
      await repos.settings.saveBranding(ctx, { studioName: 'Before' } as any);
      await repos.plans.save({ ...(await repos.plans.findByCode('GROWTH'))!, includedSeats: 11 });

      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.members.insert(ctx, { ...kept, id: 'MEM-ADDED' });
        await tx.members.save(ctx, { ...changed, name: 'Changed' });
        await tx.members.delete(ctx, removed.id);
        await tx.classes.reserveSpot(ctx, 'CLS-A');
        await tx.settings.saveBranding(ctx, { studioName: 'After' } as any);
        await tx.settings.insertAccessPassKey(ctx, 'key-in-failed-work');
        await tx.settings.saveStudioProfile(ctx, { name: 'After' } as never);
        await tx.locations.insert(ctx, location('LOC-ADDED', ctx.tenantId));
        await tx.locations.save(ctx, location(MAIN, ctx.tenantId, { name: 'Changed' }));
        await tx.plans.save({ ...(await tx.plans.findByCode('GROWTH'))!, includedSeats: 99 });
        await tx.users.insert(ctx, user('USR-1', 'one@example.test'));
        await tx.users.insert(ctx, user('USR-2', 'one@example.test'));
      })).rejects.toThrow(DuplicateKeyError);

      expect(byId(await repos.members.list(ctx))).toEqual(byId([kept, changed, removed]));
      expect((await repos.classes.findById(ctx, 'CLS-A'))!.spotsLeft).toBe(2);
      expect(await repos.settings.getBranding(ctx)).toEqual({ studioName: 'Before' });
      expect(await repos.settings.getAccessPassKey(ctx)).toBeNull();
      expect(await repos.settings.getStudioProfile(ctx)).toBeNull();
      expect(await repos.locations.list(ctx)).toEqual([location(MAIN, ctx.tenantId)]);
      expect((await repos.plans.findByCode('GROWTH'))!.includedSeats).toBe(11);
      expect(await repos.users.count(ctx)).toBe(0);
    });
  });

  describe('tenant isolation', () => {
    /** One record in every tenant-owned repository. */
    async function fill(tenant: TenantContext): Promise<void> {
      await repos.members.insertMany(tenant, [...seedMembers, { ...seedMembers[0], id: 'MEM-1' }]);
      await repos.locations.insert(tenant, location('LOC-SECOND', tenant.tenantId));
      await repos.settings.saveStudioProfile(tenant, { name: `Studio ${tenant.tenantId}` } as never);
      await repos.rooms.insertMany(tenant, [room('ROOM-1')]);
      await repos.instructors.insertMany(tenant, [instructor('INS-1')]);
      await repos.classes.insertMany(tenant, seedClasses);
      await repos.classSubstitutions.insert(tenant, substitution('SUB-1', seedClasses[0].id, '2026-12-07'));
      await repos.classBookings.insert(tenant, booking('MEM-1', seedClasses[0].id));
      await repos.classWaitlist.insert(tenant, waitlistEntry('MEM-1', seedClasses[1].id, '2026-12-01T10:00:00.000Z'));
      await repos.enrollments.insert(tenant, enrollment('ENR-1', 'MEM-1'));
      await repos.users.insert(tenant, user('USR-1', 'shared@example.test', { role: 'member', memberId: 'MEM-1' }));
      await repos.sessions.insert(tenant, session('hash-1', 'USR-1', '2026-12-31T00:00:00.000Z'));
      await repos.settings.saveBranding(tenant, { studioName: `Studio ${tenant.tenantId}` } as any);
      await repos.settings.insertAccessPassKey(tenant, `key-${tenant.tenantId}`);
      await repos.accessPasses.issue(tenant, { memberId: 'MEM-1', tokenHash: 'pass-1', expiresAt: '2026-12-31T00:00:00.000Z' });
      await repos.facilityAssets.insertMany(tenant, seedAssets);
      await repos.maintenanceTickets.insertMany(tenant, seedTickets);
      await repos.orientationRequests.insert(tenant, orientation('ORI-1', 'MEM-1'));
      await repos.maintenanceSchedules.insert(tenant, maintenanceSchedule('PMS-1'));
      await repos.hygieneAreas.insert(tenant, hygieneArea('HYA-1'));
      await repos.hygieneLogs.insert(tenant, hygieneLog('HYL-1', 'HYA-1'));
      await repos.perks.insert(tenant, perk('PRK-1'));
      await repos.loyaltyEntries.insert(tenant, loyaltyEntry('LYE-1', 'MEM-1'));
      await repos.perkCoupons.insert(tenant, coupon('CPN-1', 'MEM-1', 'PRK-1'));
      await repos.referralCodes.insert(tenant, { id: 'REF-1', memberId: 'MEM-1', createdAt: '2026-12-01T00:00:00.000Z' });
      await repos.referrals.insert(tenant, referral('RFL-1', 'MEM-1', seedMembers[0].id));
      await repos.recoveryServices.insert(tenant, recoveryService('RCV-1'));
      await repos.recoveryBookings.insert(tenant, recoveryBooking('RCB-1', 'MEM-1'));
      await repos.ptCreditEntries.insert(tenant, creditEntry('PTC-1', 'MEM-1'));
      await repos.ptSessions.insert(tenant, ptSession('PTS-1', 'MEM-1'));
      await repos.locations.insert(tenant, location('LOC-2', tenant.tenantId));
      await repos.roamingRules.insert(tenant, roamingRule('RMR-1'));
      await repos.networkVisits.insert(tenant, networkVisit('NVS-1'));
      await repos.networkAgreements.insert(tenant, agreement('AGR-1'));
      await repos.settings.saveOfferingPolicy(tenant, { cancelCutoffHours: 4, noShowLimit: 3, windowDays: 30, blockDays: 7 });
      await repos.settings.saveMembershipPricing(tenant, { plans: [], gstin: null });
      await repos.settings.saveWaiver(tenant, { version: 'studio-v1', text: 'Waiver', updatedAt: '2026-12-26T00:00:00.000Z' });
      await repos.memberPayments.insert(tenant, memberPayment('PAY-1'));
      await repos.notifications.insert(tenant, notification('MSG-1'));
      await repos.orientationSlots.insert(tenant, orientationSlot('ORS-1'));
      await repos.partnerWaivers.insert(tenant, partnerWaiver('PWV-1'));
      await repos.walletPasses.insert(tenant, { id: 'WLT-1', memberId: 'MEM-1', platform: 'apple', tokenHash: 'hash', issuedAt: '2026-12-27T00:00:00.000Z', revokedAt: null, lastUsedAt: null });
      await repos.settings.savePaymentGateway(tenant, {
        provider: 'razorpay', keyId: 'rzp_test_abc123', keySecret: SEALED, webhookSecret: SEALED, connectedAt: '2026-12-26T00:00:00.000Z'
      });
    }

    async function expectEmpty(tenant: TenantContext): Promise<void> {
      expect(await repos.members.count(tenant)).toBe(0);
      expect(await repos.members.findById(tenant, seedMembers[0].id)).toBeNull();
      // Only its own main location (beforeEach), not the other tenant's.
      expect(await repos.locations.list(tenant)).toEqual([location(MAIN, tenant.tenantId)]);
      expect(await repos.settings.getStudioProfile(tenant)).toBeNull();
      expect(await repos.classes.list(tenant)).toEqual([]);
      expect(await repos.rooms.list(tenant)).toEqual([]);
      expect(await repos.instructors.list(tenant)).toEqual([]);
      expect(await repos.classSubstitutions.list(tenant)).toEqual([]);
      expect(await repos.classBookings.list(tenant)).toEqual([]);
      expect(await repos.classWaitlist.list(tenant)).toEqual([]);
      expect(await repos.enrollments.findByMember(tenant, 'MEM-1')).toBeNull();
      expect(await repos.users.findByEmail(tenant, 'shared@example.test')).toBeNull();
      expect(await repos.sessions.findByTokenHash(tenant, 'hash-1')).toBeNull();
      expect(await repos.settings.getBranding(tenant)).toBeNull();
      expect(await repos.settings.getAccessPassKey(tenant)).toBeNull();
      expect(await repos.accessPasses.findUnconsumed(tenant, 'MEM-1', 'pass-1')).toBeNull();
      expect(await repos.facilityAssets.list(tenant)).toEqual([]);
      expect(await repos.maintenanceTickets.list(tenant)).toEqual([]);
      expect(await repos.orientationRequests.list(tenant)).toEqual([]);
      expect(await repos.maintenanceSchedules.list(tenant)).toEqual([]);
      expect(await repos.hygieneAreas.list(tenant)).toEqual([]);
      expect(await repos.hygieneLogs.findById(tenant, 'HYL-1')).toBeNull();
      expect(await repos.perks.list(tenant)).toEqual([]);
      expect(await repos.loyaltyEntries.listForMember(tenant, 'MEM-1')).toEqual([]);
      expect(await repos.perkCoupons.list(tenant)).toEqual([]);
      expect(await repos.referralCodes.findById(tenant, 'REF-1')).toBeNull();
      expect(await repos.referrals.list(tenant)).toEqual([]);
      expect(await repos.recoveryServices.list(tenant)).toEqual([]);
      expect(await repos.recoveryBookings.listForMember(tenant, 'MEM-1')).toEqual([]);
      expect(await repos.ptCreditEntries.listForMember(tenant, 'MEM-1')).toEqual([]);
      expect(await repos.ptSessions.list(tenant)).toEqual([]);
      expect(await repos.roamingRules.list(tenant)).toEqual([]);
      expect(await repos.networkVisits.list(tenant)).toEqual([]);
      expect(await repos.networkAgreements.list(tenant)).toEqual([]);
      expect(await repos.settings.getOfferingPolicy(tenant)).toBeNull();
      expect(await repos.settings.getMembershipPricing(tenant)).toBeNull();
      expect(await repos.settings.getWaiver(tenant)).toBeNull();
      expect(await repos.memberPayments.list(tenant)).toEqual([]);
      expect(await repos.notifications.list(tenant)).toEqual([]);
      expect(await repos.orientationSlots.list(tenant)).toEqual([]);
      expect(await repos.partnerWaivers.list(tenant)).toEqual([]);
      expect(await repos.walletPasses.listForMember(tenant, 'MEM-1')).toEqual([]);
      expect(await repos.settings.getPaymentGateway(tenant)).toBeNull();
    }

    it('removes all of one tenant\'s records, and then the tenant, leaving other tenants as they were', async () => {
      await fill(ctx);
      await fill(tenantB);
      await repos.invites.insert(tenantB, {
        id: 'INV-1', tokenHash: 'invite-hash', email: 'x@example.test', role: 'staff', expiresAt: '2099-01-01T00:00:00.000Z',
        usedAt: null, createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'USR-1'
      });
      await expect(repos.tenants.delete(tenantB.tenantId)).rejects.toThrow();
      await repos.tenantData.deleteAll(tenantB);
      expect(await repos.members.count(tenantB)).toBe(0);
      expect(await repos.classes.list(tenantB)).toEqual([]);
      expect(await repos.rooms.list(tenantB)).toEqual([]);
      expect(await repos.classBookings.list(tenantB)).toEqual([]);
      expect(await repos.users.count(tenantB)).toBe(0);
      expect(await repos.sessions.findByTokenHash(tenantB, 'hash-1')).toBeNull();
      expect(await repos.settings.getBranding(tenantB)).toBeNull();
      expect(await repos.settings.getStudioProfile(tenantB)).toBeNull();
      expect(await repos.facilityAssets.list(tenantB)).toEqual([]);
      expect(await repos.orientationRequests.list(tenantB)).toEqual([]);
      expect(await repos.invites.findByTokenHash(tenantB, 'invite-hash')).toBeNull();
      expect(await repos.locations.list(tenantB)).toEqual([]);
      await repos.tenants.delete(tenantB.tenantId);
      expect(await repos.tenants.findById(tenantB.tenantId)).toBeNull();
      expect(await repos.members.count(ctx)).toBe(seedMembers.length + 1);
      expect(await repos.settings.getAccessPassKey(ctx)).toBe(`key-${ctx.tenantId}`);
    });

    it('exports every collection a tenant owns, and none of another tenant\'s records (#39)', async () => {
      await fill(ctx);
      await repos.invites.insert(ctx, {
        id: 'INV-1', tokenHash: 'invite-hash', email: 'x@example.test', role: 'staff', expiresAt: '2099-01-01T00:00:00.000Z',
        usedAt: null, createdAt: '2026-12-01T00:00:00.000Z', createdBy: 'USR-1'
      });
      const dump = await repos.tenantData.exportAll(ctx);
      expect(Object.keys(dump).sort()).toEqual([...TENANT_COLLECTIONS].sort());
      for (const collection of TENANT_COLLECTIONS) expect(dump[collection].length, collection).toBeGreaterThan(0);
      expect(dump.members).toHaveLength(seedMembers.length + 1);
      expect(byId(dump.classes as StudioClass[])).toEqual(byId(seedClasses));
      expect(dump.settings).toEqual(expect.arrayContaining([
        { key: 'branding', value: { studioName: `Studio ${ctx.tenantId}` } },
        { key: 'access-pass-signing-key', value: `key-${ctx.tenantId}` }
      ]));
      // The other tenant owns only its main location (beforeEach).
      const other = await repos.tenantData.exportAll(tenantB);
      expect(Object.entries(other).filter(([, rows]) => rows.length > 0).map(([collection]) => collection)).toEqual(['locations']);
      expect(other.locations).toEqual([location(MAIN, tenantB.tenantId)]);
    });

    it('shows a tenant none of another tenant\'s records', async () => {
      await fill(ctx);
      await expectEmpty(tenantB);
      expect(await repos.classes.reserveSpot(tenantB, seedClasses[0].id)).toBe(false);
      expect(await repos.accessPasses.consume(tenantB, 'MEM-1', 'pass-1')).toBe(false);
      expect(await repos.members.delete(tenantB, seedMembers[0].id)).toBe(false);
      expect(await repos.members.count(ctx)).toBe(seedMembers.length + 1);
    });

    it('applies unique keys per tenant, so two tenants can hold the same ids, emails, and keys', async () => {
      await fill(ctx);
      await fill(tenantB);
      expect(await repos.settings.getAccessPassKey(ctx)).toBe(`key-${ctx.tenantId}`);
      expect(await repos.settings.getAccessPassKey(tenantB)).toBe(`key-${tenantB.tenantId}`);
    });

    it('changes and deletes only the given tenant\'s records', async () => {
      await fill(ctx);
      await fill(tenantB);
      await repos.members.save(tenantB, { ...seedMembers[0], name: 'Tenant B' });
      await repos.classBookings.claimCancellation(tenantB, booking('MEM-1', seedClasses[0].id).id);
      // Records that name others go first.
      await repos.classBookings.deleteAll(tenantB);
      await repos.classWaitlist.deleteAll(tenantB);
      await repos.accessPasses.deleteAll(tenantB);
      await repos.orientationRequests.deleteAll(tenantB);
      await repos.maintenanceTickets.deleteAll(tenantB);
      await repos.maintenanceSchedules.deleteAll(tenantB);
      await repos.hygieneLogs.deleteAll(tenantB);
      await repos.hygieneAreas.deleteAll(tenantB);
      await repos.loyaltyEntries.deleteForMember(tenantB, 'MEM-1');
      await repos.perkCoupons.deleteAll(tenantB);
      await repos.perks.deleteAll(tenantB);
      await repos.referralCodes.deleteAll(tenantB);
      await repos.referrals.deleteAll(tenantB);
      await repos.recoveryBookings.deleteForMember(tenantB, 'MEM-1');
      await repos.recoveryServices.deleteAll(tenantB);
      await repos.ptCreditEntries.deleteAll(tenantB);
      await repos.ptSessions.deleteForMember(tenantB, 'MEM-1');
      await repos.roamingRules.deleteAll(tenantB);
      await repos.networkVisits.deleteAll(tenantB);
      await repos.networkAgreements.deleteAll(tenantB);
      await repos.walletPasses.deleteForMember(tenantB, 'MEM-1');
      await repos.members.deleteAll(tenantB);
      await repos.classes.save(tenantB, { ...seedClasses[0], name: 'Tenant B' });
      await repos.classSubstitutions.deleteAll(tenantB);
      await repos.classes.deleteAll(tenantB);
      await repos.rooms.deleteAll(tenantB);
      await repos.instructors.deleteAll(tenantB);
      await repos.enrollments.deleteAll(tenantB);
      await repos.users.delete(tenantB, 'USR-1');
      await repos.sessions.deleteForUser(tenantB, 'USR-1');
      await repos.settings.deleteAccessPassKey(tenantB);
      await repos.facilityAssets.deleteAll(tenantB);
      await repos.locations.deleteAll(tenantB);

      expect(byId(await repos.members.list(ctx))).toEqual(byId([...seedMembers, { ...seedMembers[0], id: 'MEM-1' }]));
      expect(await repos.classBookings.findForMember(ctx, 'MEM-1', seedClasses[0].id)).toMatchObject({ cancellationStarted: false });
      expect(await repos.locations.count(ctx)).toBe(3);
      expect(await repos.settings.getStudioProfile(ctx)).toEqual({ name: `Studio ${ctx.tenantId}` });
      expect(byId(await repos.classes.list(ctx))).toEqual(byId(seedClasses));
      expect(await repos.rooms.list(ctx)).toHaveLength(1);
      expect(await repos.instructors.list(ctx)).toHaveLength(1);
      expect(await repos.classSubstitutions.list(ctx)).toHaveLength(1);
      expect(await repos.classWaitlist.count(ctx)).toBe(1);
      expect(await repos.enrollments.count(ctx)).toBe(1);
      expect(await repos.users.count(ctx)).toBe(1);
      expect(await repos.sessions.findByTokenHash(ctx, 'hash-1')).not.toBeNull();
      expect(await repos.settings.getAccessPassKey(ctx)).toBe(`key-${ctx.tenantId}`);
      expect(await repos.accessPasses.count(ctx)).toBe(1);
      expect(await repos.facilityAssets.count(ctx)).toBe(seedAssets.length);
      expect(await repos.maintenanceTickets.count(ctx)).toBe(seedTickets.length);
      expect(await repos.orientationRequests.list(ctx)).toHaveLength(1);
    });

    it('does not make one tenant\'s unit of work wait for another tenant\'s', async () => {
      const tenantAMayFinish = deferred();
      const tenantA = persistence.unitOfWork.run(ctx, async () => {
        await tenantAMayFinish.promise;
        return 'A';
      });
      expect(await persistence.unitOfWork.run(tenantB, async () => 'B')).toBe('B');
      tenantAMayFinish.resolve();
      expect(await tenantA).toBe('A');
    });

    it('gives a unit of work repositories that serve only its own tenant', async () => {
      await expect(persistence.unitOfWork.run(ctx, async (tx) => {
        await tx.members.insert(ctx, seedMembers[0]);
        await tx.members.list(tenantB);
      })).rejects.toThrow();
      expect(await repos.members.count(ctx)).toBe(0);
      expect(await repos.members.count(tenantB)).toBe(0);
    });
  });
}
