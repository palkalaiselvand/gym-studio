// Facility depth (#73): staff add and edit assets, keep preventive maintenance schedules with checklists, see when
// tickets pass their response time, and log cleaning rounds.
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays, areaStatus, byUrgency, COMPLETIONS_KEPT, dayOf, ticketView } from '../../src/application/facility.js';
import type { Repositories } from '../../src/application/persistence.js';
import type { FacilityAsset, MaintenanceTicket } from '../../src/types.js';
import type { ApiClient } from '../helpers/client.js';
import { createStaff, setPlan, signInAdmin } from '../helpers/fixtures.js';
import { startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let staff: ApiClient;
let owner: ApiClient;
let mainId: string;
const SECOND = 'LOC-FACILITY-SECOND';
let tagCount = 0;

const assetBody = (overrides: object = {}) => ({
  tagCode: `TST-${(tagCount += 1)}-${Math.random().toString(36).slice(2, 6)}`, category: 'Cardio', make: 'Woodway', model: 'Curve',
  serialNumber: 'SN-1', commissionDate: '2024-01-01', warrantyExpiration: '2030-01-01', locationZone: 'Cardio deck', locationFloor: '1',
  hasIoT: true, ...overrides
});
const scheduleBody = (assetId: string, overrides: object = {}) => ({
  assetId, title: 'Belt check', intervalDays: 30, checklist: ['Check the belt', 'Lubricate the deck'], nextDueOn: '2099-01-01', ...overrides
});

async function newAsset(overrides: object = {}): Promise<FacilityAsset> {
  const response = await staff.post('/api/facility/assets', assetBody(overrides));
  expect(response.status, response.text).toBe(201);
  return response.body.data;
}

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  await setPlan(server, { maxSeats: 100 });
  ({ client: staff } = await createStaff(server, admin));
  ({ client: owner } = await createStaff(server, admin, 'franchise-owner'));
  const [main] = await repos.locations.list(server.ctx);
  mainId = main.id;
  await repos.locations.insert(server.ctx, { ...main, id: SECOND, name: 'Second', createdAt: '2999-01-01T00:00:00.000Z' });
});

describe('assets', () => {
  it('are added at the main location unless another is named, and start operational', async () => {
    const asset = await newAsset({ status: 'Decommissioned' });
    expect(asset).toMatchObject({ locationId: mainId, status: 'Operational', totalRunHours: 0, hasIoT: true });
    expect((await newAsset({ locationId: SECOND })).locationId).toBe(SECOND);
    const listed = (await owner.get('/api/facility/assets')).body.data;
    expect(listed.map((one: FacilityAsset) => one.id)).toContain(asset.id);
    const order = (left: FacilityAsset, right: FacilityAsset) => left.locationZone.localeCompare(right.locationZone) || left.tagCode.localeCompare(right.tagCode);
    expect(listed).toEqual([...listed].sort(order));
  });

  it('keep their tags unique, and only admins and staff change them', async () => {
    const asset = await newAsset();
    const taken = await staff.post('/api/facility/assets', assetBody({ tagCode: asset.tagCode }));
    expect([taken.status, taken.body.error]).toEqual([409, 'Another asset has that tag']);
    const other = await newAsset();
    expect((await staff.put(`/api/facility/assets/${other.id}`, assetBody({ tagCode: asset.tagCode }))).status).toBe(409);
    expect((await owner.post('/api/facility/assets', assetBody())).status).toBe(403);
    expect((await staff.put('/api/facility/assets/AST-NOWHERE', assetBody())).status).toBe(404);
    const invalid = await staff.post('/api/facility/assets', assetBody({ category: 'Rocket' }));
    expect([invalid.status, invalid.body.error]).toEqual([400, 'Choose an asset category']);
  });

  it('take their schedules along when they move, and pause them when decommissioned', async () => {
    const asset = await newAsset();
    const schedule = (await staff.post('/api/facility/schedules', scheduleBody(asset.id))).body.data;
    const other = (await staff.post('/api/facility/schedules', scheduleBody((await newAsset()).id))).body.data;

    const moved = await staff.put(`/api/facility/assets/${asset.id}`, assetBody({ tagCode: asset.tagCode, make: 'Rebuilt', locationId: SECOND }));
    expect(moved.status, moved.text).toBe(200);
    expect(moved.body.data).toMatchObject({ make: 'Rebuilt', locationId: SECOND, status: 'Operational' });
    expect((await repos.maintenanceSchedules.findById(server.ctx, schedule.id))!.locationId).toBe(SECOND);

    // Without a location the asset stays where it is.
    const kept = await staff.put(`/api/facility/assets/${asset.id}`, assetBody({ tagCode: asset.tagCode, status: 'Decommissioned' }));
    expect(kept.body.data).toMatchObject({ locationId: SECOND, status: 'Decommissioned' });
    expect((await repos.maintenanceSchedules.findById(server.ctx, schedule.id))!.active).toBe(false);
    expect((await repos.maintenanceSchedules.findById(server.ctx, other.id))!.active).toBe(true);
    // A second edit finds nothing to change on the paused schedule.
    expect((await staff.put(`/api/facility/assets/${asset.id}`, assetBody({ tagCode: asset.tagCode, make: 'Again' }))).status).toBe(200);
  });
});

