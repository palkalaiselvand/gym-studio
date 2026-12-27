import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { initializeData } from './application/data-setup.js';
import { getPersistence } from './application/persistence.js';
import { handleError } from './http/errors.js';
import { assignRequestId, refuseUnstorableText } from './http/request.js';
import locationsRouter from './routes/locations.js';
import setupRouter from './routes/setup.js';
import membershipPlansRouter from './routes/membershipPlans.js';
import waiverRouter from './routes/waiver.js';
import paymentsRouter from './routes/payments.js';
import notificationsRouter from './routes/notifications.js';
import walletRouter from './routes/wallet.js';
import studioDomainsRouter from './routes/domains.js';
import publicHostsRouter from './routes/hosts.js';
import membersRouter from './routes/members.js';
import studioRouter from './routes/studio.js';
import brandingRouter from './routes/branding.js';
import classesRouter from './routes/classes.js';
import enrollmentsRouter from './routes/enrollments.js';
import authRouter from './routes/auth.js';
import accessRouter from './routes/access.js';
import facilityRouter from './routes/facility.js';
import loyaltyRouter from './routes/loyalty.js';
import networkRouter from './routes/network.js';
import offeringsRouter from './routes/offerings.js';
import supportRouter from './routes/support.js';
import scheduleRouter from './routes/schedule.js';
import orientationsRouter from './routes/orientations.js';
import planRouter from './routes/plan.js';
import publicRouter from './routes/public.js';
import platformAuthRouter from './routes/platformAuth.js';
import platformAuditRouter from './routes/platformAudit.js';
import platformUsersRouter from './routes/platformUsers.js';
import platformPlansRouter from './routes/platformPlans.js';
import platformTenantsRouter from './routes/platformTenants.js';
import platformDemosRouter from './routes/platformDemos.js';
import platformDiagnosticsRouter from './routes/platformDiagnostics.js';
import { log } from './logger.js';
import { configOrExit, connect } from './runtime.js';
import { scheduledJobsTick } from './scheduled-jobs.js';

const config = configOrExit('server');
const app = express();
app.set('trust proxy', config.trustProxyHops);

// Middleware
app.use(assignRequestId);
app.use(cors({
  // An origin that is not allowed gets the normal response without CORS headers, so its browser refuses to
  // show it to the page. Protection against cross-site writes is the CSRF token, not this list.
  origin: (origin, callback) => callback(null, origin !== undefined && config.uiOrigins.has(origin)),
  credentials: true
}));
app.use(express.json({
  limit: '256kb',
  reviver: refuseUnstorableText,
  // A payment webhook's signature covers the exact bytes Razorpay sent.
  verify: (req, _res, body) => { if (req.url?.endsWith('/payments/razorpay/webhook')) (req as express.Request).rawBody = body; }
}));

// Health Check Endpoint
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    service: 'Gym Studio Management API',
    database: getPersistence().description
  });
});

// Mount Routes
app.use('/api/members', membersRouter);
app.use('/api/studio/domains', studioDomainsRouter);
app.use('/api/studio', studioRouter);
app.use('/api/branding', brandingRouter);
app.use('/api/classes', classesRouter);
app.use('/api/enrollments', enrollmentsRouter);
app.use('/api/auth', authRouter);
app.use('/api/access', accessRouter);
app.use('/api/facility', facilityRouter);
app.use('/api/loyalty', loyaltyRouter);
app.use('/api/offerings', offeringsRouter);
app.use('/api/network', networkRouter);
app.use('/api/support', supportRouter);
app.use('/api/schedule', scheduleRouter);
app.use('/api/orientations', orientationsRouter);
app.use('/api/plan', planRouter);
app.use('/api/locations', locationsRouter);
app.use('/api/setup', setupRouter);
app.use('/api/membership-plans', membershipPlansRouter);
app.use('/api/waiver', waiverRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/wallet', walletRouter);
app.use('/api/public/t/:slug', publicRouter);
app.use('/api/public', publicHostsRouter);
// The vendor's console: platform sessions only (platform-auth.ts).
app.use('/api/platform/auth', platformAuthRouter);
app.use('/api/platform/audit', platformAuditRouter);
app.use('/api/platform/users', platformUsersRouter);
app.use('/api/platform/plans', platformPlansRouter);
app.use('/api/platform/tenants', platformTenantsRouter);
app.use('/api/platform/demos', platformDemosRouter);
app.use('/api/platform/diagnostics', platformDiagnosticsRouter);

// 404 Handler
app.use((_req, res) => {
  res.status(404).json({ success: false, error: 'Endpoint not found' });
});

// Everything no route handled: unreadable requests, failed session lookups, and bugs.
app.use(handleError);

// Initialize Database & Start Server
async function startServer() {
  const { port } = config;
  try {
    connect(config);
    await initializeData({ runMigrations: config.runMigrations });
    if (config.runScheduledJobs) {
      await scheduledJobsTick();
      const jobsTimer = setInterval(() => { void scheduledJobsTick(); }, 60_000);
      jobsTimer.unref();
    }

    app.listen(port, (error) => {
      // Express reports a failure to listen (for example, a port in use) here.
      if (error) {
        log.error(`Failed to listen on port ${port}`, error);
        process.exit(1);
      }
      log.info('Gym Studio API listening', { port, health: `http://localhost:${port}/api/health` });
    });
  } catch (error) {
    log.error('Failed to start server', error);
    process.exit(1);
  }
}

startServer();
