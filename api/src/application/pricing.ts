// Membership pricing and the waiver, per studio. Gym Studio is sold in India only: prices are whole rupees a month
// with GST included, and a studio that has a GSTIN shows the GST part of each price (gym and fitness services carry
// 18% GST). A studio that is not registered for GST shows no GST. No payment is taken (Phase 7).
import type { EnrollmentPlan, GstBreakup, MembershipPlan, MembershipPricing, MembershipPricingUpdate, MembershipTier, StudioWaiver } from '../types.js';
import type { Repositories, StoredWaiver } from './persistence.js';
import type { TenantContext } from './tenancy.js';

/** The GST percent on gym and fitness centre services. */
export const GST_RATE = 18;

/** The tiers in order, cheapest first. A studio can rename and reprice them, but not add or remove one. */
export const TIER_ORDER: readonly MembershipTier[] = ['Basic', 'Silver', 'Gold', 'Platinum', 'VIP'];

/** What a new studio offers until its admin changes it: typical Indian studio prices, GST included. */
export const DEFAULT_PLANS: readonly MembershipPlan[] = [
  { id: 'Basic', name: 'Basic', monthlyPrice: 999, offered: true, description: 'Essential gym floor access for independent training.', perks: ['Gym floor access', 'Locker room and showers', 'Workout tracking app'] },
  { id: 'Silver', name: 'Silver', monthlyPrice: 1499, offered: true, description: 'Floor access plus group classes on weekends.', perks: ['All open-hours gym access', 'Weekend group classes', 'Initial fitness assessment'] },
  { id: 'Gold', name: 'Gold', monthlyPrice: 1999, offered: true, description: 'Full studio access with unlimited group classes.', perks: ['All-hours studio access', 'Unlimited group classes', 'Steam room access', 'Quarterly trainer consultation'] },
  { id: 'Platinum', name: 'Platinum', monthlyPrice: 2999, offered: true, description: 'All-day access with recovery and personal training.', perks: ['Early-morning to late-night access', 'Steam and ice bath', 'Two personal training sessions a month', 'Priority class booking', 'Two guest passes a month'] },
  { id: 'VIP', name: 'VIP', monthlyPrice: 4999, offered: true, description: 'All-inclusive access with private coaching and wellness services.', perks: ['All-inclusive access', 'Private locker and towel service', 'Weekly personal training', 'Nutrition coaching', 'Unlimited guest passes'] }
];

export const DEFAULT_WAIVER: Omit<StudioWaiver, 'legalReviewRequired'> = {
  version: 'demo-v1',
  text: 'I understand that exercise involves physical exertion and inherent risks. I will use equipment responsibly, follow studio safety instructions, and stop exercising if I experience concerning symptoms. I understand this sample waiver has not been reviewed by legal counsel and is not a substitute for an agreement reviewed under Indian law.',
  updatedAt: null
};

/** The default price of a tier, for a scheduled plan change saved before studios set their own prices. */
export function defaultTierPrice(tier: MembershipTier): number {
  return DEFAULT_PLANS.find(({ id }) => id === tier)!.monthlyPrice;
}

/** The studio's tiers and GSTIN, with the defaults for what it never set. */
export async function pricingOf(ctx: TenantContext, repos: Repositories): Promise<MembershipPricing> {
  const stored = await repos.settings.getMembershipPricing(ctx);
  const plans = TIER_ORDER.map((tier) => stored?.plans.find(({ id }) => id === tier) ?? DEFAULT_PLANS.find(({ id }) => id === tier)!);
  return { plans, gstin: stored?.gstin ?? null, gstRate: GST_RATE };
}

/** Puts the tiers in tier order; the schema has already checked that each appears once. */
export function orderedPricing(update: MembershipPricingUpdate): MembershipPricingUpdate {
  return { plans: TIER_ORDER.map((tier) => update.plans.find(({ id }) => id === tier)!), gstin: update.gstin };
}

/** The GST part of a GST-inclusive price, rounded to paise; null when the studio has no GSTIN. */
export function gstBreakup(price: number, gstin: string | null): GstBreakup | null {
  if (!gstin) return null;
  return { rate: GST_RATE, amount: Math.round((price * GST_RATE / (100 + GST_RATE)) * 100) / 100, gstin };
}

/** The plans the public join page lists: the offered ones, each with its GST. */
export function enrollmentPlans(pricing: MembershipPricing): EnrollmentPlan[] {
  return pricing.plans
    .filter(({ offered }) => offered)
    .map(({ id, name, monthlyPrice, description, perks }) => ({ id, name, monthlyPrice, description, perks, gst: gstBreakup(monthlyPrice, pricing.gstin) }));
}

export async function waiverOf(ctx: TenantContext, repos: Repositories): Promise<StudioWaiver> {
  const stored = await repos.settings.getWaiver(ctx);
  // The sample text needs a lawyer's review before a studio uses it; a studio's own text is its own to review.
  return stored ? { ...stored, legalReviewRequired: false } : { ...DEFAULT_WAIVER, legalReviewRequired: true };
}

/** The next version after `current`: studio-v1, studio-v2, and so on. */
export function nextWaiverVersion(current: string): string {
  const match = /^studio-v(\d+)$/.exec(current);
  return `studio-v${match ? Number(match[1]) + 1 : 1}`;
}

export function newWaiver(current: StudioWaiver, text: string, now: string): StoredWaiver {
  return { version: nextWaiverVersion(current.version), text, updatedAt: now };
}
