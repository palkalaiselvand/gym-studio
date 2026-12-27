// Network (#75): roaming rules between a tenant's locations, members' home locations, the usage ledger and its
// statement, and opt-in agreements between two studios on the platform, with the visit checked at the desk.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { decide, freeLeft, memberRefFor, statementOf } from '../../src/application/network.js';
import { DuplicateKeyError, unitOfWork, type Repositories } from '../../src/application/persistence.js';
import { saveStudio } from '../../src/application/studio.js';
import { systemContext, type TenantContext } from '../../src/application/tenancy.js';
import { hashPassword } from '../../src/auth.js';
import type { NetworkAgreement, NetworkVisitView, RoamingRule, RoamingTerms, StudioDetails } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { activeMember, createStaff, enrollmentBody, setPlan, signInAdmin, type EnrolledMember } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { tenantRecord } from '../helpers/tenants.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const seedStudio = JSON.parse(fs.readFileSync(path.resolve(HERE, '../../../database/seeds/demo/studio.json'), 'utf-8')) as StudioDetails;
const TENANT_B = '00000000-0000-4000-8000-0000000000b7';
const TENANT_C = '00000000-0000-4000-8000-0000000000c7';
const B = '/api/public/t/net-b';
const NORTH = 'LOC-NORTH';
const OPEN: RoamingTerms = { monthlyFreeVisits: null, overQuotaFeeCents: null, tiers: [] };

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: ApiClient;
let owner: ApiClient;
let mainId: string;
let tenantB: TenantContext;
let bAdmin: ApiClient;

async function signInAt(prefix: string, email: string, password: string): Promise<ApiClient> {
  const client = new ApiClient(server.baseUrl);
  const response = await client.post(`${prefix}/auth/login`, { email, password });
  expect(response.status, response.text).toBe(200);
  return client;
}

/** A new tenant with a studio, an admin, and the GROWTH plan. */
async function addTenant(id: string, slug: string, name: string): Promise<{ ctx: TenantContext; admin: ApiClient }> {
  await repos.tenants.insert(tenantRecord(id, slug, { name, planCode: 'GROWTH' }));
  const ctx = systemContext('test', id);
  await unitOfWork().run(ctx, (tx) => saveStudio(ctx, { ...seedStudio, name }, tx));
  const email = `owner@${slug}.test`;
  await repos.users.insert(ctx, {
    id: `USR-${slug}`, email, passwordHash: await hashPassword('network-owner-password-1'), role: 'admin', memberId: null, studioId: 'apex-main',
    createdAt: new Date().toISOString(), active: true
  });
  return { ctx, admin: await signInAt(`/api/public/t/${slug}`, email, 'network-owner-password-1') };
}

/** An active member of tenant B, signed in there. */
async function bMember(overrides: Record<string, unknown> = {}): Promise<EnrolledMember> {
  const client = new ApiClient(server.baseUrl);
  const body = enrollmentBody(overrides);
  const enrolled = await client.post(`${B}/enrollments`, body);
  expect(enrolled.status, enrolled.text).toBe(201);
  const memberId = enrolled.body.data.memberId as string;
  expect((await bAdmin.post(`/api/members/${memberId}/activate`, { offlinePaymentConfirmed: true })).status).toBe(200);
  return { client, memberId, email: body.email as string } as EnrolledMember;
}

/** The member accepts the waiver of each partner studio, as they do in their app before a first visit. */
async function acceptWaivers(member: EnrolledMember, home: TenantContext): Promise<void> {
  const { name } = (await repos.members.findById(home, member.memberId))!;
  for (const place of (await member.client.get('/api/network/me')).body.data.places.filter((one: { kind: string }) => one.kind === 'partner')) {
    const { version } = (await member.client.get(`/api/network/partners/${place.id}/waiver`)).body.data;
    const accepted = await member.client.post(`/api/network/partners/${place.id}/waiver`, { signerName: name, version });
    expect(accepted.status, accepted.text).toBe(200);
  }
}

const passOf = async (member: EnrolledMember): Promise<string> => (await member.client.get('/api/access/pass')).body.data.token;
const verify = async (desk: ApiClient, member: EnrolledMember, locationId?: string) =>
  desk.post('/api/access/verify', { token: await passOf(member), ...(locationId && { locationId }) });
