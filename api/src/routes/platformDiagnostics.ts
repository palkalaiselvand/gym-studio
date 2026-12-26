import { Router } from 'express';
import { getPersistence, repositories } from '../application/persistence.js';
import { isHealthy, JOB_NAMES } from '../application/operations.js';
import { platformAction } from '../platform-action.js';
import type { PlatformDiagnostics, TenantStatus } from '../types.js';

const router = Router();
const STATUSES: readonly TenantStatus[] = ['active', 'suspended', 'offboarding', 'deleted'];

// GET /api/platform/diagnostics - The service as a whole (#45): version, runtime, database, jobs, and tenant counts.
// Platform admins only. A tenant admin's diagnostics (/api/support/diagnostics) describe that studio only.
router.get('/', platformAction({
  action: 'diagnostics.viewed', roles: ['platform-admin'], failure: 'Diagnostics could not be generated'
}, async ({ req }): Promise<PlatformDiagnostics> => {
  const persistence = getPersistence();
  const repos = repositories();
  const [schemaVersion, jobs, tenants] = await Promise.all([persistence.schemaVersion(), repos.jobRuns.list(), repos.tenants.list()]);
  const now = new Date();
  req.res!.setHeader('Cache-Control', 'no-store');
  const customers = tenants.filter((tenant) => !tenant.isDemo);
  return {
    generatedAt: now.toISOString(),
    applicationVersion: process.env.APP_VERSION || '1.0.0',
    nodeVersion: process.version,
    runtime: process.env.NODE_ENV || 'development',
    uptimeSeconds: Math.floor(process.uptime()),
    database: { storage: persistence.name, schemaVersion },
    jobs: JOB_NAMES.map((name) => {
      const status = jobs.find((job) => job.name === name);
      return { name, lastRun: status?.lastRun ?? null, lastSucceededAt: status?.lastSucceededAt ?? null, isHealthy: isHealthy(status, now) };
    }),
    // Demos are counted apart (#34).
    tenants: {
      total: customers.length,
      byStatus: Object.fromEntries(STATUSES.map((status) => [status, customers.filter((tenant) => tenant.status === status).length])) as Record<TenantStatus, number>,
      demos: tenants.length - customers.length
    }
  };
}));

export default router;
