import { Router, Request, Response } from 'express';
import { getPersistence, repositories } from '../application/persistence.js';
import { tenantExport } from '../application/export.js';
import { getLicense } from '../license.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { respondToError } from '../http/errors.js';

const router = Router();

router.get('/diagnostics', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const [license, members, studios, classes, bookings, waitlist, enrollments, assets, tickets, users, passes] =
      await Promise.all([
        getLicense(),
        repos.members.count(ctx),
        // Each location is a studio site; the license's studio cap counts them.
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
        nodeVersion: process.version,
        runtime: process.env.NODE_ENV || 'development',
        storage: getPersistence().name,
        uptimeSeconds: Math.floor(process.uptime()),
        license: {
          status: license.status,
          sku: license.sku,
          expiresAt: license.expiresAt
        },
        configuration: {
          licenseVerificationConfigured: Boolean(process.env.LICENSE_PUBLIC_KEY),
          bootstrapAdminConfigured: Boolean(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD)
        },
        recordCounts: {
          members,
          studios,
          classes,
          bookings,
          waitlist,
          enrollments,
          assets,
          maintenanceTickets: tickets,
          userAccounts: users,
          accessPasses: passes
        },
        logAvailability: 'Application logs are written to the deployment runtime; use the documented container log command.'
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
