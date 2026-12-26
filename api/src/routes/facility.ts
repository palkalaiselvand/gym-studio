import { Router, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { repositories } from '../application/persistence.js';
import { locationView } from '../application/location-scope.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import type { FacilityAssetStatus, MaintenanceTicket } from '../types.js';
import { respondToError } from '../http/errors.js';
import { pathId, readBody } from '../http/request.js';
import { assetReportSchema, ticketSchema, ticketStatusSchema } from '../http/schemas.js';

const router = Router();

const severityRank: Record<string, number> = { P1: 0, P2: 1, P3: 2 };

export async function listAssets(req: Request, res: Response) {
  try {
    const assets = await repositories().facilityAssets.list(tenantContext(req));
    assets.sort((left, right) => left.locationZone.localeCompare(right.locationZone) || left.tagCode.localeCompare(right.tagCode));
    res.json({ success: true, data: assets });
  } catch (error) {
    respondToError(req, res, error, 'Facility assets could not be loaded');
  }
}


// Tickets, and the summary that quotes one, are for staff: they name who reported the issue.
router.get('/tickets', requireAuth, requireRoles('admin', 'staff', 'franchise-owner'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const view = await locationView(ctx, repos, req.authUser!);
    const tickets = view.visible(await repos.maintenanceTickets.list(ctx));
    tickets.sort((left, right) => {
      const leftRank = severityRank[left.severity] ?? 99;
      const rightRank = severityRank[right.severity] ?? 99;
      if (leftRank !== rightRank) return leftRank - rightRank;
      return new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
    });
    res.json({ success: true, data: tickets });
  } catch (error) {
    respondToError(req, res, error, 'Maintenance tickets could not be loaded');
  }
});

router.get('/summary', requireAuth, requireRoles('admin', 'staff', 'franchise-owner'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const view = await locationView(ctx, repos, req.authUser!);
    const [assets, tickets] = await Promise.all([
      repos.facilityAssets.list(ctx).then(view.visible),
      repos.maintenanceTickets.list(ctx).then(view.visible)
    ]);

    const summary = {
      totalAssets: assets.length,
      operational: assets.filter((asset) => asset.status === 'Operational').length,
      inMaintenance: assets.filter((asset) => ['Out of Service', 'Under Maintenance', 'Degraded'].includes(asset.status)).length,
      openTickets: tickets.filter((ticket) => !['Resolved', 'Closed'].includes(ticket.status)).length,
      criticalTickets: tickets.filter((ticket) => ticket.severity === 'P1').length,
      nextEscalation: tickets
        .filter((ticket) => !['Resolved', 'Closed'].includes(ticket.status))
        .sort((left, right) => (severityRank[left.severity] ?? 99) - (severityRank[right.severity] ?? 99))[0] || null
    };

    res.json({ success: true, data: summary });
  } catch (error) {
    respondToError(req, res, error, 'Maintenance summary could not be generated');
  }
});

router.post('/tickets', requireAuth, requireRoles('admin', 'staff', 'franchise-owner'), async (req: Request, res: Response) => {
  try {
    const details = readBody(req, ticketSchema);
    const ctx = tenantContext(req);
    const repos = repositories();
    const asset = await repos.facilityAssets.findById(ctx, details.assetId);
    if (!asset || !(await locationView(ctx, repos, req.authUser!)).allows(asset.locationId)) {
      return res.status(404).json({ success: false, error: 'Facility asset not found' });
    }

    const ticket: MaintenanceTicket = {
      id: randomUUID(),
      // A ticket belongs to its asset's location.
      locationId: asset.locationId,
      assetId: asset.id,
      assetTag: asset.tagCode,
      reporterName: details.reporterName || req.authUser!.email,
      reporterType: details.reporterType,
      severity: details.severity,
      issueType: details.issueType,
      description: details.description,
      photoUrls: details.photoUrls,
      status: 'Open',
      eta: details.eta || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    await repos.maintenanceTickets.insert(ctx, ticket);
    const nextStatus: FacilityAssetStatus = ticket.severity === 'P1' ? 'Out of Service' : ticket.severity === 'P2' ? 'Under Maintenance' : 'Degraded';
    await repos.facilityAssets.setStatus(ctx, asset.id, nextStatus, ticket.createdAt);

    res.status(201).json({ success: true, data: ticket });
  } catch (error) {
    respondToError(req, res, error, 'Maintenance ticket could not be created');
  }
});

router.patch('/tickets/:id/status', requireAuth, requireRoles('admin', 'staff', 'franchise-owner'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const { status, eta } = readBody(req, ticketStatusSchema);
    const ctx = tenantContext(req);
    const repos = repositories();
    const { maintenanceTickets } = repos;
    const ticket = await maintenanceTickets.findById(ctx, id);
    if (!ticket || !(await locationView(ctx, repos, req.authUser!)).allows(ticket.locationId)) {
      return res.status(404).json({ success: false, error: 'Maintenance ticket not found' });
    }

    const now = new Date().toISOString();
    const updates: Partial<MaintenanceTicket> = {
      status,
      updatedAt: now,
      ...(eta !== undefined ? { eta } : {}),
      ...(status === 'Resolved' || status === 'Closed' ? { resolvedAt: now } : {})
    };

    await maintenanceTickets.update(ctx, id, updates);
    const refreshed = await maintenanceTickets.findById(ctx, id);
    res.json({ success: true, data: refreshed });
  } catch (error) {
    respondToError(req, res, error, 'Maintenance ticket could not be updated');
  }
});

router.post('/assets/:id/report', requireAuth, async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const details = readBody(req, assetReportSchema);
    const ctx = tenantContext(req);
    const repos = repositories();
    const asset = await repos.facilityAssets.findById(ctx, id);
    if (!asset || !(await locationView(ctx, repos, req.authUser!)).allows(asset.locationId)) {
      return res.status(404).json({ success: false, error: 'Facility asset not found' });
    }

    const ticket: MaintenanceTicket = {
      id: randomUUID(),
      // A ticket belongs to its asset's location.
      locationId: asset.locationId,
      assetId: asset.id,
      assetTag: asset.tagCode,
      reporterName: details.reporterName || req.authUser!.email,
      reporterType: req.authUser!.role === 'member' ? 'member' : 'staff',
      severity: details.severity,
      issueType: details.issueType,
      description: details.description,
      photoUrls: details.photoUrls,
      status: 'Open',
      eta: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    await repos.maintenanceTickets.insert(ctx, ticket);
    const nextStatus: FacilityAssetStatus = ticket.severity === 'P1' ? 'Out of Service' : 'Under Maintenance';
    await repos.facilityAssets.setStatus(ctx, asset.id, nextStatus, ticket.createdAt);

    res.status(201).json({ success: true, data: ticket, message: 'Issue report submitted to the maintenance team' });
  } catch (error) {
    respondToError(req, res, error, 'Issue report could not be created');
  }
});

export default router;
