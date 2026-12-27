// Wallet passes: /api/wallet (#84). A member adds their membership to Apple Wallet or Google Wallet; staff withdraw a
// member's passes, as when a phone is lost. The desk checks a wallet pass's code live (routes/access.ts).
import { Router, type Request, type Response } from 'express';
import { getBranding } from '../branding.js';
import { studioToday } from '../application/clock.js';
import { repositories, type Repositories } from '../application/persistence.js';
import type { TenantContext } from '../application/tenancy.js';
import { buildPkpass, type PassFacts } from '../application/wallet/apple.js';
import { googleSaveUrl } from '../application/wallet/google.js';
import { issueWalletPass, revokeWalletPasses, walletConfig } from '../application/wallet/passes.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { pathId } from '../http/request.js';
import { hasStudioAccess } from '../membership.js';
import type { GoogleWalletLink, Member, WalletOptions } from '../types.js';

const router = Router();
const isMember = requireRoles('member');

/** The signed-in member, while their membership lets them in. */
async function activeMember(req: Request, ctx: TenantContext, repos: Repositories): Promise<Member> {
  // An account with no membership finds no member.
  const member = await repos.members.findById(ctx, req.authUser!.memberId ?? '');
  if (!member || !hasStudioAccess(member, await studioToday(ctx, repos))) throw new HttpError(403, 'An active, paid membership is required for a wallet pass');
  return member;
}

async function factsFor(ctx: TenantContext, repos: Repositories, member: Member, serial: string, token: string): Promise<PassFacts & { studioSlug: string }> {
  const tenant = (await repos.tenants.findById(ctx.tenantId))!;
  const branding = await getBranding(ctx);
  return { serial, token, memberName: member.name, tier: member.membership.tier, studioName: branding.name, color: branding.primaryColor, studioSlug: tenant.slug };
}

// GET /api/wallet/options - Which wallets this server can issue passes for.
router.get('/options', requireAuth, isMember, (_req: Request, res: Response) => {
  const config = walletConfig();
  const data: WalletOptions = { apple: config.apple !== null, google: config.google !== null };
  res.json({ success: true, data });
});

// GET /api/wallet/apple - The member's Apple Wallet pass, replacing their earlier one.
router.get('/apple', requireAuth, isMember, async (req: Request, res: Response) => {
  try {
    const config = walletConfig().apple;
    if (!config) throw new HttpError(409, 'Apple Wallet passes are not set up on this server');
    const ctx = tenantContext(req);
    const repos = repositories();
    const member = await activeMember(req, ctx, repos);
    const { serial, token } = await issueWalletPass(ctx, repos, member, 'apple', new Date());
    const pass = buildPkpass(await factsFor(ctx, repos, member, serial, token), config);
    res.set({ 'Content-Type': 'application/vnd.apple.pkpass', 'Content-Disposition': 'attachment; filename="membership.pkpass"', 'Cache-Control': 'no-store' });
    res.send(pass);
  } catch (error) {
    respondToError(req, res, error, 'The Apple Wallet pass could not be made');
  }
});

// POST /api/wallet/google - The address that adds the member's pass to Google Wallet, replacing their earlier one.
router.post('/google', requireAuth, isMember, async (req: Request, res: Response) => {
  try {
    const config = walletConfig().google;
    if (!config) throw new HttpError(409, 'Google Wallet passes are not set up on this server');
    const ctx = tenantContext(req);
    const repos = repositories();
    const member = await activeMember(req, ctx, repos);
    const now = new Date();
    const { serial, token } = await issueWalletPass(ctx, repos, member, 'google', now);
    const data: GoogleWalletLink = { saveUrl: googleSaveUrl(await factsFor(ctx, repos, member, serial, token), config, now) };
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The Google Wallet pass could not be made');
  }
});

// DELETE /api/wallet/members/:id - Staff: withdraws the member's wallet passes.
router.delete('/members/:id', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const repos = repositories();
    const id = pathId(req);
    if (!await repos.members.findById(ctx, id)) throw new HttpError(404, 'Member not found');
    res.json({ success: true, data: { withdrawn: await revokeWalletPasses(ctx, repos, id, new Date()) } });
  } catch (error) {
    respondToError(req, res, error, 'The wallet passes could not be withdrawn');
  }
});

export default router;