const rule = (overrides: Partial<RoamingRule> = {}) => ({ fromLocationId: mainId, toLocationId: NORTH, ...OPEN, ...overrides });
const thisMonth = (): string => new Date().toISOString().slice(0, 7);

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  await setPlan(server, { planCode: 'GROWTH', maxSeats: 100, maxActiveMembers: 1000 });
  ({ client: staff } = await createStaff(server, admin));
  ({ client: owner } = await createStaff(server, admin, 'franchise-owner'));
  const main = (await repos.locations.list(server.ctx))[0];
  mainId = main.id;
  await repos.locations.insert(server.ctx, { ...main, id: NORTH, name: 'North', createdAt: '2999-01-01T00:00:00.000Z' });
  ({ ctx: tenantB, admin: bAdmin } = await addTenant(TENANT_B, 'net-b', 'Studio B'));
});

afterEach(() => {
  vi.restoreAllMocks();
  silenceConsole();
});

describe('the rules', () => {
  it('give free visits, then charge or refuse, and keep tiers out', () => {
    expect(decide(OPEN, 'Basic', 50)).toEqual({ allowed: true, feeCents: 0, freeVisitsLeft: null });
    const terms: RoamingTerms = { monthlyFreeVisits: 2, overQuotaFeeCents: 1000, tiers: ['Gold', 'VIP'] };
    expect(decide(terms, 'Basic', 0)).toEqual({ allowed: false, reason: 'tier' });
    expect(decide(terms, 'Gold', 0)).toEqual({ allowed: true, feeCents: 0, freeVisitsLeft: 1 });
    expect(decide(terms, 'Gold', 2)).toEqual({ allowed: true, feeCents: 1000, freeVisitsLeft: 0 });
    expect(decide({ ...terms, overQuotaFeeCents: null }, 'Gold', 2)).toEqual({ allowed: false, reason: 'quota' });
    expect(freeLeft(terms, 5)).toBe(0);
    expect(freeLeft(terms, 1)).toBe(1);
    expect(freeLeft(OPEN, 1)).toBeNull();
    expect(memberRefFor('pair', 'MEM-1')).toMatch(/^NET-[0-9A-F]{12}$/);
    expect(memberRefFor('pair', 'MEM-1')).toBe(memberRefFor('pair', 'MEM-1'));
    expect(memberRefFor('other', 'MEM-1')).not.toBe(memberRefFor('pair', 'MEM-1'));
  });

  it('sum a month into a statement, the busiest line first', () => {
    const visit = (overrides: Partial<NetworkVisitView>): NetworkVisitView => ({
      id: String(Math.random()), kind: 'location', memberId: 'M', memberRef: null, homeLocationId: 'A', visitedLocationId: 'B', agreementId: null,
      partnerName: null, feeCents: 0, month: '2026-12', at: '', memberName: 'M', homeLocationName: 'Main', visitedLocationName: 'North', ...overrides
    });
    expect(statementOf([
      visit({ feeCents: 500 }), visit({}), visit({ kind: 'partner-in', partnerName: 'Studio B', homeLocationName: null }),
      visit({ kind: 'partner-out', partnerName: 'Studio B', visitedLocationName: null }), visit({ homeLocationName: null, visitedLocationName: null })
    ])).toEqual([
      { from: 'Main', to: 'North', visits: 2, feeCents: 500 },
      { from: 'A removed location', to: 'A removed location', visits: 1, feeCents: 0 },
      { from: 'Main', to: 'Studio B', visits: 1, feeCents: 0 },
      { from: 'Studio B', to: 'North', visits: 1, feeCents: 0 }
    ]);
  });
});