describe('preventive maintenance', () => {
  it('lists schedules active first and soonest first, with each asset\'s tag and whether it is overdue', async () => {
    const asset = await newAsset();
    const late = await staff.post('/api/facility/schedules', scheduleBody(asset.id, { nextDueOn: '2020-01-01', title: 'Late' }));
    expect(late.status, late.text).toBe(201);
    expect(late.body.data).toMatchObject({ assetTag: asset.tagCode, overdue: true, active: true, completions: [], locationId: mainId });
    const paused = (await staff.post('/api/facility/schedules', scheduleBody(asset.id, { nextDueOn: '2000-01-01' }))).body.data;
    await staff.put(`/api/facility/schedules/${paused.id}`, scheduleBody(asset.id, { nextDueOn: '2000-01-01', active: false }));

    const listed = (await owner.get('/api/facility/schedules')).body.data;
    const ids = listed.map((one: { id: string }) => one.id);
    expect(ids.indexOf(late.body.data.id)).toBeLessThan(ids.indexOf(paused.id));
    expect(listed.find((one: { id: string }) => one.id === paused.id).overdue).toBe(false);
    expect((await owner.get('/api/facility/summary')).body.data.overdueMaintenance).toBeGreaterThan(0);
  });

  it('refuses schedules for a missing or decommissioned asset, and moving a schedule to another asset', async () => {
    expect((await staff.post('/api/facility/schedules', scheduleBody('AST-NOWHERE'))).status).toBe(404);
    const asset = await newAsset();
    const schedule = (await staff.post('/api/facility/schedules', scheduleBody(asset.id))).body.data;
    const moved = await staff.put(`/api/facility/schedules/${schedule.id}`, scheduleBody((await newAsset()).id));
    expect([moved.status, moved.body.error]).toEqual([400, 'A schedule stays with its asset. Add a new one for another asset']);
    await staff.put(`/api/facility/assets/${asset.id}`, assetBody({ tagCode: asset.tagCode, status: 'Decommissioned' }));
    expect((await staff.post('/api/facility/schedules', scheduleBody(asset.id))).body.error).toBe('The asset is decommissioned');
    expect((await staff.put(`/api/facility/schedules/${schedule.id}`, scheduleBody(asset.id, { active: true }))).status).toBe(409);
    // A paused schedule of a decommissioned asset can still be edited.
    const edited = await staff.put(`/api/facility/schedules/${schedule.id}`, scheduleBody(asset.id, { title: 'Archived' }));
    expect(edited.body.data).toMatchObject({ title: 'Archived', active: false });
    expect((await staff.put('/api/facility/schedules/PMS-NOWHERE', scheduleBody(asset.id))).status).toBe(404);
    const duplicate = await staff.post('/api/facility/schedules', scheduleBody(asset.id, { checklist: ['Same', 'Same'] }));
    expect(duplicate.body.error).toBe('Enter 1 to 30 checklist steps of up to 200 characters, each once');
  });

  it('records a completed checklist, moves the next date on from today, and marks the asset inspected', async () => {
    const asset = await newAsset();
    const schedule = (await staff.post('/api/facility/schedules', scheduleBody(asset.id, { intervalDays: 14 }))).body.data;
    const partial = await staff.post(`/api/facility/schedules/${schedule.id}/complete`, { checkedItems: ['Check the belt'] });
    expect([partial.status, partial.body.error]).toEqual([400, 'Tick every step of the checklist. Not ticked: Lubricate the deck']);

    const done = await staff.post(`/api/facility/schedules/${schedule.id}/complete`, {
      checkedItems: ['Check the belt', 'Lubricate the deck'], notes: 'All good', photoUrls: ['https://example.test/belt.jpg']
    });
    expect(done.status, done.text).toBe(200);
    const today = dayOf(new Date());
    expect(done.body.data).toMatchObject({ nextDueOn: addDays(today, 14), overdue: false });
    expect(done.body.data.completions[0]).toMatchObject({ completedOn: today, notes: 'All good', photoUrls: ['https://example.test/belt.jpg'] });
    expect((await repos.facilityAssets.findById(server.ctx, asset.id))!.lastInspection).toBeDefined();

    expect((await owner.post(`/api/facility/schedules/${schedule.id}/complete`, { checkedItems: [] })).status).toBe(403);
    expect((await staff.post('/api/facility/schedules/PMS-NOWHERE/complete', { checkedItems: [] })).status).toBe(404);
    await staff.put(`/api/facility/schedules/${schedule.id}`, scheduleBody(asset.id, { intervalDays: 14, active: false }));
    expect((await staff.post(`/api/facility/schedules/${schedule.id}/complete`, { checkedItems: [] })).body.error).toBe('The schedule is paused');
  });

  it('keeps the latest completions only', async () => {
    const asset = await newAsset();
    const schedule = (await staff.post('/api/facility/schedules', scheduleBody(asset.id, { checklist: ['Look'] }))).body.data;
    const stored = (await repos.maintenanceSchedules.findById(server.ctx, schedule.id))!;
    const old = { completedOn: '2020-01-01', at: '2020-01-01T00:00:00.000Z', by: 'x', notes: '', photoUrls: [] };
    await repos.maintenanceSchedules.save(server.ctx, { ...stored, completions: Array.from({ length: COMPLETIONS_KEPT }, () => old) });
    const done = await staff.post(`/api/facility/schedules/${schedule.id}/complete`, { checkedItems: ['Look'] });
    expect(done.body.data.completions).toHaveLength(COMPLETIONS_KEPT);
    expect(done.body.data.completions[0].completedOn).not.toBe('2020-01-01');
  });
});

