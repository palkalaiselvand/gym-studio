// Members' wallet passes (#84): each carries a long-lived code that the desk checks live, so a pause, an expiry or a
// withdrawn pass stops entry at once even though the pass on the phone looks the same. Only a hash of the code is
// kept. Adding a pass again replaces the member's earlier pass on that wallet.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readWallet, type WalletConfig } from '../../config.js';
import type { Member } from '../../types.js';
import type { Repositories, WalletPassRecord } from '../persistence.js';
import type { TenantContext } from '../tenancy.js';

/** Every wallet code starts with this, so the desk can tell it from an in-app pass. */
export const WALLET_PREFIX = 'GSW1.';
/** A code used again this soon is refused: a pass shown twice, or a screenshot passed on. */
export const REUSE_SECONDS = 60;

export const walletConfig = (): WalletConfig => readWallet(process.env);

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

/** A new pass for the member on one wallet, replacing their earlier one there; answers its serial and code. */
export async function issueWalletPass(ctx: TenantContext, repos: Repositories, member: Member, platform: WalletPassRecord['platform'], now: Date): Promise<{ serial: string; token: string }> {
  const at = now.toISOString();
  for (const old of await repos.walletPasses.listForMember(ctx, member.id)) {
    if (old.platform === platform && old.revokedAt === null) await repos.walletPasses.save(ctx, { ...old, revokedAt: at });
  }
  const serial = `WLT-${randomUUID()}`;
  const token = `${WALLET_PREFIX}${serial}.${randomBytes(24).toString('base64url')}`;
  await repos.walletPasses.insert(ctx, { id: serial, memberId: member.id, platform, tokenHash: hashOf(token), issuedAt: at, revokedAt: null, lastUsedAt: null });
  return { serial, token };
}

/** The pass a code belongs to, while it is current; null for any other code. */
export async function findWalletPass(ctx: TenantContext, repos: Repositories, token: string): Promise<WalletPassRecord | null> {
  const serial = token.slice(WALLET_PREFIX.length).split('.')[0];
  const record = await repos.walletPasses.findById(ctx, serial);
  if (!record || record.revokedAt !== null) return null;
  const supplied = Buffer.from(hashOf(token), 'hex');
  return timingSafeEqual(supplied, Buffer.from(record.tokenHash, 'hex')) ? record : null;
}

/** Withdraws all of a member's current passes, as when a phone is lost; answers how many. */
export async function revokeWalletPasses(ctx: TenantContext, repos: Repositories, memberId: string, now: Date): Promise<number> {
  const current = (await repos.walletPasses.listForMember(ctx, memberId)).filter((record) => record.revokedAt === null);
  for (const record of current) await repos.walletPasses.save(ctx, { ...record, revokedAt: now.toISOString() });
  return current.length;
}