describe('roaming within a studio', () => {
  it('lets members visit another location freely without a rule, records the visit, and does nothing at home', async () => {
    const member = await activeMember(server, admin);
    const atHome = await verify(staff, member);
    expect(atHome.status, atHome.text).toBe(200);
    expect(atHome.body.data).toEqual({ accessGranted: true, memberId: member.memberId, memberName: expect.any(String), locationId: mainId });
    const away = await verify(staff, member, NORTH);
    expect(away.body.data).toMatchObject({ locationId: NORTH, roaming: { from: expect.any(String), feeCents: 0, freeVisitsLeft: null } });
    const visits = (await repos.networkVisits.list(server.ctx)).filter((visit) => visit.memberId === member.memberId);
    expect(visits).toEqual([expect.objectContaining({ kind: 'location', homeLocationId: mainId, visitedLocationId: NORTH, month: thisMonth() })]);
    expect((await verify(staff, member, 'LOC-NOWHERE')).body.error).toBe('Choose one of the studio\'s locations');
    expect((await member.client.get('/api/network/me')).body.data.places).toEqual([
      { id: NORTH, name: 'North', kind: 'location', allowed: true, freeVisitsLeft: null, overQuotaFeeCents: null }
    ]);
  });

  it('keeps to a rule\'s free visits, fee, and tiers, and ignores a paused rule', async () => {
    const created = await admin.post('/api/network/rules', rule({ monthlyFreeVisits: 1, overQuotaFeeCents: 1500 }));
    expect(created.status, created.text).toBe(201);
    const member = await activeMember(server, admin);
    expect((await verify(staff, member, NORTH)).body.data.roaming).toEqual({ from: expect.any(String), feeCents: 0, freeVisitsLeft: 0 });
    expect((await verify(staff, member, NORTH)).body.data.roaming).toEqual({ from: expect.any(String), feeCents: 1500, freeVisitsLeft: 0 });
    expect((await member.client.get('/api/network/me')).body.data.places).toEqual([
      { id: NORTH, name: 'North', kind: 'location', allowed: true, freeVisitsLeft: 0, overQuotaFeeCents: 1500 }
    ]);

    const id = created.body.data.id;
    await admin.put(`/api/network/rules/${id}`, { ...rule({ monthlyFreeVisits: 1 }), overQuotaFeeCents: null });
    const refused = await verify(staff, member, NORTH);
    expect([refused.status, refused.body.error]).toEqual([403, 'They have used this month\'s 1 free visits to North']);
    // The refused pass was not used, so it still works at home.
    const token = await passOf(member);
    expect((await staff.post('/api/access/verify', { token, locationId: NORTH })).status).toBe(403);
    expect((await staff.post('/api/access/verify', { token })).status).toBe(200);

    await admin.put(`/api/network/rules/${id}`, { ...rule({ tiers: ['VIP'] }) });
    expect((await verify(staff, member, NORTH)).body.error).toBe('Their plan does not include visits to North');
    expect((await member.client.get('/api/network/me')).body.data.places[0]).toMatchObject({ allowed: false, freeVisitsLeft: null });
    const paused = await admin.put(`/api/network/rules/${id}`, { ...rule({ tiers: ['VIP'] }), active: false });
    expect(paused.body.data).toMatchObject({ active: false, fromLocationId: mainId, toLocationId: NORTH });
    expect((await verify(staff, member, NORTH)).status).toBe(200);
    expect((await admin.put(`/api/network/rules/${id}`, rule())).body.data.active).toBe(false);
    await admin.put(`/api/network/rules/${id}`, { ...rule(), active: true });
  });

  it('are kept by admins on a plan with roaming, between two of the studio\'s locations', async () => {
    expect((await staff.post('/api/network/rules', rule({ toLocationId: mainId, fromLocationId: NORTH }))).status).toBe(403);
    expect((await admin.post('/api/network/rules', { ...OPEN })).body.error).toBe('Choose the members\' home location and the location they visit');
    expect((await admin.post('/api/network/rules', rule({ toLocationId: mainId }))).body.error).toBe('Choose two different locations');
    expect((await admin.post('/api/network/rules', rule({ toLocationId: 'LOC-NOWHERE' }))).body.error).toBe('Choose one of the studio\'s locations');
    expect((await admin.post('/api/network/rules', rule())).body.error).toBe('There is already a rule for those two locations. Edit it instead');
    expect((await admin.post('/api/network/rules', rule({ fromLocationId: NORTH, toLocationId: mainId, monthlyFreeVisits: -1 }))).body.error)
      .toBe('Enter from 0 to 100 free visits a month, or none for no limit');
    expect((await admin.post('/api/network/rules', rule({ fromLocationId: NORTH, toLocationId: mainId, tiers: ['Gold', 'Basic', 'Gold'] as never }))).body.data.tiers)
      .toEqual(['Basic', 'Gold']);
    expect((await admin.put('/api/network/rules/RMR-NOWHERE', rule())).status).toBe(404);
    const rules = (await owner.get('/api/network/rules')).body.data as RoamingRule[];
    expect(rules).toHaveLength(2);

    await setPlan(server, { planCode: 'STARTER', maxSeats: 100, maxActiveMembers: 1000, maxLocations: 5 });
    try {
      expect((await admin.put(`/api/network/rules/${rules[0].id}`, rule())).status).toBe(403);
    } finally {
      await setPlan(server, { planCode: 'GROWTH', maxSeats: 100, maxActiveMembers: 1000 });
    }
  });

  it('follow the member\'s home location, which staff set', async () => {
    const member = await activeMember(server, admin);
    expect((await staff.put(`/api/network/members/${member.memberId}/home`, { locationId: NORTH })).body.data.homeLocationId).toBe(NORTH);
    const mine = (await member.client.get('/api/network/me')).body.data;
    expect(mine).toMatchObject({ homeLocationId: NORTH, homeLocationName: 'North' });
    expect(mine.places.map((place: { id: string }) => place.id)).toEqual([mainId]);
    expect((await verify(staff, member, NORTH)).body.data.roaming).toBeUndefined();
    expect((await verify(staff, member)).body.data.roaming).toBeDefined();
    expect((await staff.put('/api/network/members/MEM-NOWHERE/home', { locationId: NORTH })).status).toBe(404);
    expect((await staff.put(`/api/network/members/${member.memberId}/home`, { locationId: 'LOC-NOWHERE' })).status).toBe(400);
    expect((await owner.put(`/api/network/members/${member.memberId}/home`, { locationId: NORTH })).status).toBe(403);
    // A home that no longer exists counts as the main location.
    const stored = (await repos.members.findById(server.ctx, member.memberId))!;
    await repos.members.save(server.ctx, { ...stored, homeLocationId: 'LOC-GONE' });
    expect((await member.client.get('/api/network/me')).body.data.homeLocationId).toBe(mainId);
    expect((await staff.get('/api/network/me')).status).toBe(403);
  });
});