describe('tickets and response times', () => {
  it('shows when each ticket should be answered by, escalates the late ones, and puts them first', async () => {
    const asset = await newAsset();
    const fresh = await staff.post('/api/facility/tickets', { assetId: asset.id, severity: 'P3', issueType: 'Pad', description: 'Worn' });
    expect(fresh.status, fresh.text).toBe(201);
    expect(fresh.body.data.escalated).toBe(false);
    expect(new Date(fresh.body.data.respondBy).getTime() - new Date(fresh.body.data.createdAt).getTime()).toBe(7 * 24 * 3_600_000);

    const late = (await staff.post('/api/facility/tickets', { assetId: asset.id, severity: 'P2', issueType: 'Motor', description: 'Dead' })).body.data;
    await repos.maintenanceTickets.update(server.ctx, late.id, { createdAt: '2020-01-01T00:00:00.000Z' });
    const tickets = (await owner.get('/api/facility/tickets')).body.data;
    expect(tickets[0]).toMatchObject({ escalated: true });
    expect(tickets.find((ticket: { id: string }) => ticket.id === late.id).escalated).toBe(true);
    const summary = (await owner.get('/api/facility/summary')).body.data;
    expect(summary.escalatedTickets).toBeGreaterThan(0);
    expect(summary.nextEscalation.escalated).toBe(true);

    const closed = await staff.patch(`/api/facility/tickets/${late.id}/status`, { status: 'Closed' });
    expect(closed.body.data).toMatchObject({ status: 'Closed', escalated: false });
  });

  it('orders closed tickets after open ones, the latest first, and treats an unknown severity as P2', () => {
    const at = (id: string, createdAt: string, status: MaintenanceTicket['status'], severity = 'P2'): MaintenanceTicket =>
      ({ id, createdAt, status, severity } as MaintenanceTicket);
    const now = new Date('2026-12-26T00:00:00.000Z');
    const views = [
      at('closed-old', '2026-12-01T00:00:00.000Z', 'Closed'), at('closed-new', '2026-12-20T00:00:00.000Z', 'Resolved'),
      at('open', '2026-12-25T12:00:00.000Z', 'Open')
    ].map((ticket) => ticketView(ticket, now));
    expect(views.sort(byUrgency).map((view) => view.id)).toEqual(['open', 'closed-new', 'closed-old']);
    expect(ticketView(at('odd', '2026-12-25T00:00:00.000Z', 'Open', 'P9'), now).respondBy).toBe('2026-12-26T00:00:00.000Z');
  });
});

