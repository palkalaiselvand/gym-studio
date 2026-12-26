import { Router, Request, Response } from 'express';
import { repositories } from '../application/persistence.js';
import { tenantExport } from '../application/export.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { respondToError } from '../http/errors.js';

const router = Router();

router.get('/diagnostics', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const [tenant, members, locations, classes, bookings, waitlist, enrollments, assets, tickets, users, passes] =
      await Promise.all([
        repos.tenants.findById(ctx.tenantId),
        repos.members.count(ctx),
        repos.locations.count(ctx),
        repos.classes.count(ctx),
        repos.classBookings.count(ctx),
        repos.classWaitlist.count(ctx),
        repos.enrollments.count(ctx),
        repos.facilityAssets.count(ctx),
        repos.maintenanceTickets.count(ctx),
        repos.users.count(ctx),
        repos.accessPasses.count(ctx)
      ]);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: {
        generatedAt: new Date().toISOString(),
        applicationVersion: process.env.APP_VERSION || '1.0.0',
        // This studio only (#45): the runtime, the database, and other tenants are the platform's diagnostics.
        studio: { slug: tenant!.slug, status: tenant!.status, planCode: tenant!.planCode, isDemo: tenant!.isDemo },
        recordCounts: {
          members,
          locations,
          classes,
          bookings,
          waitlist,
          enrollments,
          assets,
          maintenanceTickets: tickets,
          userAccounts: users,
          accessPasses: passes
        },
      }
    });
  } catch (error) {
    respondToError(req, res, error, 'Support diagnostics could not be generated');
  }
});

router.get('/export', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const exported = await tenantExport(tenantContext(req), repositories());
    const filename = `gym-studio-export-${exported.generatedAt.replace(/[:.]/g, '-')}.json`;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.json(exported);
  } catch (error) {
    respondToError(req, res, error, 'Customer data export could not be generated');
  }
});

export default router;
