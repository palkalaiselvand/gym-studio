import { Router, type Request, type Response } from 'express';
import { repositories, unitOfWork } from '../application/persistence.js';
import { auditEvent } from '../application/platform.js';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { loginSchema, passwordChangeSchema } from '../http/schemas.js';
import { SignInThrottle } from '../http/sign-in-throttle.js';
import { recordAttempt } from '../platform-action.js';
import {
  answerWithSession,
  clearPlatformCookie,
  publicPlatformUser,
  requirePlatformAuth,
  stillSignedInAs,
  storePlatformSession
} from '../platform-auth.js';
import type { PlatformSession } from '../types.js';

const router = Router();
/** Wrong passwords per address, whether typed at sign-in or to change a password. */
const throttle = new SignInThrottle('platform');

router.post('/login', async (req: Request, res: Response) => {
  try {
    const visitor = throttle.key(req);
    if (await throttle.refuse(visitor, res)) return;
    const { email, password } = readBody(req, loginSchema);
    const user = await repositories().platformUsers.findByEmail(email);
    const passwordMatches = await verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    const entry = { action: 'session.signed-in', actorPlatformUserId: user?.id ?? null } as const;
    const session = user && passwordMatches ? await unitOfWork().runPlatform(async (repos) => {
      if (!await stillSignedInAs(repos, user)) return null;
      await repos.platformAudit.insert(auditEvent({ ...entry, outcome: 'success' }));
      return storePlatformSession(repos, user.id);
    }) : null;
    if (!session) {
      await throttle.recordFailure(visitor);
      await recordAttempt(req, { ...entry, outcome: 'failed' });
      throw new HttpError(401, 'Invalid email or password');
    }
    await throttle.clear(visitor);
    answerWithSession(res, user!, session);
  } catch (error) {
    respondToError(req, res, error, 'Sign-in is temporarily unavailable');
  }
});

router.get('/me', requirePlatformAuth, (req: Request, res: Response) => {
  const data: PlatformSession = { user: publicPlatformUser(req.platformUser!), csrfToken: req.platformSession!.csrfToken };
  res.json({ success: true, data });
});

router.post('/logout', requirePlatformAuth, async (req: Request, res: Response) => {
  try {
    await repositories().platformSessions.deleteByTokenHash(req.platformSession!.tokenHash);
    clearPlatformCookie(res);
    res.json({ success: true });
  } catch (error) {
    respondToError(req, res, error, 'Sign-out failed');
  }
});

/** Changes the caller's own password, ends all their sessions, and starts a new one. */
router.post('/password', requirePlatformAuth, async (req: Request, res: Response) => {
  const actor = req.platformUser!;
  const entry = { action: 'platform-user.password-changed', actorPlatformUserId: actor.id, targetPlatformUserId: actor.id } as const;
  try {
    const visitor = throttle.key(req);
    if (await throttle.refuse(visitor, res)) return;
    const { currentPassword, newPassword } = readBody(req, passwordChangeSchema);
    if (!await verifyPassword(currentPassword, actor.passwordHash)) {
      await throttle.recordFailure(visitor);
      throw new HttpError(400, 'Your current password is not correct');
    }
    const passwordHash = await hashPassword(newPassword);
    const { user, session } = await unitOfWork().runPlatform(async (repos) => {
      const current = await stillSignedInAs(repos, actor);
      if (!current) throw new HttpError(409, 'Your account was changed in the meantime; sign in again');
      const user = { ...current, passwordHash, mustChangePassword: false };
      await repos.platformUsers.save(user);
      await repos.platformSessions.deleteForUser(user.id);
      await repos.platformAudit.insert(auditEvent({ ...entry, outcome: 'success' }));
      return { user, session: await storePlatformSession(repos, user.id) };
    });
    answerWithSession(res, user, session);
  } catch (error) {
    await recordAttempt(req, { ...entry, outcome: 'failed' });
    respondToError(req, res, error, 'The password could not be changed');
  }
});

export default router;
