// The shape of every request body and query, checked at the route edge (readBody and readQuery in request.ts).
// - Unknown fields are dropped, so only the fields listed here reach a record.
// - Each field carries the message the client reads. The first problem is reported, in the order listed.
// - Rules that depend on stored records (a tier above the current one, a free spot) stay in the routes.
import { z } from 'zod';
import { isCalendarDate } from '../membership.js';
import { DEFAULT_TIME_ZONE } from '../application/studio.js';
import { TENANT_ID_PATTERN } from '../application/tenancy.js';
import type { DemoTemplateId, InviteRole, MembershipInfo, MembershipTier, PlanCode, PlanFeature, PlatformAuditAction, PlatformRole, SetupStep, StudioDetails } from '../types.js';
import { COUNTRIES } from '../branding.js';

const TIERS = ['Basic', 'Silver', 'Gold', 'Platinum', 'VIP'] as const satisfies readonly MembershipTier[];
const STATUSES = ['active', 'pending', 'expired', 'suspended', 'cancelled', 'frozen'] as const satisfies ReadonlyArray<MembershipInfo['status']>;
const PAYMENT_STATUSES = ['paid', 'pending', 'overdue'] as const satisfies ReadonlyArray<MembershipInfo['paymentStatus']>;
const STAFF_ROLES = ['staff', 'franchise-owner'] as const;
const INDIA_ONLY = 'Gym Studio is available for studios in India only';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Text of `min` to `max` characters after trimming. */
export const text = (min: number, max: number, message: string) => z.string(message).trim().min(min, message).max(max, message);
export const date = (message: string) => z.string(message).refine(isCalendarDate, message);
export const object = <Shape extends z.ZodRawShape>(shape: Shape) => z.object(shape, 'Send the request as a JSON object');

/** POST /api/studio/domains (#78); the domain itself is checked when it is added. */
export const studioDomainSchema = object({
  domain: z.string('Enter a domain name, such as members.yourstudio.in').trim().min(1, 'Enter a domain name, such as members.yourstudio.in').max(253, 'A domain name has at most 253 characters')
});

const today = (): string => new Date().toISOString().slice(0, 10);

const email = text(3, 254, 'Enter a valid email address').regex(EMAIL, 'Enter a valid email address');
const phone = text(7, 30, 'Enter a valid phone number');
const memberName = text(2, 100, 'Enter a name between 2 and 100 characters');
const password = (message: string) => z.string(message).min(12, message).max(128, message);

// ---------------------------------------------------------------------------------------------------
// Accounts and access

export const loginSchema = object({
  email: text(1, 254, 'Enter your email and password').toLowerCase(),
  password: z.string('Enter your email and password').min(1, 'Enter your email and password').max(128, 'Enter your email and password')
});

/** Null: all of the studio's locations. */
const locationAssignment = z.array(z.string('Choose locations by id').max(80, 'Choose locations by id'), 'Locations must be a list or null')
  .max(200, 'Choose up to 200 locations').nullable();

export const createAccountSchema = object({
  email: email.toLowerCase(),
  password: password('Password must contain 12 to 128 characters'),
  role: z.enum(STAFF_ROLES, 'New accounts must have the staff or franchise-owner role'),
  locationIds: locationAssignment.optional()
});

export const updateAccountSchema = object({
  active: z.boolean('Active must be a boolean').optional(),
  role: z.enum(STAFF_ROLES, 'Role must be staff or franchise-owner').optional(),
  password: password('Password must contain 12 to 128 characters').optional(),
  locationIds: locationAssignment.optional()
});

export const verifyPassSchema = object({
  token: z.string('A valid access token is required').max(2048, 'A valid access token is required'),
  locationId: text(1, 100, 'Choose one of the studio\'s locations').optional()
});

// ---------------------------------------------------------------------------------------------------
// Enrollment

const PARQ_MESSAGE = 'Complete every health screening question';
const SIGNER_MESSAGE = 'Type the member’s full name to sign the contract';
const GUARDIAN_MESSAGE = 'A parent or guardian must provide their name and typed co-signature';
const CONSENT_MESSAGE = 'Accept the waiver and membership contract to continue';
const START_MESSAGE = 'Select today or a future membership start date';
const BIRTH_MESSAGE = 'Enter a valid date of birth';
const answer = z.boolean(PARQ_MESSAGE);