describe('cleaning rounds', () => {
  it('lists areas by when they are due, with the cleans of the last day', async () => {
    const lockers = await staff.post('/api/facility/hygiene/areas', { name: 'Lockers', intervalMinutes: 60 });
    expect(lockers.status, lockers.text).toBe(201);
    expect(lockers.body.data).toMatchObject({ locationId: mainId, active: true, lastCleanedAt: null, overdue: true });
    const showers = (await staff.post('/api/facility/hygiene/areas', { name: 'Showers', intervalMinutes: 90, locationId: SECOND })).body.data;
    const racks = (await staff.post('/api/facility/hygiene/areas', { name: 'Racks', intervalMinutes: 120 })).body.data;
    await staff.post('/api/facility/hygiene/areas', { name: 'Entrance', intervalMinutes: 30 });
    const taken = await staff.post('/api/facility/hygiene/areas', { name: 'LOCKERS', intervalMinutes: 30 });
    expect([taken.status, taken.body.error]).toEqual([409, 'The location already has an area with that name']);

    const log = await staff.post('/api/facility/hygiene/logs', { areaId: showers.id, notes: 'Refilled soap' });
    expect(log.status, log.text).toBe(201);
    expect(log.body.data).toMatchObject({ areaId: showers.id, locationId: SECOND, notes: 'Refilled soap' });
    await repos.hygieneLogs.insert(server.ctx, { ...log.body.data, id: 'HYL-OLD', at: '2020-01-01T00:00:00.000Z' });

    const paused = await staff.put(`/api/facility/hygiene/areas/${racks.id}`, { name: 'Racks', intervalMinutes: 120, active: false });
    expect(paused.body.data).toMatchObject({ active: false, overdue: false });
    expect((await staff.put(`/api/facility/hygiene/areas/${racks.id}`, { name: 'Lockers', intervalMinutes: 60 })).status).toBe(409);
    expect((await staff.post('/api/facility/hygiene/logs', { areaId: racks.id })).body.error).toBe('The area is no longer on the cleaning rounds');

    const board = (await owner.get('/api/facility/hygiene')).body.data;
    const names = board.areas.map((area: { name: string }) => area.name);
    // Never cleaned, so both are due now: by name.
    expect(names.indexOf('Entrance')).toBeLessThan(names.indexOf('Lockers'));
    expect(names.indexOf('Lockers')).toBeLessThan(names.indexOf('Showers'));
    expect(names.at(-1)).toBe('Racks');
    expect(board.areas.find((area: { id: string }) => area.id === showers.id)).toMatchObject({ overdue: false, lastCleanedAt: log.body.data.at });
    expect(board.recent.map((entry: { id: string }) => entry.id)).toEqual([log.body.data.id]);
    expect((await owner.get('/api/facility/summary')).body.data.overdueCleaning).toBeGreaterThan(0);

    expect((await staff.post('/api/facility/hygiene/logs', { areaId: 'HYA-NOWHERE' })).status).toBe(404);
    expect((await staff.put('/api/facility/hygiene/areas/HYA-NOWHERE', { name: 'X', intervalMinutes: 60 })).status).toBe(404);
    expect((await owner.post('/api/facility/hygiene/logs', { areaId: showers.id })).status).toBe(403);
    expect((await staff.post('/api/facility/hygiene/areas', { name: 'Fast', intervalMinutes: 5 })).body.error)
      .toBe('Enter how often, from every 15 minutes to once a day');
  });

  it('take the latest of several cleans', () => {
    const area = { id: 'A', locationId: 'L', name: 'A', intervalMinutes: 60, active: true, createdAt: '' };
    const log = (at: string) => ({ id: at, locationId: 'L', areaId: 'A', at, by: '', notes: '' });
    const status = areaStatus(area, [log('2026-12-26T09:00:00.000Z'), log('2026-12-26T10:00:00.000Z'), log('2026-12-26T08:00:00.000Z')],
      new Date('2026-12-26T10:30:00.000Z'));
    expect(status).toMatchObject({ lastCleanedAt: '2026-12-26T10:00:00.000Z', dueAt: '2026-12-26T11:00:00.000Z', overdue: false });
  });
});
