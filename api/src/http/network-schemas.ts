// The shape of the network requests (#75, routes/network.ts). See schemas.ts for the rules schemas follow.
import { z } from 'zod';
import type { MembershipTier } from '../types.js';
import { object, text } from './schemas.js';

const TIERS = ['Basic', 'Silver', 'Gold', 'Platinum', 'VIP'] as const satisfies readonly MembershipTier[];
const recordId = (message: string) => text(1, 100, message);

export const termsSchema = z.object({
  monthlyFreeVisits: z.number('Enter from 0 to 100 free visits a month, or none for no limit').int('Enter from 0 to 100 free visits a month, or none for no limit')
    .min(0, 'Enter from 0 to 100 free visits a month, or none for no limit').max(100, 'Enter from 0 to 100 free visits a month, or none for no limit').nullable(),
  overQuotaFeeCents: z.number('Enter a fee from 0 to 100000, or none').int('Enter a fee from 0 to 100000, or none')
    .min(0, 'Enter a fee from 0 to 100000, or none').max(100_000, 'Enter a fee from 0 to 100000, or none').nullable(),
  tiers: z.array(z.enum(TIERS, 'Choose tiers from Basic, Silver, Gold, Platinum, and VIP'), 'Choose tiers from Basic, Silver, Gold, Platinum, and VIP')
    .max(TIERS.length, 'Choose tiers from Basic, Silver, Gold, Platinum, and VIP')
    .transform((tiers) => TIERS.filter((tier) => tiers.includes(tier)))
}, 'Send the terms as an object');

/** POST /api/network/partners/:id/waiver: the member signs with their own name, for the version they read. */
export const partnerWaiverSchema = object({
  signerName: z.string('Type your full name to accept the waiver').trim().min(1, 'Type your full name to accept the waiver').max(100, 'Type your full name to accept the waiver'),
  version: text(1, 100, 'Read the waiver, then accept it')
});

export const ruleSchema = object({
  ...termsSchema.shape,
  fromLocationId: recordId('Choose the members\' home location').optional(),
  toLocationId: recordId('Choose the location they visit').optional(),
  active: z.boolean('Active must be true or false').optional()
});

export const homeSchema = object({ locationId: recordId('Choose one of the studio\'s locations') });

export const ledgerQuery = object({
  month: z.string('Choose a month').regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month').optional()
});

export const proposalSchema = object({
  partnerSlug: z.string('Enter the other studio\'s web address name').trim().toLowerCase().min(1, 'Enter the other studio\'s web address name')
    .max(63, 'Enter the other studio\'s web address name'),
  terms: termsSchema
});

export const termsBody = object({ terms: termsSchema });