export function ageOn(dateOfBirth: string, on: string): number {
  const years = Number(on.slice(0, 4)) - Number(dateOfBirth.slice(0, 4));
  return on.slice(5) < dateOfBirth.slice(5) ? years - 1 : years;
}

const sameName = (left: string, right: string): boolean => left.toLocaleLowerCase() === right.toLocaleLowerCase();

export const enrollmentSchema = object({
  name: memberName,
  email: email.toLowerCase(),
  phone,
  password: password('Choose a password between 12 and 128 characters'),
  planId: z.enum(TIERS, 'Select a valid membership plan'),
  startDate: date(START_MESSAGE).refine((value) => value >= today(), START_MESSAGE),
  dateOfBirth: date(BIRTH_MESSAGE).refine((value) => value < today() && ageOn(value, today()) <= 120, BIRTH_MESSAGE),
  parqResponses: z.object({
    heartCondition: answer, chestPain: answer, medicalAdvice: answer, boneOrJointCondition: answer
  }, PARQ_MESSAGE),
  waiverAccepted: z.literal(true, CONSENT_MESSAGE),
  contractAccepted: z.literal(true, CONSENT_MESSAGE),
  signerName: z.string(SIGNER_MESSAGE).trim(),
  channel: z.enum(['WEB', 'MOBILE_APP', 'KIOSK', 'SALES_REP', 'AGGREGATOR_HANDOFF'], 'Select a supported enrollment channel').default('WEB'),
  guardianName: text(0, 100, GUARDIAN_MESSAGE).default(''),
  guardianSignature: text(0, 100, GUARDIAN_MESSAGE).default(''),
  referralCode: text(0, 40, 'That referral code is not valid').default(''),
  waiverVersion: text(1, 40, 'The waiver version is not valid').optional(),
  contactPreferences: object({ tips: z.boolean('Tips must be true or false'), sms: z.boolean('Text messages must be true or false') }).optional()
}).superRefine((enrollment, context) => {
  if (!sameName(enrollment.signerName, enrollment.name)) {
    context.addIssue({ code: 'custom', path: ['signerName'], message: SIGNER_MESSAGE });
  }
  if (ageOn(enrollment.dateOfBirth, today()) < 18 &&
    (enrollment.guardianName.length < 2 || !sameName(enrollment.guardianSignature, enrollment.guardianName))) {
    context.addIssue({ code: 'custom', path: ['guardianSignature'], message: GUARDIAN_MESSAGE });
  }
});

// ---------------------------------------------------------------------------------------------------
// Members

const filter = <const Values extends readonly string[]>(values: Values, message: string) => z.enum(['ALL', ...values], message).default('ALL');

export const memberListQuery = object({
  search: text(0, 200, 'Search with up to 200 characters').default(''),
  tier: filter(TIERS, 'Filter by a membership tier, or ALL'),
  status: filter(STATUSES, 'Filter by a membership status, or ALL'),
  payment: filter(PAYMENT_STATUSES, 'Filter by a payment status, or ALL')
});

const emergencyContact = z.object({
  name: text(0, 100, 'The emergency contact name must be up to 100 characters').optional(),
  phone: text(0, 30, 'The emergency contact phone must be up to 30 characters').optional(),
  relation: text(0, 50, 'The emergency contact relation must be up to 50 characters').optional()
}, 'Enter the emergency contact as a name, phone, and relation');

const FREEZE_HISTORY_MESSAGE = 'Each past pause needs a start date, an end date, and a reason';