describe('the usage ledger', () => {
  it('shows a month\'s visits with names and its statement, to the locations an account works at', async () => {
    const member = await activeMember(server, admin);
    await verify(staff, member, NORTH);
    const ledger = (await owner.get('/api/network/visits')).body.data;
    expect(ledger.month).toBe(thisMonth());
    expect(ledger.visits[0]).toMatchObject({ memberId: member.memberId, homeLocationName: expect.any(String), visitedLocationName: 'North' });
    expect(ledger.statement[0]).toMatchObject({ to: 'North', visits: expect.any(Number) });
    expect((await owner.get('/api/network/visits?month=1999-01')).body.data).toEqual({ month: '1999-01', visits: [], statement: [] });
    expect((await owner.get('/api/network/visits?month=1999-13')).body.error).toBe('Choose a month');
    expect((await member.client.get('/api/network/visits')).status).toBe(403);

    // A visit whose member has gone shows without a name.
    await repos.networkVisits.insert(server.ctx, { ...ledger.visits[0], id: 'NVS-ORPHAN', memberId: 'MEM-GONE', memberName: undefined, homeLocationName: undefined, visitedLocationName: undefined } as never);
    expect((await owner.get('/api/network/visits')).body.data.visits.find((visit: NetworkVisitView) => visit.id === 'NVS-ORPHAN').memberName).toBeNull();
    await repos.networkVisits.delete(server.ctx, 'NVS-ORPHAN');

    const { id: staffId, client: northStaff } = await createStaff(server, admin);
    await admin.patch(`/api/auth/users/${staffId}`, { locationIds: [mainId] });
    const scoped = (await northStaff.get('/api/network/visits')).body.data.visits as NetworkVisitView[];
    expect(scoped.every((visit) => visit.homeLocationId === mainId || visit.visitedLocationId === mainId)).toBe(true);
    await admin.patch(`/api/auth/users/${staffId}`, { locationIds: [NORTH] });
    expect((await northStaff.get('/api/network/rules')).body.data.length).toBeGreaterThan(0);
  });

  it('loses a member\'s visits when the member is deleted', async () => {
    const member = await activeMember(server, admin);
    await verify(staff, member, NORTH);
    expect((await admin.delete(`/api/members/${member.memberId}`)).status).toBe(200);
    expect((await repos.networkVisits.list(server.ctx)).filter((visit) => visit.memberId === member.memberId)).toEqual([]);
  });
});

