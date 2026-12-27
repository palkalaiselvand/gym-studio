// The platform's diagnostics (#45): the service as a whole, for platform admins only, with each scheduled job's
// health (recorded by the scheduled jobs) and tenant counts that leave demos apart.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS } from '../../src/infrastructure/persistence/postgres/migrations.js';
import { hashPassword } from '../../src/auth.js';
import { runScheduledJobs } from '../../src/scheduled-jobs.js';
import { ApiClient, signInPlatform } from '../helpers/client.js';
import { signInAdmin } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { PLATFORM_ADMIN } from '../helpers/server.js';
import { tenantRecord } from '../helpers/tenants.js';
import { log } from '../../src/logger.js';

const PATH = '/api/platform/diagnostics';
let server: InProcessServer;
let platform: ApiClient;

beforeAll(async () => {
  silenceConsole();
  server = await startInProcessServer();
  platform = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  silenceConsole();
});

describe('platform diagnostics', () => {
  it('report the runtime, the schema version, each job\'s health, and tenant counts, uncached', async () => {
    await server.repos.tenants.insert(tenantRecord('00000000-0000-4000-8000-0000000000a5', 'paused-gym', { status: 'suspended' }));
    await server.repos.tenants.insert(tenantRecord('00000000-0000-4000-8000-0000000000a6', 'demo-0000aaaa', { isDemo: true }));
    await runScheduledJobs();
    vi.stubEnv('APP_VERSION', '6.6.0-suite');
    const response = await platform.get(PATH);
    vi.unstubAllEnvs();
    expect(response.status, response.text).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.body.data).toMatchObject({
      applicationVersion: '6.6.0-suite', runtime: 'test', nodeVersion: process.version,
      database: { storage: 'PostgreSQL', schemaVersion: { applied: MIGRATIONS.length, latest: MIGRATIONS.length } },
      tenants: { total: 2, byStatus: { active: 1, suspended: 1, offboarding: 0, deleted: 0 }, demos: 1 }
    });
    expect(response.body.data.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(response.body.data.jobs).toEqual([
      { name: 'membership-lifecycle', lastRun: expect.objectContaining({ outcome: 'succeeded' }), lastSucceededAt: expect.any(String), isHealthy: true },
      { name: 'demo-purge', lastRun: expect.objectContaining({ outcome: 'succeeded' }), lastSucceededAt: expect.any(String), isHealthy: true },
      { name: 'housekeeping', lastRun: expect.objectContaining({ outcome: 'succeeded' }), lastSucceededAt: expect.any(String), isHealthy: true },
      { name: 'notifications', lastRun: expect.objectContaining({ outcome: 'succeeded' }), lastSucceededAt: expect.any(String), isHealthy: true }
    ]);
  });

  it('call a job unhealthy when it last succeeded over 10 minutes ago, or failed since, or never ran', async () => {
    failWhen(server.repos.tenants, 'list');
    await runScheduledJobs();
    vi.restoreAllMocks();
    silenceConsole();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    const jobs = (await platform.get(PATH)).body.data.jobs;
    expect(jobs.map((job: { isHealthy: boolean }) => job.isHealthy)).toEqual([false, false, false, false]);
    expect(jobs[0].lastRun.outcome).toBe('failed');
    await server.sql('TRUNCATE job_runs');
    expect((await platform.get(PATH)).body.data.jobs[1]).toEqual({ name: 'demo-purge', lastRun: null, lastSucceededAt: null, isHealthy: false });
  });

  it('keep running a job whose run cannot be recorded', async () => {
    failWhen(server.repos.jobRuns, 'record');
    await runScheduledJobs();
    expect(log.error).toHaveBeenCalledWith('The run of the job membership-lifecycle could not be recorded', expect.any(Error));
    expect(log.error).toHaveBeenCalledWith('The run of the job demo-purge could not be recorded', expect.any(Error));
    expect(log.error).toHaveBeenCalledWith('The run of the job housekeeping could not be recorded', expect.any(Error));
  });

  it('are refused to platform sales, audited as denied, and to tenant sessions', async () => {
    await server.repos.platformUsers.insert({
      id: 'PLU-DIAG-SALES', email: 'diag-sales@vendor.test', passwordHash: await hashPassword('diag-sales-password'), role: 'platform-sales',
      active: true, mustChangePassword: false, createdAt: new Date().toISOString()
    });
    const sales = await signInPlatform(server.baseUrl, { email: 'diag-sales@vendor.test', password: 'diag-sales-password' });
    expect((await sales.get(PATH)).status).toBe(403);
    expect((await server.repos.platformAudit.list({ limit: 1 }))[0]).toMatchObject({ action: 'diagnostics.viewed', outcome: 'denied', actorPlatformUserId: 'PLU-DIAG-SALES' });
    expect((await (await signInAdmin(server)).get(PATH)).status).toBe(401);
    expect((await new ApiClient(server.baseUrl).get(PATH)).status).toBe(401);
  });

  it('say so when they cannot be generated, and give the defaults when no version or runtime is set', async () => {
    vi.stubEnv('NODE_ENV', '');
    expect((await platform.get(PATH)).body.data).toMatchObject({ applicationVersion: '1.0.0', runtime: 'development' });
    vi.unstubAllEnvs();
    failWhen(server.repos.jobRuns, 'list');
    const response = await platform.get(PATH);
    expect(response.status).toBe(500);
    expect(response.body.error).toBe('Diagnostics could not be generated');
  });
});