/** What staff may change in the member editor. Everything else on a member record is written by its own route. */
export const memberEditSchema = object({
  name: memberName.optional(),
  /** Only the email the member already has is accepted. */
  email: z.string('Enter a valid email address').optional(),
  phone: phone.optional(),
  emergencyContact: emergencyContact.optional(),
  membership: z.object({
    tier: z.enum(TIERS, 'Choose a valid membership tier').optional(),
    status: z.enum(STATUSES, 'Choose a valid membership status').optional(),
    startDate: date('The membership start date must be a valid calendar date').optional(),
    endDate: date('The membership end date must be a valid calendar date').optional(),
    pricePerMonth: z.number('The monthly price must be a number, 0 or more').min(0, 'The monthly price must be a number, 0 or more').optional(),
    paymentStatus: z.enum(PAYMENT_STATUSES, 'Choose a valid payment status').optional(),
    perks: z.array(text(1, 200, 'Each perk must be 1 to 200 characters'), 'Send the perks as a list')
      .max(50, 'A membership can list up to 50 perks').optional(),
    notes: text(0, 2000, 'Notes must be 2000 characters or fewer').optional(),
    freezeHistory: z.array(z.object({
      startDate: date(FREEZE_HISTORY_MESSAGE),
      endDate: date(FREEZE_HISTORY_MESSAGE),
      reason: z.enum(['travel', 'medical', 'military', 'other', 'retention'], FREEZE_HISTORY_MESSAGE),
      resumedAt: z.iso.datetime(FREEZE_HISTORY_MESSAGE).optional()
    }, FREEZE_HISTORY_MESSAGE), FREEZE_HISTORY_MESSAGE).max(100, 'A membership can list up to 100 past pauses').optional()
  }, 'Send the membership as an object').optional()
});

/** What members may change themselves. A phone that is not text keeps the stored one. */
const choice = (name: string) => z.boolean(`${name} must be true or false`);
export const selfServiceEditSchema = object({
  phone: z.preprocess((value) => typeof value === 'string' ? value : undefined, phone.optional()),
  emergencyContact: emergencyContact.optional(),
  contactPreferences: object({ reminders: choice('Reminders'), tips: choice('Tips'), sms: choice('Text messages') }).optional()
});

export const duplicateReviewSchema = object({
  status: z.enum(['reviewed', 'review_required'], 'Duplicate review status must be reviewed or review_required')
});

const FREEZE_DATE_MESSAGE = 'Freeze dates must be valid calendar dates';
const freezeEnd = z.string({
  error: (issue) => issue.input === undefined ? 'Enter valid freeze start and resume dates' : FREEZE_DATE_MESSAGE
}).refine(isCalendarDate, FREEZE_DATE_MESSAGE);

export const freezeSchema = object({
  startDate: date(FREEZE_DATE_MESSAGE).optional(),
  endDate: freezeEnd,
  reason: z.enum(['travel', 'medical', 'military', 'other'], 'Choose travel, medical, military, or other as the freeze reason')
});

export const upgradeSchema = object({ tier: z.enum(TIERS, 'A valid membership tier is required for an upgrade') });
export const downgradeSchema = object({ tier: z.enum(TIERS, 'A valid membership tier is required for a downgrade') });

const OFFER_MESSAGE = 'Choose a retention offer or decline the offer before cancelling';
export const cancelSchema = object({
  reason: z.enum(['price', 'relocation', 'injury', 'dissatisfaction', 'competitor', 'other'], 'Choose a cancellation reason'),
  retentionOffer: z.enum(['pause', 'downgrade', 'declined'], OFFER_MESSAGE),
  /** Used by the downgrade offer, which answers 409 without a valid tier. */
  offerTier: z.enum(TIERS).optional().catch(undefined)
});

export const activateSchema = object({
  offlinePaymentConfirmed: z.literal(true, 'Confirm that payment was collected outside this system before activation')
});

const MONTHS_MESSAGE = 'Renewal duration must be between 1 and 12 months';
export const renewSchema = object({
  offlinePaymentConfirmed: z.literal(true, 'Confirm that payment was collected outside this system before renewal'),
  months: z.int(MONTHS_MESSAGE).min(1, MONTHS_MESSAGE).max(12, MONTHS_MESSAGE)
});

export const checkInSchema = object({
  activity: text(0, 100, 'The activity must be up to 100 characters').default('')
});

// ---------------------------------------------------------------------------------------------------
// Classes and orientations

export const classListQuery = object({
  // The database cannot look up a null character.
  category: text(0, 50, 'Filter by one class category').regex(/^[^\0]*$/, 'Filter by one class category').default('')
});

/** Shown for a preferred time that is missing, not a time, or past (the route checks the last on the studio's clock). */
export const PREFERRED_MESSAGE = 'Choose a future preferred date and time';
const clockTime = (message: string) => z.string(message).regex(/^([01]\d|2[0-3]):[0-5]\d$/, message);
const orientationNotes = text(0, 300, 'Notes must be 300 characters or fewer').default('');

