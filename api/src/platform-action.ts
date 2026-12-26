// How a platform route runs (Pillar 8 Epic 8.2 item 4): only the given roles may use it, and every change and every
// refused or failed attempt goes into the platform audit log.
// - A change writes its own entry through `succeeded`, in the unit of work that makes the change, so neither is
//   stored without the other.
// - A refusal (any 403) is recorded as denied, and any other failure of a write as failed, once it has been undone.
// - Entries hold ids, roles, plan codes, and limits. Never put an email address, a name, a password, or any member
//   data in one.
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { repositories, type PlatformRepositories } from './application/persistence.js';
import { auditEvent, type AuditEntry, type PlatformUserRecord } from './application/platform.js';
import { TENANT_ID_PATTERN } from './application/tenancy.js';
import { HttpError, respondToError } from './http/errors.js';
import { isWrite } from './http/session-cookie.js';
import { requirePlatformAuth } from './platform-auth.js';
import type { PlatformAuditAction, PlatformAuditEvent, PlatformRole } from './types.js';
import { log } from './logger.js';
import { routeOf } from './http/request.js';

/** Records an attempt that changed nothing. The answer to the client stands even when that fails. */
export async function recordAttempt(req: Request, entry: AuditEntry): Promise<void> {
  try {
    await repositories().platformAudit.insert(auditEvent(entry));
  } catch (error) {
    log.error(`The platform audit entry ${entry.action} (${entry.outcome}) could not be stored`, error, { route: routeOf(req) });
  }
}

export interface PlatformCall {
  req: Request;
  actor: PlatformUserRecord;
  /** Records the change. Call it inside the unit of work that makes it. */
  succeeded(repos: PlatformRepositories, entry?: Partial<PlatformAuditEvent>): Promise<void>;
}

interface PlatformAction {
  action: PlatformAuditAction;
  roles: readonly PlatformRole[];
  /** What the route's `:id` names, if it has one. */
  target?: 'tenant' | 'platform-user';
  /** What the client reads when the cause is unexpected. */
  failure: string;
  /** The status of a successful answer. Default 200. */
  status?: number;
}

const USER_ID = /^PLU-[0-9a-f-]{36}$/;

/** The record the address names, kept only when it has the form of an id: anything else could be any text. */
function targetOf(req: Request, target: PlatformAction['target']): Partial<PlatformAuditEvent> {
  const id = String(req.params.id);
  if (target === 'tenant' && TENANT_ID_PATTERN.test(id)) return { tenantId: id.toLowerCase() };
  if (target === 'platform-user' && USER_ID.test(id)) return { targetPlatformUserId: id };
  return {};
}

/** The handlers of a platform route. `work` returns the answer's data. */
export function platformAction(options: PlatformAction, work: (call: PlatformCall) => Promise<unknown>): RequestHandler[] {
  const { action, roles, target, failure, status = 200 } = options;
  return [requirePlatformAuth, async (req: Request, res: Response, _next: NextFunction) => {
    const actor = req.platformUser!;
    const entry = { action, actorPlatformUserId: actor.id, ...targetOf(req, target) };
    try {
      if (!roles.includes(actor.role)) throw new HttpError(403, 'You are not authorized to perform this action');
      if (actor.mustChangePassword) throw new HttpError(403, 'Change your temporary password to continue');
      const data = await work({
        req,
        actor,
        succeeded: (repos, more) => repos.platformAudit.insert(auditEvent({ ...entry, outcome: 'success', ...more }))
      });
      res.status(status).json({ success: true, data });
    } catch (error) {
      const denied = error instanceof HttpError && error.status === 403;
      if (denied || isWrite(req)) await recordAttempt(req, { ...entry, outcome: denied ? 'denied' : 'failed' });
      respondToError(req, res, error, failure);
    }
  }];
}
