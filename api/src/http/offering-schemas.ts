// The shape of the offerings requests (#72, routes/offerings.ts). See schemas.ts for the rules schemas follow.
import { z } from 'zod';
import type { MembershipTier } from '../types.js';
import { date, object, text } from './schemas.js';

const TIERS = ['Basic', 'Silver', 'Gold', 'Platinum', 'VIP'] as const satisfies readonly MembershipTier[];
const whole = (min: number, max: number, message: string) => z.number(message).int(message).min(min, message).max(max, message);
const recordId = (message: string) => text(1, 100, message);
const time = (message: string) => z.string(message).regex(/^([01]\d|2[0-3]):[0-5]\d$/, message);
const CAP_MESSAGE = 'Give each tier a monthly limit from 0 to 100, or none';
const cap = whole(0, 100, CAP_MESSAGE).nullable();

export const recoveryServiceSchema = object({
  locationId: recordId('Choose one of the studio\'s locations').optional(),
  name: text(1, 100, 'Enter a name of up to 100 characters'),
  description: text(0, 500, 'The description must be up to 500 characters').default(''),
  slotMinutes: z.union([z.literal(15), z.literal(30), z.literal(45), z.literal(60)], 'Slots are 15, 30, 45, or 60 minutes'),
  units: whole(1, 50, 'Enter from 1 to 50 units'),
  opensAt: time('Enter the opening time'),
  closesAt: time('Enter the closing time'),
  monthlyCaps: z.object(Object.fromEntries(TIERS.map((tier) => [tier, cap])) as Record<MembershipTier, typeof cap>, CAP_MESSAGE),
  active: z.boolean('Active must be true or false').optional()
}).refine(({ opensAt, closesAt, slotMinutes }) => {
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  return minutes(closesAt) - minutes(opensAt) >= slotMinutes;
}, 'It must be open for at least one slot');

export const slotsQuery = object({ date: date('Choose a date') });

export const bookingSchema = object({
  date: date('Choose a date'),
  startTime: time('Choose a slot')
});

export const attendanceSchema = object({
  status: z.enum(['attended', 'no-show'], 'Mark it attended or no-show')
});

export const creditGrantSchema = object({
  memberId: recordId('Choose a member'),
  credits: whole(1, 200, 'Enter from 1 to 200 credits'),
  expiresInDays: whole(1, 1095, 'Enter from 1 to 1,095 days, or none').nullable(),
  note: text(1, 200, 'Say what was sold, in up to 200 characters')
});

export const sessionSchema = object({
  memberId: recordId('Choose a member'),
  instructorId: recordId('Choose an instructor from the roster'),
  locationId: recordId('Choose one of the studio\'s locations').optional(),
  date: date('Choose a date'),
  startTime: time('Enter a start time'),
  durationMinutes: whole(15, 240, 'Enter from 15 to 240 minutes')
});

export const policySchema = object({
  cancelCutoffHours: whole(0, 72, 'Enter a cutoff from 0 to 72 hours'),
  noShowLimit: whole(1, 20, 'Enter from 1 to 20 strikes'),
  windowDays: whole(1, 365, 'Enter a window from 1 to 365 days'),
  blockDays: whole(0, 90, 'Enter a block from 0 to 90 days')
});

export const listQuery = object({ date: date('Choose a date').optional() });
