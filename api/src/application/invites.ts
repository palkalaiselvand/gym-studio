// Single-use invitations to tenant accounts (issues #25, #26): a platform admin invites a new tenant's first admin,
// and a tenant admin invites staff. The link holds a random token; only its hash is stored. A link works once, for 72
// hours, and an open invitation reserves a seat until it is used or expires.
import { randomBytes, randomUUID } from 'node:crypto';
import { tokenHash } from '../http/session-cookie.js';
import type { InviteRole, IssuedInvite, PendingInvite } from '../types.js';
import type { TenantInviteRecord } from './persistence.js';

export const INVITE_LIFETIME_MS = 72 * 60 * 60 * 1000;

/** The form of a token in an invitation link: 32 random bytes, base64url. */
export const INVITE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** A new invitation and the token for its link, which is not stored. */
export function newInvite(email: string, role: InviteRole, createdBy: string, now = new Date()): { token: string; invite: TenantInviteRecord } {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    invite: {
      id: `INV-${randomUUID()}`,
      tokenHash: tokenHash(token),
      email: email.toLowerCase(),
      role,
      expiresAt: new Date(now.getTime() + INVITE_LIFETIME_MS).toISOString(),
      usedAt: null,
      createdAt: now.toISOString(),
      createdBy
    }
  };
}

/** The invitation as its creator sees it once, with its link on the studio's own address. */
export function issuedInvite({ id, email, role, expiresAt }: TenantInviteRecord, slug: string, token: string): IssuedInvite {
  return { id, email, role, expiresAt, url: `/t/${slug}/invite/${token}` };
}

export function pendingInvite({ id, email, role, expiresAt, createdAt }: TenantInviteRecord): PendingInvite {
  return { id, email, role, expiresAt, createdAt };
}
