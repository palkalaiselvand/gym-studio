// Using an invitation link (issues #25, #26): /api/public/t/{slug}/invites/{token}. Every link that does not work,
// whatever the reason (unknown, used, expired, withdrawn), gets the same answer, so the answers tell nothing about
// which tokens exist.
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { INVITE_TOKEN } from '../application/invites.js';
import { isOpenInvite, repositories, unitOfWork, type Repositories, type TenantInviteRecord, type UserAccount } from '../application/persistence.js';
import type { TenantContext } from '../application/tenancy.js';
import { hashPassword, tenantContext } from '../auth.js';
import { getBranding } from '../branding.js';
import { HttpError, respondToError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { acceptInviteSchema } from '../http/schemas.js';
import { tokenHash } from '../http/session-cookie.js';
import type { InvitePreview } from '../types.js';
import { EMAIL_TAKEN, signIn } from './auth.js';

const NOT_VALID = 'This invitation link is not valid or has expired';

async function openInvite(req: Request, ctx: TenantContext, repos: Repositories): Promise<TenantInviteRecord> {
  const token = String(req.params.token);
  const invite = INVITE_TOKEN.test(token) ? await repos.invites.findByTokenHash(ctx, tokenHash(token)) : null;
  if (!invite || !isOpenInvite(invite, new Date().toISOString())) throw new HttpError(404, NOT_VALID);
  return invite;
}

// GET .../invites/:token - Who the link is for, so the page can say so before a password is chosen.
export async function previewInvite(req: Request, res: Response) {
  try {
    const ctx = tenantContext(req);
    const { email, role } = await openInvite(req, ctx, repositories());
    const data: InvitePreview = { email, role, studioName: (await getBranding(ctx)).name };
    res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The invitation could not be loaded');
  }
}

// POST .../invites/:token/accept - Creates the account the invitation is for, with the chosen password, uses up the
// link, and signs the new account in. The seat was claimed when the invitation was made.
export async function acceptInvite(req: Request, res: Response) {
  try {
    const { password } = readBody(req, acceptInviteSchema);
    const ctx = tenantContext(req);
    const passwordHash = await hashPassword(password);
    const user = await unitOfWork().run(ctx, async (repos) => {
      const invite = await openInvite(req, ctx, repos);
      if (await repos.users.findByEmail(ctx, invite.email)) throw new HttpError(409, EMAIL_TAKEN);
      const now = new Date().toISOString();
      if (!await repos.invites.claim(ctx, invite.id, now)) throw new HttpError(404, NOT_VALID);
      const account: UserAccount = {
        id: `USR-${randomUUID()}`, email: invite.email, passwordHash, role: invite.role, memberId: null,
        studioId: process.env.STUDIO_ID || 'apex-main', createdAt: now, active: true
      };
      await repos.users.insert(ctx, account);
      return account;
    });
    res.status(201).json({ success: true, data: await signIn(ctx, user, res) });
  } catch (error) {
    respondToError(req, res, error, 'The invitation could not be accepted', EMAIL_TAKEN);
  }
}