describe('agreements between studios', () => {
  async function propose(terms: RoamingTerms = OPEN): Promise<NetworkAgreement> {
    const response = await admin.post('/api/network/agreements', { partnerSlug: 'NET-B', terms });
    expect(response.status, response.text).toBe(201);
    return response.body.data;
  }
  const bCopy = async (): Promise<NetworkAgreement> => ((await bAdmin.get('/api/network/agreements')).body.data as NetworkAgreement[])[0];
  const end = async (client: ApiClient, id: string) => expect((await client.post(`/api/network/agreements/${id}/end`)).status).toBe(200);

  it('are proposed by one studio and accepted by the other, each setting what it gives the other\'s members', async () => {
    const ours = await propose({ monthlyFreeVisits: 4, overQuotaFeeCents: null, tiers: [] });
    expect(ours).toMatchObject({ status: 'awaiting-partner', partnerTenantId: TENANT_B, partnerName: 'Studio B', partnerTerms: null });
    const theirs = await bCopy();
    expect(theirs).toMatchObject({ status: 'awaiting-us', pairId: ours.pairId, partnerName: 'Default studio', ourTerms: null, partnerTerms: ours.ourTerms });
    expect((await admin.post(`/api/network/agreements/${ours.id}/accept`, { terms: OPEN })).body.error).toBe('The agreement with Studio B is not waiting for you');
    expect((await bAdmin.put(`/api/network/agreements/${theirs.id}/terms`, { terms: OPEN })).body.error).toBe('Accept the agreement to set your terms');

    const accepted = await bAdmin.post(`/api/network/agreements/${theirs.id}/accept`, { terms: { monthlyFreeVisits: 2, overQuotaFeeCents: null, tiers: [] } });
    expect(accepted.body.data).toMatchObject({ status: 'active', ourTerms: { monthlyFreeVisits: 2 } });
    expect((await owner.get('/api/network/agreements')).body.data[0]).toMatchObject({ status: 'active', partnerTerms: { monthlyFreeVisits: 2 } });
    expect((await admin.put(`/api/network/agreements/${ours.id}/terms`, { terms: { ...OPEN, tiers: ['Nope'] } })).status).toBe(400);
    const changed = await admin.put(`/api/network/agreements/${ours.id}/terms`, { terms: { ...OPEN, tiers: ['Gold'] } });
    expect(changed.body.data.ourTerms.tiers).toEqual(['Gold']);
    expect((await bCopy()).partnerTerms!.tiers).toEqual(['Gold']);

    expect((await admin.post('/api/network/agreements', { partnerSlug: 'net-b', terms: OPEN })).body.error).toBe('You already have an agreement with Studio B');
    await end(bAdmin, theirs.id);
    expect((await admin.get('/api/network/agreements')).body.data[0].status).toBe('ended');
    expect((await bAdmin.post(`/api/network/agreements/${theirs.id}/end`)).status).toBe(404);
    expect((await admin.put(`/api/network/agreements/${ours.id}/terms`, { terms: OPEN })).status).toBe(404);
  });

  it('refuse an unknown, inactive, or own studio, need the plan feature, and are kept by admins', async () => {
    expect((await admin.post('/api/network/agreements', { partnerSlug: 'nowhere', terms: OPEN })).body.error).toBe('No studio on the platform has that address');
    await repos.tenants.insert(tenantRecord(TENANT_C, 'net-c', { name: 'Studio C', status: 'suspended' }));
    expect((await admin.post('/api/network/agreements', { partnerSlug: 'net-c', terms: OPEN })).status).toBe(404);
    expect((await admin.post('/api/network/agreements', { partnerSlug: 'studio', terms: OPEN })).body.error).toBe('Choose another studio than your own');
    expect((await staff.post('/api/network/agreements', { partnerSlug: 'net-b', terms: OPEN })).status).toBe(403);
    expect((await admin.post('/api/network/agreements', { partnerSlug: '', terms: OPEN })).body.error).toBe('Enter the other studio\'s web address name');
    await setPlan(server, { planCode: 'GROWTH', slug: 'net-b' });
    await setPlan(server, { planCode: 'STARTER', slug: 'net-b' });
    const ours = await propose();
    const theirs = await bCopy();
    try {
      expect((await bAdmin.post(`/api/network/agreements/${theirs.id}/accept`, { terms: OPEN })).status).toBe(403);
    } finally {
      await setPlan(server, { planCode: 'GROWTH', slug: 'net-b' });
    }
    // Declining is ending.
    await end(bAdmin, theirs.id);
    expect((await admin.post(`/api/network/agreements/${ours.id}/accept`, { terms: OPEN })).body.error).toBe('That agreement was not found');
    expect((await admin.get('/api/network/agreements')).body.data.find((one: NetworkAgreement) => one.id === ours.id).status).toBe('ended');
  });

  it('keeps neither copy when the partner already has an open one, and ends this copy when the partner\'s is gone', async () => {
    await repos.networkAgreements.insert(tenantB, {
      id: 'AGR-STRAY', pairId: 'PAIR-STRAY', partnerTenantId: server.ctx.tenantId, partnerName: 'Default studio', status: 'active', ourTerms: OPEN,
      partnerTerms: OPEN, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z'
    });
    const refused = await admin.post('/api/network/agreements', { partnerSlug: 'net-b', terms: OPEN });
    expect([refused.status, refused.body.error]).toEqual([409, 'That studio already has an agreement with yours']);
    expect((await repos.networkAgreements.list(server.ctx)).filter((one) => one.status !== 'ended')).toEqual([]);
    await repos.networkAgreements.delete(tenantB, 'AGR-STRAY');

    const ours = await propose();
    await repos.networkAgreements.deleteAll(tenantB);
    expect((await admin.put(`/api/network/agreements/${ours.id}/terms`, { terms: OPEN })).status).toBe(409);
    const again = await propose();
    await repos.networkAgreements.deleteAll(tenantB);
    expect((await admin.post(`/api/network/agreements/${again.id}/end`)).body.data.status).toBe('ended');
  });
});