export const orientationSchema = object({
  preferredDate: date(PREFERRED_MESSAGE),
  preferredTime: clockTime(PREFERRED_MESSAGE),
  notes: orientationNotes
});

/** Shown for a slot time that is missing, not a time, or past (checked against the slot location's clock). */
export const SLOT_TIME_MESSAGE = 'Choose a future date and time for the orientation';

export const orientationSlotSchema = object({
  date: date(SLOT_TIME_MESSAGE),
  time: clockTime(SLOT_TIME_MESSAGE),
  durationMinutes: z.number('The length must be 15 to 180 minutes').int('The length must be 15 to 180 minutes').min(15, 'The length must be 15 to 180 minutes').max(180, 'The length must be 15 to 180 minutes'),
  trainerName: z.string('Enter the trainer\'s name').trim().min(1, 'Enter the trainer\'s name').max(100, 'The trainer\'s name must be up to 100 characters'),
  locationId: z.string('Choose one of the studio\'s locations').max(100, 'Choose one of the studio\'s locations').optional(),
  notes: orientationNotes
});

export const orientationBookingSchema = object({ notes: orientationNotes });

export const orientationStatusSchema = object({
  status: z.enum(['confirmed', 'declined'], 'Status must be confirmed or declined')
});

// ---------------------------------------------------------------------------------------------------
// Facility

/** Required text, with one message when it is missing and another when it is too long. */
const required = (max: number, missing: string, field: string) =>
  z.string(missing).trim().min(1, missing).max(max, `The ${field} must be up to ${max} characters`);
