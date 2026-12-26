// Loyalty points, the perk catalog, perk coupons, and referrals: /api/loyalty (#74, Pillar 6). Members see their own
// points and buy coupons; staff check coupons at the desk and look a member up; admins adjust points. Changing the
// catalog needs the network-roaming feature, as the perks in the studio record did.
import { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { balanceOf, addEntry, memberLoyalty, normalizedCode, redeem } from '../application/loyalty.js';
import { repositories, unitOfWork, type Repositories } from '../application/persistence.js';
import type { TenantContext } from '../application/tenancy.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { adjustmentSchema, couponCheckSchema, perkSchema } from '../http/loyalty-schemas.js';
import { pathId, readBody } from '../http/request.js';
import { requirePlanFeature } from '../plan-feature.js';
import type { CouponCheck, Perk } from '../types.js';

const router = Router();
const isStaff = requireRoles('admin', 'staff', 'franchise-owner');
const canChangeCatalog = [requireRoles('admin', 'staff'), requirePlanFeature('network-roaming')];

type Work<T> = (ctx: TenantContext, repos: Repositories, req: Request) => Promise<T>;

/** A handler that does its work in one unit of work and answers with its result. */
function handle<T>(failure: string, work: Work<T>, created = false) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      const ctx = tenantContext(req);
      const data = await unitOfWork().run(ctx, (repos) => work(ctx, repos, req));
      res.status(created ? 201 : 200).json({ success: true, data });
    } catch (error) {
      respondToError(req, res, error, failure);
    }
  };
}

/** The member the request names, or a 404. */
async function member(ctx: TenantContext, repos: Repositories, id: string) {
  const found = await repos.members.findById(ctx, id);
  if (!found) throw new HttpError(404, `Member ${id} not found`);
  return found;
}

/** The signed-in member's id; staff have none. */
function ownMemberId(req: Request): string {
  if (!req.authUser!.memberId) throw new HttpError(403, 'Only members have loyalty points');
  return req.authUser!.memberId;
}

router.get('/me', requireAuth, handle('Your points could not be loaded', (ctx, repos, req) => memberLoyalty(ctx, repos, ownMemberId(req))));

// ---------------------------------------------------------------------------------------------------
// The perk catalog

const PERK_MISSING = 'Perk not found';
const byCost = (left: Perk, right: Perk): number => left.pointsCost - right.pointsCost || left.merchantName.localeCompare(right.merchantName);

/** Members see the perks on offer; staff see every perk. */
router.get('/perks', requireAuth, async (req: Request, res: Response) => {
  try {
    const perks = await repositories().perks.list(tenantContext(req));
    const shown = req.authUser!.role === 'member' ? perks.filter((perk) => perk.active) : perks;
    res.json({ success: true, data: shown.sort(byCost) });
  } catch (error) {
    respondToError(req, res, error, 'The perks could not be loaded');
  }
});

router.post('/perks', requireAuth, ...canChangeCatalog, handle('The perk could not be added', async (ctx, repos, req) => {
  const { active: _new, ...details } = readBody(req, perkSchema);
  const perk: Perk = { id: `PRK-${randomUUID()}`, ...details, active: true, createdAt: new Date().toISOString() };
  await repos.perks.insert(ctx, perk);
  return perk;
}, true));

/** A coupon already issued keeps the perk as it was. */
router.put('/perks/:id', requireAuth, ...canChangeCatalog, handle('The perk could not be saved', async (ctx, repos, req) => {
  const id = pathId(req);
  const { active, ...details } = readBody(req, perkSchema);
  const current = await repos.perks.findById(ctx, id);
  if (!current) throw new HttpError(404, PERK_MISSING);
  const perk: Perk = { ...current, ...details, active: active ?? current.active };
  await repos.perks.save(ctx, perk);
  return perk;
}));

router.post('/perks/:id/redeem', requireAuth, requireRoles('member'), handle('The coupon could not be issued', async (ctx, repos, req) => {
  const perk = await repos.perks.findById(ctx, pathId(req));
  if (!perk) throw new HttpError(404, PERK_MISSING);
  return redeem(ctx, repos, ownMemberId(req), perk);
}, true));

// ---------------------------------------------------------------------------------------------------
// At the desk

/** Uses a coupon once: an unknown, used, or expired code is refused. */
router.post('/coupons/check', requireAuth, requireRoles('admin', 'staff'), handle('The coupon could not be checked', async (ctx, repos, req): Promise<CouponCheck> => {
  const code = normalizedCode(readBody(req, couponCheckSchema).code);
  const coupons = await repos.perkCoupons.list(ctx);
  const coupon = coupons.find((candidate) => candidate.code === code);
  if (!coupon) throw new HttpError(404, 'No coupon has that code');
  if (coupon.usedAt !== null) throw new HttpError(409, `This coupon was used on ${coupon.usedAt.slice(0, 10)}`);
  const now = new Date().toISOString();
  if (coupon.expiresAt < now) throw new HttpError(409, `This coupon expired on ${coupon.expiresAt.slice(0, 10)}`);
  const used = { ...coupon, usedAt: now };
  await repos.perkCoupons.save(ctx, used);
  return { coupon: used, memberName: (await member(ctx, repos, coupon.memberId)).name };
}));

router.get('/members/:id', requireAuth, isStaff, handle('The member\'s points could not be loaded', async (ctx, repos, req) => {
  const id = pathId(req);
  await member(ctx, repos, id);
  return memberLoyalty(ctx, repos, id);
}));

/** An admin's correction. A member's points never go below zero. */
router.post('/members/:id/adjust', requireAuth, requireRoles('admin'), handle('The points could not be adjusted', async (ctx, repos, req) => {
  const id = pathId(req);
  const { points, note } = readBody(req, adjustmentSchema);
  await member(ctx, repos, id);
  const balance = balanceOf(await repos.loyaltyEntries.listForMember(ctx, id));
  if (balance + points < 0) throw new HttpError(409, `The member has ${balance} points, so at most ${balance} can be taken off`);
  await addEntry(ctx, repos, id, 'adjustment', points, `${note} (${req.authUser!.email})`);
  return memberLoyalty(ctx, repos, id);
}));

export default router;
