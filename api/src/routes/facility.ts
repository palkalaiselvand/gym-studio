// Facility operations for staff: /api/facility (Pillar 1). Assets and their maintenance schedules, maintenance
// tickets with their response times, and the cleaning rounds (#73). Admins and staff change them; franchise owners
// read them and report tickets. Staff assigned to some locations see and change only those locations' records (#76).
import { Router, type Request, type Response } from 'express';
import { studioToday } from '../application/clock.js';
import { randomUUID } from 'node:crypto';
import {
  addDays, areaStatus, byUrgency, COMPLETIONS_KEPT, dayOf, isOpen, RECENT_HOURS, scheduleView, ticketView
} from '../application/facility.js';
import { chosenLocation, locationView, type LocationView } from '../application/location-scope.js';
import { repositories, unitOfWork, type Repositories } from '../application/persistence.js';
import type { TenantContext } from '../application/tenancy.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { assetSchema, completionSchema, hygieneAreaSchema, hygieneLogSchema, scheduleSchema } from '../http/facility-schemas.js';
import { pathId, readBody } from '../http/request.js';
import { assetReportSchema, ticketSchema, ticketStatusSchema } from '../http/schemas.js';
import type {
  FacilityAsset, FacilityAssetStatus, FacilitySummary, HygieneArea, HygieneBoard, HygieneLog, MaintenanceSchedule, MaintenanceTicket
} from '../types.js';

const router = Router();
const canRead = requireRoles('admin', 'staff', 'franchise-owner');
const canManage = requireRoles('admin', 'staff');

const byPlace = (left: FacilityAsset, right: FacilityAsset): number =>
  left.locationZone.localeCompare(right.locationZone) || left.tagCode.localeCompare(right.tagCode);

/** The assets members may see on the public pages: every asset, in zone and tag order. */
export async function listAssets(req: Request, res: Response) {
  try {
    const assets = await repositories().facilityAssets.list(tenantContext(req));
    res.json({ success: true, data: assets.sort(byPlace) });
  } catch (error) {
    respondToError(req, res, error, 'Facility assets could not be loaded');
  }
}

type Work<T> = (ctx: TenantContext, repos: Repositories, view: LocationView, req: Request) => Promise<T>;

/** A handler that does its work in one unit of work and answers with its result. */
function handle<T>(failure: string, work: Work<T>, { created = false, duplicate }: { created?: boolean; duplicate?: string } = {}) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const ctx = tenantContext(req);
      const data = await unitOfWork().run(ctx, async (repos) => work(ctx, repos, await locationView(ctx, repos, req.authUser!), req));
      res.status(created ? 201 : 200).json({ success: true, data });
    } catch (error) {
      respondToError(req, res, error, failure, duplicate);
    }
  };
}

/** The record, or a 404 when it is missing or at a location the account does not work at. */
function visible<T extends { locationId?: string }>(record: T | null, view: LocationView, missing: string): T {
  if (!record || !view.allows(record.locationId)) throw new HttpError(404, missing);
  return record;
}


// ---------------------------------------------------------------------------------------------------
// Assets (Epic 1.1)

const ASSET_MISSING = 'Facility asset not found';
const TAG_TAKEN = 'Another asset has that tag';

router.get('/assets', requireAuth, canRead, handle('Facility assets could not be loaded', async (ctx, repos, view) =>
  view.visible(await repos.facilityAssets.list(ctx)).sort(byPlace)));

router.post('/assets', requireAuth, canManage, handle('The asset could not be added', async (ctx, repos, view, req) => {
  const { status: _ignored, locationId, ...details } = readBody(req, assetSchema);
  const now = new Date().toISOString();
  const asset: FacilityAsset = {
    id: `AST-${randomUUID()}`, locationId: await chosenLocation(ctx, repos, view, locationId), ...details,
    status: 'Operational', totalRunHours: 0, createdAt: now, updatedAt: now
  };
  await repos.facilityAssets.insertMany(ctx, [asset]);
  return asset;
}, { created: true, duplicate: TAG_TAKEN }));

/**
 * Moving an asset moves its maintenance schedules with it; its tickets stay where they were reported. A
 * decommissioned asset needs no more maintenance, so its schedules stop.
 */