const severity = z.enum(['P1', 'P2', 'P3']).catch('P2');
const reporterName = text(0, 100, 'The reporter name must be up to 100 characters').default('');
const PHOTOS_MESSAGE = 'Photos must be a list of up to 10 web addresses';
const photoUrls = z.array(text(1, 2048, PHOTOS_MESSAGE).regex(/^https?:\/\//i, PHOTOS_MESSAGE), PHOTOS_MESSAGE).max(10, PHOTOS_MESSAGE).default([]);
const eta = text(0, 100, 'The expected time must be up to 100 characters').nullable().optional();

const TICKET_MESSAGE = 'assetId, issueType, and description are required';
export const ticketSchema = object({
  assetId: required(100, TICKET_MESSAGE, 'asset id'),
  issueType: required(100, TICKET_MESSAGE, 'issue type'),
  description: required(2000, TICKET_MESSAGE, 'description'),
  reporterName,
  reporterType: z.enum(['member', 'staff']).catch('staff'),
  severity,
  photoUrls,
  eta
});

const REPORT_MESSAGE = 'issueType and description are required';
export const assetReportSchema = object({
  issueType: required(100, REPORT_MESSAGE, 'issue type'),
  description: required(2000, REPORT_MESSAGE, 'description'),
  reporterName,
  severity,
  photoUrls
});

export const ticketStatusSchema = object({
  /** An unknown status reopens the ticket. */
  status: z.enum(['Open', 'Assigned', 'In Progress', 'Resolved', 'Closed']).catch('Open'),
  eta
});

// ---------------------------------------------------------------------------------------------------
// The studio record. Its problems are reported with the field's path (messageWithPath), so no messages here.
// Entries of its lists keep fields not listed, because they are stored and compared as a whole.
// Classes are not part of it: staff change them through /api/schedule.

const short = z.string().max(300);
const long = z.string().max(5000);
const amount = z.number().min(0);
const list = <Shape extends z.ZodRawShape>(shape: Shape) => z.array(z.looseObject(shape)).max(200);

export const studioSchema = z.object({
  name: short.trim().min(1),
  tagline: short,
  description: long,
  address: short,
  cityStateZip: short,
  phone: short,
  email: short,
  website: short.regex(/^(https?:\/\/.*)?$/i, 'must be a web address that starts with http:// or https://'),
  hours: z.object({ weekdays: short, saturday: short, sunday: short }),
  amenities: list({ name: short, description: long, icon: short, highlight: z.boolean().optional() }),
  trainers: list({ id: short, name: short, specialty: short, experience: short, bio: long, avatar: z.string().max(2048) }),
  recoverySuites: list({
    id: short, name: short, description: long, duration: short, capacity: amount, price: amount, availability: short,
    tier: z.enum(['Silver', 'Gold', 'Platinum', 'VIP'])
  }),
  ptPackages: list({ id: short, name: short, sessions: amount, price: amount, description: long, expiresIn: short }),
  announcements: list({ id: short, title: short, date: short, content: long, tag: z.enum(['Facility', 'Event', 'Holiday', 'New Class']) }),
  rules: z.array(z.string().max(1000)).max(200),
  partnerGyms: list({
    id: short, name: short, city: short, distanceMiles: amount, status: z.enum(['Active', 'Pilot', 'Testing']),
    reciprocityRate: short, guestAccessPerMonth: amount, accessHours: short
  }),
}, 'Send the request as a JSON object').partial() satisfies z.ZodType<Partial<StudioDetails>>;

// ---------------------------------------------------------------------------------------------------
// The platform console

export const passwordChangeSchema = object({
  currentPassword: z.string('Enter your current password').min(1, 'Enter your current password').max(128, 'Enter your current password'),
  newPassword: password('The new password must contain 12 to 128 characters')
}).refine(({ currentPassword, newPassword }) => newPassword !== currentPassword, 'The new password must differ from the current one');

const platformRole = z.enum(['platform-admin', 'platform-sales'] as const satisfies readonly PlatformRole[], 'Role must be platform-admin or platform-sales');

export const platformUserSchema = object({ email: email.toLowerCase(), role: platformRole });
export const platformUserRoleSchema = object({ role: platformRole });

const AUDIT_ACTIONS = [
  'session.signed-in', 'platform-user.listed', 'platform-user.created', 'platform-user.enabled', 'platform-user.disabled',
  'platform-user.role-changed', 'platform-user.password-reset', 'platform-user.password-changed', 'audit.viewed',
  'plan.listed', 'plan.updated', 'tenant.listed', 'tenant.viewed', 'tenant.created', 'tenant.plan-changed',
  'tenant.limits-changed', 'tenant.suspended', 'tenant.reactivated', 'tenant.offboarded', 'tenant.deleted',
  'demo.created', 'demo.reset', 'demo.deleted'
] as const satisfies readonly PlatformAuditAction[];

const LIMIT_MESSAGE = 'The limit must be a whole number from 1 to 200';
export const auditQuery = object({
  tenantId: z.string('Filter by one tenant id').regex(TENANT_ID_PATTERN, 'Filter by one tenant id').toLowerCase().optional(),
  action: z.enum(AUDIT_ACTIONS, 'Filter by a known action').optional(),
  limit: z.string(LIMIT_MESSAGE).regex(/^\d{1,3}$/, LIMIT_MESSAGE).transform(Number)
    .refine((limit) => limit >= 1 && limit <= 200, LIMIT_MESSAGE).default(50),
  before: z.uuid('Continue from the id of an audit event').optional()
});

const COUNT_MESSAGE = 'Each limit must be a whole number from 1 to 1,000,000';
const count = z.int(COUNT_MESSAGE).min(1, COUNT_MESSAGE).max(1_000_000, COUNT_MESSAGE);
const FEATURES_MESSAGE = 'List each plan feature once, by its name';
const FEATURES = [
  'member-directory', 'class-booking', 'facility-ops', 'brand-customization', 'network-roaming', 'advanced-admin', 'support-portal'
] as const satisfies readonly PlanFeature[];

export const planSchema = object({
  maxLocations: count,
  includedSeats: count,
  maxActiveMembers: count,
  features: z.array(z.enum(FEATURES, FEATURES_MESSAGE), FEATURES_MESSAGE)
    .refine((features) => new Set(features).size === features.length, FEATURES_MESSAGE)
});

export const tenantPlanSchema = object({
  planCode: z.enum(['STARTER', 'GROWTH', 'ENTERPRISE'] as const satisfies readonly PlanCode[], 'Choose the STARTER, GROWTH, or ENTERPRISE plan')
});

/** All three are required, so that leaving one out cannot remove an override unnoticed. */
const OVERRIDE_MESSAGE = 'Give each limit as a whole number from 1 to 1,000,000, or null for the limit of the plan';
const override = z.int(OVERRIDE_MESSAGE).min(1, OVERRIDE_MESSAGE).max(1_000_000, OVERRIDE_MESSAGE).nullable();
export const planOverridesSchema = object({ maxSeats: override, maxLocations: override, maxActiveMembers: override });

// ---------------------------------------------------------------------------------------------------
// Locations

const TIME_ZONE_MESSAGE = 'Enter a time zone by its IANA name, such as Asia/Kolkata';

/** Intl also accepts offsets, abbreviations, and any letter case; only the names the database lists as Area/Place, and UTC, are stored. */
function isTimeZone(value: string): boolean {
  if (!/^(UTC|[A-Z]\w+(\/[A-Z][\w+-]*)+)$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const line = (label: string) => z.string(`Enter the ${label} as text`).trim().max(300, `The ${label} can have up to 300 characters`);
const locationFields = {
  timezone: z.string(TIME_ZONE_MESSAGE).refine(isTimeZone, TIME_ZONE_MESSAGE),
  address: line('address'),
  cityStateZip: line('city, state, and PIN code'),
  phone: line('phone number'),
  email: z.union([z.literal(''), email], 'Enter a valid email address'),
  hours: object({ weekdays: line('weekday hours'), saturday: line('Saturday hours'), sunday: line('Sunday hours') })
};
const locationName = text(2, 100, 'Enter a location name between 2 and 100 characters');

export const newLocationSchema = object({
  name: locationName,
  timezone: locationFields.timezone.default(DEFAULT_TIME_ZONE),
  address: locationFields.address.default(''),
  cityStateZip: locationFields.cityStateZip.default(''),
  phone: locationFields.phone.default(''),
  email: locationFields.email.default(''),
  hours: locationFields.hours.default({ weekdays: '', saturday: '', sunday: '' })
});
export const locationSchema = object({ name: locationName, ...locationFields }).partial();

// ---------------------------------------------------------------------------------------------------
// Tenant onboarding and invitations (issues #25, #26)

const SLUG_MESSAGE = 'Use 3 to 50 lower-case letters, digits, and hyphens for the address, starting and ending with a letter or digit';
/** Addresses the app itself uses, or that could pass for the vendor's own. */
const RESERVED_SLUGS = ['admin', 'api', 'app', 'platform', 'support', 'www'];
const INVITE_ROLES = ['admin', 'staff', 'franchise-owner'] as const satisfies readonly InviteRole[];

export const newTenantSchema = object({
  name: text(2, 60, 'Enter a studio name between 2 and 60 characters'),
  slug: z.string(SLUG_MESSAGE).trim().toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/, SLUG_MESSAGE)
    .refine((slug) => !RESERVED_SLUGS.includes(slug), 'That address is reserved; choose another'),
  planCode: tenantPlanSchema.shape.planCode,
  overrides: planOverridesSchema.optional(),
  location: object({
    name: locationName,
    address: locationFields.address.default(''),
    timezone: locationFields.timezone,
    countryCode: z.enum(COUNTRIES.map(({ code }) => code) as [string, ...string[]], INDIA_ONLY).default('IN')
  }),
  ownerEmail: email.toLowerCase()
});

export const staffInviteSchema = object({
  email: email.toLowerCase(),
  role: z.enum(INVITE_ROLES, 'Invite someone as admin, staff, or franchise-owner')
});

export const acceptInviteSchema = object({
  password: password('Choose a password of 12 to 128 characters')
});

// ---------------------------------------------------------------------------------------------------
// Membership pricing and the waiver (India setup)

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const GSTIN_MESSAGE = 'Enter the 15-character GSTIN, like 29ABCDE1234F1Z5, or leave it empty';
const PRICE_MESSAGE = 'Enter each monthly price in whole rupees, from 0 to 1,00,000';

const membershipPlan = object({
  id: z.enum(TIERS, 'Each plan must be one of the five tiers'),
  name: text(2, 40, 'Give each plan a name of 2 to 40 characters'),
  monthlyPrice: z.number(PRICE_MESSAGE).int(PRICE_MESSAGE).min(0, PRICE_MESSAGE).max(100_000, PRICE_MESSAGE),
  description: text(0, 200, 'Keep each plan’s description to 200 characters'),
  perks: z.array(text(1, 100, 'Keep each perk to 100 characters'), 'List each plan’s perks').max(10, 'List up to 10 perks for each plan'),
  offered: z.boolean('Say whether each plan is offered')
});

export const membershipPricingSchema = object({
  plans: z.array(membershipPlan, 'Send the five plans').length(TIERS.length, 'Send each of the five plans once')
    .refine((plans) => new Set(plans.map(({ id }) => id)).size === TIERS.length, 'Send each of the five plans once')
    .refine((plans) => plans.some(({ offered }) => offered), 'Offer at least one plan'),
  gstin: z.preprocess(
    (value) => typeof value === 'string' ? value.trim().toUpperCase() || null : value,
    z.string(GSTIN_MESSAGE).regex(GSTIN, GSTIN_MESSAGE).nullable()
  ).default(null)
});

export const waiverSchema = object({
  text: text(50, 10_000, 'Write the waiver in 50 to 10,000 characters')
});

const SETUP_STEPS = ['branding', 'plans', 'waiver', 'staff'] as const satisfies readonly SetupStep[];
export const setupProgressSchema = object({
  done: z.array(z.enum(SETUP_STEPS, 'Unknown setup step'), 'List the steps that are done').max(SETUP_STEPS.length, 'Unknown setup step')
    .transform((steps) => [...new Set(steps)]),
  dismissed: z.boolean('Dismissed must be true or false')
});

// ---------------------------------------------------------------------------------------------------
// Demo tenants (#30)

export const demoCreateSchema = object({
  templateId: z.enum(['boutique-studio', 'multi-location-chain'] as const satisfies readonly DemoTemplateId[], 'Choose a demo template from the list'),
  prospect: text(2, 60, 'Name who the demo is for in 2 to 60 characters')
});


// ---------------------------------------------------------------------------------------------------
// Online payments (Phase 7)

const KEYS_MESSAGE = 'Enter the key id, key secret, and webhook secret from your Razorpay dashboard';
export const paymentConnectSchema = object({
  keyId: z.string(KEYS_MESSAGE).trim().regex(/^rzp_(test|live)_[A-Za-z0-9]{6,40}$/, 'Enter a Razorpay key id, which starts with rzp_test_ or rzp_live_'),
  keySecret: text(8, 200, KEYS_MESSAGE),
  webhookSecret: text(8, 200, KEYS_MESSAGE)
});

const CHECKOUT_MONTHS_MESSAGE = 'Choose 1, 3, 6, or 12 months';
export const paymentCheckoutSchema = object({
  purpose: z.enum(['activation', 'renewal'], 'Choose whether the payment activates or renews the membership'),
  months: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)], CHECKOUT_MONTHS_MESSAGE).optional()
});

