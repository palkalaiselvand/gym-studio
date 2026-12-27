// Loyalty points, perk coupons, and referrals (#74, Pillar 6 Epics 6.1–6.4). A member's points are the sum of their
// ledger entries: earned at check-in (once a day) and when a referral converts, spent on perk coupons, and adjusted by
// an admin. Every function here runs in the caller's unit of work.
import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from '../http/errors.js';
import type { LoyaltyActivity, LoyaltyEntry, MemberLoyalty, Perk, PerkCoupon, Referral, StudioDetails } from '../types.js';
import type { Repositories } from './persistence.js';
import type { TenantContext } from './tenancy.js';

/** Points for a check-in; one check-in a day earns them. */
export const CHECK_IN_POINTS = 10;
/** Points each side gets when a referral converts ("give 500, get 500"). */
export const REFERRAL_POINTS = 500;
/** A referred member must be activated within this many days of joining for the referral to convert. */
export const REFERRAL_WINDOW_DAYS = 30;
/** Referrals one member may make in 30 days, against reward farming (Epic 6.4 item 2). */
export const REFERRALS_PER_30_DAYS = 10;
/** The ledger entries shown with a member's loyalty. */
export const ENTRIES_SHOWN = 50;

const DAY = 86_400_000;

export const balanceOf = (entries: readonly LoyaltyEntry[]): number => entries.reduce((total, entry) => total + entry.points, 0);

/** Adds an entry to the member's ledger. */
export async function addEntry(
  ctx: TenantContext, repos: Repositories, memberId: string, activity: LoyaltyActivity, points: number, note: string, at = new Date().toISOString()
): Promise<LoyaltyEntry> {
  const entry: LoyaltyEntry = { id: `LYE-${randomUUID()}`, memberId, activity, points, at, note };
  await repos.loyaltyEntries.insert(ctx, entry);
  return entry;
}

/** Points for a check-in at `at`, unless the member already earned them that (UTC) day. */
export async function awardCheckIn(ctx: TenantContext, repos: Repositories, memberId: string, at = new Date().toISOString(), label = 'Studio check-in'): Promise<void> {
  const day = at.slice(0, 10);
  const entries = await repos.loyaltyEntries.listForMember(ctx, memberId);
  if (entries.some((entry) => entry.activity === 'check-in' && entry.at.slice(0, 10) === day)) return;
  await addEntry(ctx, repos, memberId, 'check-in', CHECK_IN_POINTS, label, at);
}