router.put('/assets/:id', requireAuth, canManage, handle('The asset could not be saved', async (ctx, repos, view, req) => {
  const id = pathId(req);
  const { locationId, status, ...details } = readBody(req, assetSchema);
  const current = visible(await repos.facilityAssets.findById(ctx, id), view, ASSET_MISSING);
  const asset: FacilityAsset = {
    ...current, ...details, locationId: await chosenLocation(ctx, repos, view, locationId ?? current.locationId),
    status: status ?? current.status, updatedAt: new Date().toISOString()
  };
  await repos.facilityAssets.save(ctx, asset);
  for (const schedule of await repos.maintenanceSchedules.list(ctx)) {
    if (schedule.assetId !== id) continue;
    const active = schedule.active && asset.status !== 'Decommissioned';
    if (schedule.locationId !== asset.locationId || active !== schedule.active) {
      await repos.maintenanceSchedules.save(ctx, { ...schedule, locationId: asset.locationId!, active });
    }
  }
  return asset;
}, { duplicate: TAG_TAKEN }));

// ---------------------------------------------------------------------------------------------------
// Tickets (Epic 1.3). They name who reported the issue, so they are for staff.

router.get('/tickets', requireAuth, canRead, handle('Maintenance tickets could not be loaded', async (ctx, repos, view) => {
  const now = new Date();
  return view.visible(await repos.maintenanceTickets.list(ctx)).map((ticket) => ticketView(ticket, now)).sort(byUrgency);
}));

router.get('/summary', requireAuth, canRead, handle('Maintenance summary could not be generated', async (ctx, repos, view): Promise<FacilitySummary> => {
  const now = new Date();
  const studioDay = await studioToday(ctx, repos);
  const [assets, tickets, schedules, areas, logs] = await Promise.all([
    repos.facilityAssets.list(ctx), repos.maintenanceTickets.list(ctx), repos.maintenanceSchedules.list(ctx), repos.hygieneAreas.list(ctx),
    repos.hygieneLogs.list(ctx)
  ]);
  const open = view.visible(tickets).filter(isOpen).map((ticket) => ticketView(ticket, now)).sort(byUrgency);
  const mine = view.visible(assets);
  return {
    totalAssets: mine.length,
    operational: mine.filter((asset) => asset.status === 'Operational').length,
    inMaintenance: mine.filter((asset) => ['Out of Service', 'Under Maintenance', 'Degraded'].includes(asset.status)).length,
    openTickets: open.length,
    criticalTickets: open.filter((ticket) => ticket.severity === 'P1').length,
    escalatedTickets: open.filter((ticket) => ticket.escalated).length,
    overdueMaintenance: view.visible(schedules).filter((schedule) => scheduleView(schedule, '', studioDay).overdue).length,
    overdueCleaning: view.visible(areas).filter((area) => areaStatus(area, logs, now).overdue).length,
    nextEscalation: open[0] ?? null
  };
}));

/** What a new staff ticket does to its asset: a P1 takes it out of service. */
const TICKET_STATUS: Record<MaintenanceTicket['severity'], FacilityAssetStatus> = { P1: 'Out of Service', P2: 'Under Maintenance', P3: 'Degraded' };

type Report = Pick<MaintenanceTicket, 'reporterName' | 'reporterType' | 'severity' | 'issueType' | 'description' | 'photoUrls' | 'eta'>;

/** Stores a ticket for the asset, at the asset's location, and gives the asset `assetStatus`. */
async function report(ctx: TenantContext, repos: Repositories, asset: FacilityAsset, details: Report, assetStatus: FacilityAssetStatus): Promise<MaintenanceTicket> {
  const now = new Date().toISOString();
  const ticket: MaintenanceTicket = {
    id: randomUUID(), locationId: asset.locationId, assetId: asset.id, assetTag: asset.tagCode, ...details, status: 'Open', createdAt: now, updatedAt: now
  };
  await repos.maintenanceTickets.insert(ctx, ticket);
  await repos.facilityAssets.setStatus(ctx, asset.id, assetStatus, now);
  return ticket;
}

router.post('/tickets', requireAuth, canRead, handle('Maintenance ticket could not be created', async (ctx, repos, view, req) => {
  const { assetId, eta, reporterName, ...details } = readBody(req, ticketSchema);
  const asset = visible(await repos.facilityAssets.findById(ctx, assetId), view, ASSET_MISSING);
  const ticket = await report(ctx, repos, asset, { ...details, reporterName: reporterName || req.authUser!.email, eta: eta || null }, TICKET_STATUS[details.severity]);
  return ticketView(ticket, new Date());
}, { created: true }));

