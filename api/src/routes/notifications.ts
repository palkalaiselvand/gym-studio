// The studio's messages (#77): whether email and text messages are set up on this server, and what went out
// lately. Admins only; the messages' text stays on the server.
import { Router, type Request, type Response } from 'express';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { repositories } from '../application/persistence.js';
import { LISTED } from '../application/notifications/service.js';
import { transports } from '../application/notifications/transports.js';
import { respondToError } from '../http/errors.js';
import type { StudioMessages } from '../types.js';

const router = Router();
router.use(requireAuth, requireRoles('admin'));

// GET /api/notifications - The latest messages, newest first, without their text.
router.get('/', async (req: Request, res: Response) => {
  try {
    const messages = (await repositories().notifications.list(tenantContext(req)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, LISTED)
      .map(({ body: _body, dedupeKey: _dedupeKey, ...message }) => message);
    const data: StudioMessages = { ...transports.available(), messages };
    res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The messages could not be loaded');
  }
});

export default router;