const CONFIRMATION_MESSAGE = 'Send the order id, payment id, and signature Razorpay returned';
const razorpayId = text(1, 100, CONFIRMATION_MESSAGE).regex(/^[A-Za-z0-9_]+$/, CONFIRMATION_MESSAGE);
export const paymentConfirmationSchema = object({
  razorpayOrderId: razorpayId,
  razorpayPaymentId: razorpayId,
  razorpaySignature: text(1, 200, CONFIRMATION_MESSAGE).regex(/^[a-f0-9]+$/, CONFIRMATION_MESSAGE)
});

export const paymentListQuery = object({
  memberId: z.string('Choose a member by id').max(100, 'Choose a member by id').optional()
});

export const autopayConfirmationSchema = object({
  razorpayPaymentId: razorpayId,
  razorpaySubscriptionId: razorpayId,
  razorpaySignature: text(1, 200, CONFIRMATION_MESSAGE).regex(/^[a-f0-9]+$/, CONFIRMATION_MESSAGE)
});

/** Staff name the member whose automatic renewal they turn off; members turn off their own. */
export const autopayStopQuery = paymentListQuery;

const REFUND_AMOUNT = 'Enter the refund in whole rupees';
export const paymentRefundSchema = object({
  amount: z.number(REFUND_AMOUNT).int(REFUND_AMOUNT).min(1, REFUND_AMOUNT).optional(),
  reason: text(3, 200, 'Give a reason for the refund, in 3 to 200 characters'),
  takeBackMonths: z.boolean('Take back months must be true or false').optional()
});