router.patch('/tickets/:id/status', requireAuth, canRead, handle('Maintenance ticket could not be updated', async (ctx, repos, view, req) => {
  const id = pathId(req);
  const { status, eta } = readBody(req, ticketStatusSchema);
  visible(await repos.maintenanceTickets.findById(ctx, id), view, 'Maintenance ticket not found');
  const now = new Date().toISOString();
  await repos.maintenanceTickets.update(ctx, id, {
    status, updatedAt: now, ...(eta !== undefined && { eta }), ...((status === 'Resolved' || status === 'Closed') && { resolvedAt: now })
  });
  return ticketView((await repos.maintenanceTickets.findById(ctx, id))!, new Date());
}));

/** A member's or staff report from the asset's page. Members report at any location. */
router.post('/assets/:id/report', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const details = readBody(req, assetReportSchema);
    const ctx = tenantContext(req);
    const ticket = await unitOfWork().run(ctx, async (repos) => {
      const asset = visible(await repos.facilityAssets.findById(ctx, id), await locationView(ctx, repos, req.authUser!), ASSET_MISSING);
      const reporterType = req.authUser!.role === 'member' ? 'member' : 'staff';
      return report(ctx, repos, asset, {
        ...details, reporterName: details.reporterName || req.authUser!.email, reporterType, eta: null
      }, details.severity === 'P1' ? 'Out of Service' : 'Under Maintenance');
    });
    res.status(201).json({ success: true, data: ticket, message: 'Issue report submitted to the maintenance team' });
  } catch (error) {
    respondToError(req, res, error, 'Issue report could not be created');
  }
});

// ---------------------------------------------------------------------------------------------------
// Preventive maintenance (Epic 1.2)

const SCHEDULE_MISSING = 'Maintenance schedule not found';
const DECOMMISSIONED = 'The asset is decommissioned';

/** The schedules the account sees, active ones first and the soonest due first, each with its asset's tag. */
router.get('/schedules', requireAuth, canRead, handle('Maintenance schedules could not be loaded', async (ctx, repos, view) => {
  const [schedules, assets] = await Promise.all([repos.maintenanceSchedules.list(ctx), repos.facilityAssets.list(ctx)]);
  const tags = new Map(assets.map((asset) => [asset.id, asset.tagCode]));
  const day = await studioToday(ctx, repos);
  return view.visible(schedules).map((schedule) => scheduleView(schedule, tags.get(schedule.assetId)!, day))
    .sort((left, right) => Number(right.active) - Number(left.active) || left.nextDueOn.localeCompare(right.nextDueOn));
}));

router.post('/schedules', requireAuth, canManage, handle('The maintenance schedule could not be saved', async (ctx, repos, view, req) => {
  const { active: _ignored, ...details } = readBody(req, scheduleSchema);
  const asset = visible(await repos.facilityAssets.findById(ctx, details.assetId), view, ASSET_MISSING);
  if (asset.status === 'Decommissioned') throw new HttpError(409, DECOMMISSIONED);
  const schedule: MaintenanceSchedule = {
    id: `PMS-${randomUUID()}`, locationId: asset.locationId!, ...details, active: true, createdAt: new Date().toISOString(), completions: []
  };
  await repos.maintenanceSchedules.insert(ctx, schedule);
  return scheduleView(schedule, asset.tagCode, await studioToday(ctx, repos));
}, { created: true }));

router.put('/schedules/:id', requireAuth, canManage, handle('The maintenance schedule could not be saved', async (ctx, repos, view, req) => {
  const id = pathId(req);
  const { active, ...details } = readBody(req, scheduleSchema);
  const current = visible(await repos.maintenanceSchedules.findById(ctx, id), view, SCHEDULE_MISSING);
  if (details.assetId !== current.assetId) throw new HttpError(400, 'A schedule stays with its asset. Add a new one for another asset');
  const asset = (await repos.facilityAssets.findById(ctx, current.assetId))!;
  const schedule: MaintenanceSchedule = { ...current, ...details, active: active ?? current.active };
  if (schedule.active && !current.active && asset.status === 'Decommissioned') throw new HttpError(409, DECOMMISSIONED);
  await repos.maintenanceSchedules.save(ctx, schedule);
  return scheduleView(schedule, asset.tagCode, await studioToday(ctx, repos));
}));

