// The shape of the loyalty requests (#74, routes/loyalty.ts). See schemas.ts for the rules schemas follow.
import { z } from 'zod';
import type { PerkCategory } from '../types.js';
import { object, text } from './schemas.js';

const CATEGORIES = ['Coffee', 'Recovery', 'Retail', 'Nutrition'] as const satisfies readonly PerkCategory[];
const whole = (min: number, max: number, message: string) => z.number(message).int(message).min(min, message).max(max, message);

export const perkSchema = object({
  merchantName: text(1, 100, 'Enter the merchant\'s name'),
  category: z.enum(CATEGORIES, 'Choose a perk category'),
  offer: text(1, 200, 'Enter the offer, up to 200 characters'),
  benefit: text(0, 500, 'The details must be up to 500 characters').default(''),
  pointsCost: whole(0, 100_000, 'Enter a points cost from 0 to 100,000'),
  validDays: whole(1, 365, 'Enter how many days a coupon is good for, from 1 to 365'),
  limitPerMember: whole(1, 100, 'Enter a limit per member from 1 to 100, or none').nullable(),
  active: z.boolean('Active must be true or false').optional()
});

export const couponCheckSchema = object({
  code: text(4, 40, 'Enter the coupon code')
});

export const adjustmentSchema = object({
  points: whole(-100_000, 100_000, 'Enter points from -100,000 to 100,000').refine((points) => points !== 0, 'Enter points other than 0'),
  note: text(1, 200, 'Say why, in up to 200 characters')
});