/** The Monday (UTC) of the week `at` falls in, as YYYY-MM-DD. */
export function weekOf(at: string): string {
  const date = new Date(`${at.slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

/**
 * Weeks in a row with a check-in (Epic 6.1 item 1). A streak that reaches last week still counts this week, but is
 * at risk until the member checks in.
 */
export function streakOf(entries: readonly LoyaltyEntry[], now: Date): { streakWeeks: number; streakAtRisk: boolean } {
  const weeks = new Set(entries.filter((entry) => entry.activity === 'check-in').map((entry) => weekOf(entry.at)));
  const thisWeek = weekOf(now.toISOString());
  const before = (week: string) => weekOf(new Date(new Date(`${week}T00:00:00Z`).getTime() - DAY).toISOString());
  let week = weeks.has(thisWeek) ? thisWeek : before(thisWeek);
  let streakWeeks = 0;
  while (weeks.has(week)) {
    streakWeeks += 1;
    week = before(week);
  }
  return { streakWeeks, streakAtRisk: streakWeeks > 0 && !weeks.has(thisWeek) };
}

/** Letters and digits that cannot be read as one another. */
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A random code of `length` easily read characters. */
export function readableCode(length: number): string {
  return [...randomBytes(length)].map((byte) => CODE_LETTERS[byte % CODE_LETTERS.length]).join('');
}

/** The member's referral code, made the first time it is asked for. */
export async function referralCodeFor(ctx: TenantContext, repos: Repositories, memberId: string): Promise<string> {
  const [existing] = await repos.referralCodes.listForMember(ctx, memberId);
  if (existing) return existing.id;
  let code = `REF-${readableCode(6)}`;
  // About a billion codes: a clash is rare, and the next try is another code.
  while (await repos.referralCodes.findById(ctx, code)) code = `REF-${readableCode(6)}`;
  await repos.referralCodes.insert(ctx, { id: code, memberId, createdAt: new Date().toISOString() });
  return code;
}

/** Codes as members type them: any case, with or without spaces. */
export const normalizedCode = (code: string): string => code.replace(/\s+/g, '').toUpperCase();

export async function memberLoyalty(ctx: TenantContext, repos: Repositories, memberId: string, now = new Date()): Promise<MemberLoyalty> {
  const [entries, coupons, referrals, referralCode] = await Promise.all([
    repos.loyaltyEntries.listForMember(ctx, memberId), repos.perkCoupons.listForMember(ctx, memberId), repos.referrals.list(ctx),
    referralCodeFor(ctx, repos, memberId)
  ]);
  const made = referrals.filter((referral) => referral.referrerId === memberId);
  return {
    memberId,
    points: balanceOf(entries),
    ...streakOf(entries, now),
    referralCode,
    referralsConverted: made.filter((referral) => referral.status === 'converted').length,
    referralsPending: made.filter((referral) => referral.status === 'pending').length,
    entries: entries.sort((left, right) => right.at.localeCompare(left.at)).slice(0, ENTRIES_SHOWN),
    coupons: coupons.sort((left, right) => right.issuedAt.localeCompare(left.issuedAt))
  };
}

/** The referrer behind a code a new member gave, after the checks against reward farming. */
export async function referrerFor(
  ctx: TenantContext, repos: Repositories, code: string, joining: { email: string; phone: string }, now = new Date()
): Promise<string> {
  const record = await repos.referralCodes.findById(ctx, normalizedCode(code));
  const referrer = record && await repos.members.findById(ctx, record.memberId);
  if (!referrer || referrer.membership.status !== 'active') throw new HttpError(400, 'That referral code is not valid');
  const digits = (phone: string) => phone.replace(/\D/g, '');
  if (referrer.email.toLowerCase() === joining.email || (digits(joining.phone).length >= 7 && digits(referrer.phone) === digits(joining.phone))) {
    throw new HttpError(400, 'A member cannot refer themselves');
  }
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const recent = (await repos.referrals.list(ctx)).filter((referral) => referral.referrerId === referrer.id && referral.createdAt >= since);
  if (recent.length >= REFERRALS_PER_30_DAYS) throw new HttpError(400, 'That referral code cannot be used right now');
  return referrer.id;
}

export function newReferral(referrerId: string, referredId: string, createdAt = new Date().toISOString()): Referral {
  return { id: `RFL-${randomUUID()}`, referrerId, referredId, status: 'pending', createdAt };
}

/**
 * When a member's membership is first activated: their pending referral converts, and both members get points, if
 * they joined within the window; otherwise it expires.
 */
export async function settleReferral(ctx: TenantContext, repos: Repositories, memberId: string, now = new Date()): Promise<void> {
  const referral = (await repos.referrals.list(ctx)).find((candidate) => candidate.referredId === memberId && candidate.status === 'pending');
  if (!referral) return;
  if (now.getTime() - new Date(referral.createdAt).getTime() > REFERRAL_WINDOW_DAYS * DAY) {
    await repos.referrals.save(ctx, { ...referral, status: 'expired' });
    return;
  }
  const at = now.toISOString();
  await repos.referrals.save(ctx, { ...referral, status: 'converted', convertedAt: at });
  await addEntry(ctx, repos, referral.referrerId, 'referral', REFERRAL_POINTS, 'A member you referred joined', at);
  await addEntry(ctx, repos, memberId, 'referral', REFERRAL_POINTS, 'Welcome points for joining with a referral', at);
}

/** Buys a coupon for the perk with the member's points. */
export async function redeem(ctx: TenantContext, repos: Repositories, memberId: string, perk: Perk, now = new Date()): Promise<PerkCoupon> {
  if (!perk.active) throw new HttpError(409, 'This perk is no longer offered');
  const [entries, coupons] = await Promise.all([repos.loyaltyEntries.listForMember(ctx, memberId), repos.perkCoupons.listForMember(ctx, memberId)]);
  if (perk.limitPerMember !== null && coupons.filter((coupon) => coupon.perkId === perk.id).length >= perk.limitPerMember) {
    throw new HttpError(409, 'You have taken this perk as many times as it allows');
  }
  const points = balanceOf(entries);
  if (points < perk.pointsCost) throw new HttpError(409, `This perk takes ${perk.pointsCost} points, and you have ${points}`);
  const coupon: PerkCoupon = {
    id: `CPN-${randomUUID()}`, memberId, perkId: perk.id, merchantName: perk.merchantName, offer: perk.offer, pointsCost: perk.pointsCost,
    code: readableCode(10), issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + perk.validDays * DAY).toISOString(), usedAt: null
  };
  await repos.perkCoupons.insert(ctx, coupon);
  await addEntry(ctx, repos, memberId, 'redemption', -perk.pointsCost, `${perk.merchantName}: ${perk.offer}`, coupon.issuedAt);
  return coupon;
}

/** Everything of the member's loyalty, before the member goes. Their referrals of others go too. */
export async function deleteMemberLoyalty(ctx: TenantContext, repos: Repositories, memberId: string): Promise<void> {
  await repos.loyaltyEntries.deleteForMember(ctx, memberId);
  await repos.perkCoupons.deleteForMember(ctx, memberId);
  await repos.referralCodes.deleteForMember(ctx, memberId);
  for (const referral of await repos.referrals.list(ctx)) {
    if (referral.referrerId === memberId || referral.referredId === memberId) await repos.referrals.delete(ctx, referral.id);
  }
}

/** A perk as a seed file lists it, in database/seeds/{set}/studio.json under "perks". */
export type SeedPerk = Omit<Perk, 'active' | 'createdAt'>;

/** The studio of a seed file: the studio record, with its perks for the catalog. */
export type StudioSeed = StudioDetails & { perks?: SeedPerk[] };

export const seededPerk = (perk: SeedPerk, createdAt: string): Perk => ({ ...perk, active: true, createdAt });
