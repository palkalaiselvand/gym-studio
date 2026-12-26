import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { initializeData } from './application/data-setup.js';
import { getPersistence, setPersistence } from './application/persistence.js';
import { loadConfig, type Config } from './config.js';
import { handleError } from './http/errors.js';
import { assignRequestId, refuseUnstorableText } from './http/request.js';
import { createPostgresPersistence } from './infrastructure/persistence/postgres/index.js';
import locationsRouter from './routes/locations.js';
import setupRouter from './routes/setup.js';
import membersRouter from './routes/members.js';
import studioRouter from './routes/studio.js';
import brandingRouter from './routes/branding.js';
import licenseRouter from './routes/license.js';
import classesRouter from './routes/classes.js';
import seedRouter from './routes/seed.js';
import enrollmentsRouter from './routes/enrollments.js';
import authRouter from './routes/auth.js';
import accessRouter from './routes/access.js';
import facilityRouter from './routes/facility.js';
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
import { processMembershipLifecycle } from './membershipLifecycle.js';

/** The checked settings. The API does not start with wrong ones. */
function configOrExit(): Config {
  try {
    return loadConfig(process.env);
  } catch (error) {
    console.error('❌ Failed to start server:', (error as Error).message);
    process.exit(1);
  }
}

const config = configOrExit();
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
app.use(express.json({ limit: '256kb', reviver: refuseUnstorableText }));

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
app.use('/api/studio', studioRouter);
app.use('/api/branding', brandingRouter);
app.use('/api/license', licenseRouter);
app.use('/api/classes', classesRouter);
app.use('/api/seed', seedRouter);
app.use('/api/enrollments', enrollmentsRouter);
app.use('/api/auth', authRouter);
app.use('/api/access', accessRouter);
app.use('/api/facility', facilityRouter);
app.use('/api/support', supportRouter);
app.use('/api/schedule', scheduleRouter);
app.use('/api/orientations', orientationsRouter);
app.use('/api/plan', planRouter);
app.use('/api/locations', locationsRouter);
app.use('/api/setup', setupRouter);
app.use('/api/public/t/:slug', publicRouter);
// The vendor's console: platform sessions only (platform-auth.ts).
app.use('/api/platform/auth', platformAuthRouter);
app.use('/api/platform/audit', platformAuditRouter);
app.use('/api/platform/users', platformUsersRouter);
app.use('/api/platform/plans', platformPlansRouter);
app.use('/api/platform/tenants', platformTenantsRouter);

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
    console.log('🚀 Connecting to PostgreSQL...');
    // Composition root: this module chooses the persistence adapter and registers it before startup.
    // Routes, services, and jobs reach storage only through the ports in application/persistence.ts.
    setPersistence(createPostgresPersistence({ connectionString: config.databaseUrl, schema: config.databaseSchema }));
    await initializeData();
    await processMembershipLifecycle();
    const lifecycleTimer = setInterval(() => {
      void processMembershipLifecycle().catch((error: unknown) => {
        console.error('Failed to process scheduled membership lifecycle changes', error);
      });
    }, 60_000);
    lifecycleTimer.unref();

    app.listen(port, (error) => {
      // Express reports a failure to listen (for example, a port in use) here.
      if (error) {
        console.error(`❌ Failed to listen on port ${port}:`, error);
        process.exit(1);
      }
      console.log(`\n======================================================`);
      console.log(`🏋️  Gym Studio API Server Running on port ${port}`);
      console.log(`📍  URL: http://localhost:${port}`);
      console.log(`🩺  Health: http://localhost:${port}/api/health`);
      console.log(`📋  Members: http://localhost:${port}/api/members`);
      console.log(`🏢  Studio: http://localhost:${port}/api/studio`);
      console.log(`======================================================\n`);
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
