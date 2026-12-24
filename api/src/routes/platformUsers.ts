import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { repositories, unitOfWork } from '../application/persistence.js';
import type { PlatformUserRecord } from '../application/platform.js';
import { hashPassword } from '../auth.js';
import { HttpError } from '../http/errors.js';
import { pathId, readBody } from '../http/request.js';
import { platformUserRoleSchema, platformUserSchema } from '../http/schemas.js';
import { platformAction, type PlatformCall } from '../platform-action.js';
import { publicPlatformUser } from '../platform-auth.js';
import type { PlatformUser, PlatformUserCredentials } from '../types.js';

const router = Router();
const roles = ['platform-admin'] as const;

const isActiveAdmin = (user: PlatformUserRecord): boolean => user.active && user.role === 'platform-admin';

/**
 * Changes the account the address names, records it, and ends its sessions if it was disabled or has a new role or
 * password. All in one unit of work: the platform's run one at a time, so the check for the last administrator
 * cannot be raced.
 */
async function changeUser(
  { req, succeeded }: PlatformCall,
  changes: Partial<Pick<PlatformUserRecord, 'active' | 'role' | 'passwordHash' | 'mustChangePassword'>>
): Promise<PlatformUser> {
  const id = pathId(req);
  return unitOfWork().runPlatform(async (repos) => {
    const users = await repos.platformUsers.list();
    const user = users.find((candidate) => candidate.id === id);
    if (!user) throw new HttpError(404, 'Platform account not found');
    const changed = { ...user, ...changes };
    if (isActiveAdmin(user) && !isActiveAdmin(changed) && users.filter(isActiveAdmin).length === 1) {
      throw new HttpError(409, 'This is the last active platform administrator. Make another account an administrator first.');
    }
    await repos.platformUsers.save(changed);
    if (!changed.active || changed.role !== user.role || changed.passwordHash !== user.passwordHash) {
      await repos.platformSessions.deleteForUser(id);
    }
    await succeeded(repos, { details: changes.role ? { role: changes.role, previousRole: user.role } : {} });
    return publicPlatformUser(changed);
  });
}

/** 160 random bits. */
const newTemporaryPassword = (): string => randomBytes(20).toString('base64url');

router.get('/', platformAction({
  action: 'platform-user.listed', roles, failure: 'Platform accounts could not be loaded'
}, async (): Promise<PlatformUser[]> => (await repositories().platformUsers.list()).map(publicPlatformUser)));

router.post('/', platformAction({
  action: 'platform-user.created', roles, failure: 'The platform account could not be created', status: 201
}, async ({ req, succeeded }): Promise<PlatformUserCredentials> => {
  const { email, role } = readBody(req, platformUserSchema);
  const temporaryPassword = newTemporaryPassword();
  const user: PlatformUserRecord = {
    id: `PLU-${randomUUID()}`, email, passwordHash: await hashPassword(temporaryPassword), role, active: true,
    mustChangePassword: true, createdAt: new Date().toISOString()
  };
  await unitOfWork().runPlatform(async (repos) => {
    if (await repos.platformUsers.findByEmail(email)) throw new HttpError(409, 'A platform account already exists for this email address');
    await repos.platformUsers.insert(user);
    await succeeded(repos, { targetPlatformUserId: user.id, details: { role } });
  });
  return { user: publicPlatformUser(user), temporaryPassword };
}));

router.post('/:id/disable', platformAction({
  action: 'platform-user.disabled', roles, target: 'platform-user', failure: 'The platform account could not be disabled'
}, (call) => changeUser(call, { active: false })));

router.post('/:id/enable', platformAction({
  action: 'platform-user.enabled', roles, target: 'platform-user', failure: 'The platform account could not be enabled'
}, (call) => changeUser(call, { active: true })));

router.put('/:id/role', platformAction({
  action: 'platform-user.role-changed', roles, target: 'platform-user', failure: 'The role could not be changed'
}, async (call) => changeUser(call, readBody(call.req, platformUserRoleSchema))));

router.post('/:id/reset-password', platformAction({
  action: 'platform-user.password-reset', roles, target: 'platform-user', failure: 'The password could not be reset'
}, async (call): Promise<PlatformUserCredentials> => {
  const temporaryPassword = newTemporaryPassword();
  const user = await changeUser(call, { passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true });
  return { user, temporaryPassword };
}));

export default router;
