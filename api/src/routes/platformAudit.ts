import { Router } from 'express';
import { repositories } from '../application/persistence.js';
import { readQuery } from '../http/request.js';
import { auditQuery } from '../http/schemas.js';
import { platformAction } from '../platform-action.js';
import type { PlatformAuditPage } from '../types.js';

const router = Router();

// GET /api/platform/audit - The platform audit log, newest first
router.get('/', platformAction({
  action: 'audit.viewed', roles: ['platform-admin'], failure: 'The audit log could not be loaded'
}, async ({ req }): Promise<PlatformAuditPage> => {
  const { limit, ...filter } = readQuery(req, auditQuery);
  // One more than asked for, to know whether there is another page.
  const found = await repositories().platformAudit.list({ ...filter, limit: limit + 1 });
  const events = found.slice(0, limit);
  return { events, nextBefore: found.length > limit ? events[limit - 1].id : null };
}));

export default router;