describe('a partner studio\'s member at the desk', () => {
  let agreement: NetworkAgreement;
  let bStaff: ApiClient;

  async function activeAgreement(ourTerms: RoamingTerms, theirTerms: RoamingTerms = OPEN): Promise<void> {
    for (const one of (await admin.get('/api/network/agreements')).body.data as NetworkAgreement[]) {
      if (one.status !== 'ended') await admin.post(`/api/network/agreements/${one.id}/end`);
    }
    const proposed = await admin.post('/api/network/agreements', { partnerSlug: 'net-b', terms: ourTerms });
    expect(proposed.status, proposed.text).toBe(201);
    const theirs = ((await bAdmin.get('/api/network/agreements')).body.data as NetworkAgreement[]).find((one) => one.pairId === proposed.body.data.pairId)!;
    expect((await bAdmin.post(`/api/network/agreements/${theirs.id}/accept`, { terms: theirTerms })).status).toBe(200);
    agreement = (await repos.networkAgreements.findById(server.ctx, proposed.body.data.id))!;
  }

  beforeAll(async () => {
    const email = 'desk@net-b.test';
    expect((await bAdmin.post('/api/auth/users', { email, password: 'network-desk-password-1', role: 'staff' })).status).toBe(201);
    bStaff = await signInAt(B, email, 'network-desk-password-1');
  });

  it('is let in under the agreement, known only by a reference, and the visit is in both ledgers', async () => {
    await activeAgreement({ monthlyFreeVisits: 1, overQuotaFeeCents: 800, tiers: [] });
    const visitor = await bMember();
    await acceptWaivers(visitor, tenantB);
    const granted = await verify(staff, visitor);
    expect(granted.status, granted.text).toBe(200);
    const memberRef = memberRefFor(agreement.pairId, visitor.memberId);
    expect(granted.body.data).toEqual({
      accessGranted: true, memberId: memberRef, memberName: 'Member of Studio B', locationId: mainId, roaming: { from: 'Studio B', feeCents: 0, freeVisitsLeft: 0 }
    });
    expect((await verify(staff, visitor, NORTH)).body.data.roaming).toEqual({ from: 'Studio B', feeCents: 800, freeVisitsLeft: 0 });

    const here = (await repos.networkVisits.list(server.ctx)).filter((visit) => visit.memberRef === memberRef);
    expect(here.map((visit) => [visit.kind, visit.memberId, visit.visitedLocationId])).toEqual([['partner-in', null, mainId], ['partner-in', null, NORTH]]);
    const there = (await repos.networkVisits.list(tenantB)).filter((visit) => visit.memberId === visitor.memberId);
    expect(there.map((visit) => [visit.kind, visit.partnerName, visit.memberRef])).toEqual([['partner-out', 'Default studio', memberRef], ['partner-out', 'Default studio', memberRef]]);
    // B's member sees the visits left at the partner; B's ledger names its own member.
    const places = (await visitor.client.get('/api/network/me')).body.data.places;
    expect(places).toEqual([{ id: there[0].agreementId, name: 'Default studio', kind: 'partner', allowed: true, freeVisitsLeft: 0, overQuotaFeeCents: 800, waiverAccepted: true }]);
    const ledger = (await bAdmin.get('/api/network/visits')).body.data;
    expect(ledger.statement).toEqual([{ from: expect.any(String), to: 'Default studio', visits: 2, feeCents: 800 }]);
    expect((await admin.get('/api/network/visits')).body.data.visits.find((visit: NetworkVisitView) => visit.memberRef === memberRef))
      .toMatchObject({ memberName: null, partnerName: 'Studio B' });
    // The agreement works both ways, under B's terms for A's members.
    const own = await activeMember(server, admin);
    await acceptWaivers(own, server.ctx);
    expect((await bStaff.post('/api/access/verify', { token: await passOf(own) })).body.data).toMatchObject({ memberName: 'Member of Default studio' });
  });

  it('waits for the partner\'s waiver before a first visit, and the visit earns points at home', async () => {
    await activeAgreement(OPEN);
    const visitor = await bMember();
    const token = await passOf(visitor);
    const first = await staff.post('/api/access/verify', { token });
    expect([first.status, first.body.error]).toEqual([403, 'First visit: ask them to accept Default studio\'s waiver under Network in their app, then show a new pass']);
    const [place] = (await visitor.client.get('/api/network/me')).body.data.places;
    expect(place).toMatchObject({ kind: 'partner', waiverAccepted: false });

    const shown = await visitor.client.get(`/api/network/partners/${place.id}/waiver`);
    expect(shown.status, shown.text).toBe(200);
    expect(shown.body.data).toEqual({ partnerName: 'Default studio', version: expect.any(String), text: expect.any(String), acceptedAt: null });
    const { version } = shown.body.data;
    const { name } = (await repos.members.findById(tenantB, visitor.memberId))!;
    const wrongName = await visitor.client.post(`/api/network/partners/${place.id}/waiver`, { signerName: 'Somebody Else', version });
    expect([wrongName.status, wrongName.body.error]).toEqual([400, `Type your full name as it is on your membership: ${name}`]);
    const stale = await visitor.client.post(`/api/network/partners/${place.id}/waiver`, { signerName: name, version: 'studio-v0' });
    expect([stale.status, stale.body.error]).toEqual([409, 'The waiver has changed since you opened it. Read it again, then accept it.']);
    expect((await visitor.client.post(`/api/network/partners/${place.id}/waiver`, { signerName: '', version })).status).toBe(400);
    const accepted = await visitor.client.post(`/api/network/partners/${place.id}/waiver`, { signerName: name.toUpperCase(), version });
    expect(accepted.body.data.acceptedAt).toEqual(expect.any(String));
    expect((await visitor.client.post(`/api/network/partners/${place.id}/waiver`, { signerName: name, version })).body.data.acceptedAt).toBe(accepted.body.data.acceptedAt);
    const memberRef = memberRefFor(agreement.pairId, visitor.memberId);
    expect((await repos.partnerWaivers.list(server.ctx)).filter((one) => one.memberRef === memberRef))
      .toEqual([{ id: expect.any(String), agreementId: agreement.id, memberRef, signerName: name.toUpperCase(), waiverVersion: version, signedAt: accepted.body.data.acceptedAt }]);
    expect((await visitor.client.get('/api/network/me')).body.data.places[0].waiverAccepted).toBe(true);

    expect((await verify(staff, visitor)).status).toBe(200);
    expect((await repos.loyaltyEntries.listForMember(tenantB, visitor.memberId)).filter((entry) => entry.activity === 'check-in').map((entry) => entry.note))
      .toEqual(['Visit to Default studio']);
  });

  it('shows a partner\'s waiver only for the member\'s own studio\'s agreements, and reports what fails', async () => {
    await activeAgreement(OPEN);
    const visitor = await bMember();
    const missing = await visitor.client.get('/api/network/partners/AGR-NONE/waiver');
    expect([missing.status, missing.body.error]).toEqual([404, 'That partner studio was not found']);
    expect((await visitor.client.get(`/api/network/partners/${agreement.id}/waiver`)).status).toBe(404);
    expect((await bAdmin.get('/api/network/partners/AGR-NONE/waiver')).status).toBe(403);

    const [place] = (await visitor.client.get('/api/network/me')).body.data.places;
    const { version } = (await visitor.client.get(`/api/network/partners/${place.id}/waiver`)).body.data;
    const { name } = (await repos.members.findById(tenantB, visitor.memberId))!;
    failWhen(repos.partnerWaivers, 'insert', () => true, new DuplicateKeyError('accepted twice'));
    expect((await visitor.client.post(`/api/network/partners/${place.id}/waiver`, { signerName: name, version })).status).toBe(200);
    vi.restoreAllMocks();
    silenceConsole();
    failWhen(repos.partnerWaivers, 'insert');
    expect((await visitor.client.post(`/api/network/partners/${place.id}/waiver`, { signerName: name, version })).status).toBe(500);

    // An agreement the partner no longer holds shows no waiver state.
    const theirs = (await repos.networkAgreements.list(server.ctx)).find((one) => one.pairId === agreement.pairId)!;
    await repos.networkAgreements.delete(server.ctx, theirs.id);
    expect((await visitor.client.get('/api/network/me')).body.data.places[0].waiverAccepted).toBe(false);
    await repos.networkAgreements.insert(server.ctx, theirs);
  });

  it('is refused past the agreement\'s visits or outside its tiers, and the pass stays unused', async () => {
    await activeAgreement({ monthlyFreeVisits: 1, overQuotaFeeCents: null, tiers: [] });
    const visitor = await bMember();
    await acceptWaivers(visitor, tenantB);
    expect((await verify(staff, visitor)).status).toBe(200);
    const token = await passOf(visitor);
    const refused = await staff.post('/api/access/verify', { token });
    expect([refused.status, refused.body.error]).toEqual([403, `They have used this month's 1 free visits to ${(await repos.locations.list(server.ctx))[0].name}`]);
    expect((await bStaff.post('/api/access/verify', { token })).status).toBe(200);
    await activeAgreement({ ...OPEN, tiers: ['VIP'] });
    expect((await verify(staff, visitor)).body.error).toMatch(/^Their plan does not include visits to /);
  });

  it('is refused as an invalid pass without an agreement both studios hold, or with a member who may not enter', async () => {
    await activeAgreement(OPEN);
    const visitor = await bMember();
    await acceptWaivers(visitor, tenantB);
    const theirs = (await repos.networkAgreements.list(tenantB)).find((one) => one.pairId === agreement.pairId)!;
    await repos.networkAgreements.save(tenantB, { ...theirs, status: 'ended' });
    expect((await verify(staff, visitor)).body.error).toBe('Access pass is invalid');
    await repos.networkAgreements.save(tenantB, theirs);
    expect((await verify(staff, visitor)).status).toBe(200);

    // Without the partner's key, its passes cannot be checked.
    const token = await passOf(visitor);
    const keyOf = repos.settings.getAccessPassKey.bind(repos.settings);
    vi.spyOn(repos.settings, 'getAccessPassKey').mockImplementation(async (ctx) => (ctx.tenantId === TENANT_B ? null : keyOf(ctx)));
    expect((await staff.post('/api/access/verify', { token })).body.error).toBe('Access pass is invalid');
    vi.restoreAllMocks();

    const stored = (await repos.members.findById(tenantB, visitor.memberId))!;
    const pass = await passOf(visitor);
    await repos.members.save(tenantB, { ...stored, membership: { ...stored.membership, status: 'suspended' } });
    expect((await staff.post('/api/access/verify', { token: pass })).body.error).toBe('Membership is inactive or unpaid');

    await admin.post(`/api/network/agreements/${agreement.id}/end`);
    expect((await visitor.client.get('/api/network/me')).body.data.places).toEqual([]);
    const other = await bMember();
    expect((await verify(staff, other)).body.error).toBe('Access pass is invalid');
  });
});