/** Records that every step of the checklist was done today, and moves the next date on from today. */
router.post('/schedules/:id/complete', requireAuth, canManage, handle('The maintenance could not be recorded', async (ctx, repos, view, req) => {
  const id = pathId(req);
  const { checkedItems, notes, photoUrls } = readBody(req, completionSchema);
  const current = visible(await repos.maintenanceSchedules.findById(ctx, id), view, SCHEDULE_MISSING);
  if (!current.active) throw new HttpError(409, 'The schedule is paused');
  const missed = current.checklist.filter((step) => !checkedItems.includes(step));
  if (missed.length > 0) throw new HttpError(400, `Tick every step of the checklist. Not ticked: ${missed.join('; ')}`);
  const now = new Date();
  const completedOn = await studioToday(ctx, repos);
  const schedule: MaintenanceSchedule = {
    ...current,
    nextDueOn: addDays(completedOn, current.intervalDays),
    completions: [{ completedOn, at: now.toISOString(), by: req.authUser!.email, notes, photoUrls }, ...current.completions].slice(0, COMPLETIONS_KEPT)
  };
  await repos.maintenanceSchedules.save(ctx, schedule);
  const asset = (await repos.facilityAssets.findById(ctx, current.assetId))!;
  await repos.facilityAssets.save(ctx, { ...asset, lastInspection: now.toISOString(), updatedAt: now.toISOString() });
  return scheduleView(schedule, asset.tagCode, completedOn);
}));

// ---------------------------------------------------------------------------------------------------
// Cleaning rounds (Epic 1.4)

const AREA_MISSING = 'Cleaning area not found';
const AREA_TAKEN = 'The location already has an area with that name';

router.get('/hygiene', requireAuth, canRead, handle('The cleaning rounds could not be loaded', async (ctx, repos, view): Promise<HygieneBoard> => {
  const now = new Date();
  const [areas, logs] = await Promise.all([repos.hygieneAreas.list(ctx), repos.hygieneLogs.list(ctx)]);
  const since = new Date(now.getTime() - RECENT_HOURS * 3_600_000).toISOString();
  return {
    areas: view.visible(areas).map((area) => areaStatus(area, logs, now))
      .sort((left, right) => Number(right.active) - Number(left.active) || left.dueAt.localeCompare(right.dueAt) || left.name.localeCompare(right.name)),
    recent: view.visible(logs).filter((log) => log.at >= since).sort((left, right) => right.at.localeCompare(left.at))
  };
}));

router.post('/hygiene/areas', requireAuth, canManage, handle('The cleaning area could not be added', async (ctx, repos, view, req) => {
  const { active: _ignored, locationId, ...details } = readBody(req, hygieneAreaSchema);
  const area: HygieneArea = {
    id: `HYA-${randomUUID()}`, locationId: await chosenLocation(ctx, repos, view, locationId), ...details, active: true, createdAt: new Date().toISOString()
  };
  await repos.hygieneAreas.insert(ctx, area);
  return areaStatus(area, [], new Date());
}, { created: true, duplicate: AREA_TAKEN }));

/** An area stays at its location. */
router.put('/hygiene/areas/:id', requireAuth, canManage, handle('The cleaning area could not be saved', async (ctx, repos, view, req) => {
  const id = pathId(req);
  const { locationId: _fixed, active, ...details } = readBody(req, hygieneAreaSchema);
  const current = visible(await repos.hygieneAreas.findById(ctx, id), view, AREA_MISSING);
  const area: HygieneArea = { ...current, ...details, active: active ?? current.active };
  await repos.hygieneAreas.save(ctx, area);
  return areaStatus(area, await repos.hygieneLogs.list(ctx), new Date());
}, { duplicate: AREA_TAKEN }));

router.post('/hygiene/logs', requireAuth, canManage, handle('The clean could not be logged', async (ctx, repos, view, req) => {
  const { areaId, notes } = readBody(req, hygieneLogSchema);
  const area = visible(await repos.hygieneAreas.findById(ctx, areaId), view, AREA_MISSING);
  if (!area.active) throw new HttpError(409, 'The area is no longer on the cleaning rounds');
  const log: HygieneLog = { id: `HYL-${randomUUID()}`, locationId: area.locationId, areaId, at: new Date().toISOString(), by: req.authUser!.email, notes };
  await repos.hygieneLogs.insert(ctx, log);
  return log;
}, { created: true }));

export default router;
