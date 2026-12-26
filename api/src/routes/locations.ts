import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { repositories, unitOfWork, type LocationRecord } from '../application/persistence.js';
import { locationView } from '../application/location-scope.js';
import { claimLocation } from '../application/plans.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { pathId, readBody } from '../http/request.js';
import { locationSchema, newLocationSchema } from '../http/schemas.js';
import type { StudioLocation } from '../types.js';

const router = Router();

/** A main location made for a studio without contact details has none of these fields. */
const EMPTY = { address: '', cityStateZip: '', phone: '', email: '', hours: { weekdays: '', saturday: '', sunday: '' } };

/** `main` is the tenant's first location. */
const describeLocation = (location: LocationRecord, main: LocationRecord): StudioLocation =>
  ({ ...EMPTY, ...location, isMain: location.id === main.id });

// GET /api/locations - The studio's locations, the main one first
router.get('/', requireAuth, requireRoles('admin', 'staff', 'franchise-owner'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const [locations, view] = await Promise.all([repos.locations.list(ctx), locationView(ctx, repos, req.authUser!)]);
    const visible = locations.filter((location) => view.allows(location.id));
    res.json({ success: true, data: visible.map((location) => describeLocation(location, locations[0])) });
  } catch (error) {
    respondToError(req, res, error, 'Locations could not be loaded');
  }
});

// POST /api/locations - Adds a location, up to the plan's limit
router.post('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const location: LocationRecord = {
      id: `LOC-${randomUUID()}`, ...readBody(req, newLocationSchema), createdAt: new Date().toISOString()
    };
    const ctx = tenantContext(req);
    const data = await unitOfWork().run(ctx, async (repos) => {
      await claimLocation(ctx, repos);
      await repos.locations.insert(ctx, location);
      const [main] = await repos.locations.list(ctx);
      return describeLocation(location, main);
    });
    res.status(201).json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The location could not be added');
  }
});

// PATCH /api/locations/:id - Changes the given fields. The main location's address, contact details, and hours are
// the studio record's, so they change there too.
router.patch('/:id', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const changes = readBody(req, locationSchema);
    const ctx = tenantContext(req);
    const data = await unitOfWork().run(ctx, async (repos) => {
      const locations = await repos.locations.list(ctx);
      const location = locations.find((candidate) => candidate.id === id);
      if (!location) throw new HttpError(404, 'Location not found');
      const changed = { ...location, ...changes };
      await repos.locations.save(ctx, changed);
      return describeLocation(changed, locations[0]);
    });
    res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The location could not be saved');
  }
});

export default router;
