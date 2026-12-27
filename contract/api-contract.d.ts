// The API contract: every type that crosses the wire between the API (api/) and the UI (ui/). This is its only
// definition. api/src/types.ts and ui/src/types/index.ts re-export it, so import from those, not from here.
//
// It is a declaration file on purpose: types only, so it adds no runtime import, no build output, and nothing to
// measure for coverage, and it stays outside each package's rootDir. Never declare a value here. `npm run build:ui`
// checks this file itself (ui/tsconfig.contract.json); the builds of both sides check their use of it.
//
// To change the contract: edit it here, raise ApiContractVersion, and fix both sides in the same change.

/**
 * The version of this contract, as MAJOR.MINOR. Raise MINOR for an addition that existing clients can ignore (a new
 * type or optional field), and MAJOR for anything else (a removed, renamed, or newly required field, or a changed type).
 */
export type ApiContractVersion = '3.10';

export type UserRole = 'admin' | 'staff' | 'franchise-owner' | 'member';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  memberId: string | null;
  studioId: string;
  /**
   * The locations a staff or franchise-owner account works at (#76). Null means all of the tenant's locations, which
   * is always so for admins and members. Staff see and change only their locations' classes, rooms, facility assets,
   * and maintenance tickets.
   */
  locationIds: string[] | null;
}

/** What a sign-in, an accepted invitation, and GET /api/auth/me answer with. */
export interface TenantSession {
  user: AuthenticatedUser;
  csrfToken: string;
  tenantSlug: string;
  /** A suspended studio's staff can read but not change (#27); members are not affected. */
  tenantStatus: TenantStatus;
  /** A sales demo with sample data only (#34): the app shows a banner on every page. */
  isDemo: boolean;
}

export interface StaffAccount {
  id: string;
  email: string;
  role: 'staff' | 'franchise-owner';
  studioId: string;
  active: boolean;
  createdAt: string;
  /** Null: all of the tenant's locations. */
  locationIds: string[] | null;
}

/** POST /api/auth/users. Without locationIds the account works at all locations. */
export interface StaffAccountCreate {
  email: string;
  password: string;
  role: StaffAccount['role'];
  locationIds?: string[] | null;
}

/** PATCH /api/auth/users/{id}. locationIds null gives the account all locations again. */
export interface StaffAccountUpdate {
  active?: boolean;
  role?: StaffAccount['role'];
  password?: string;
  locationIds?: string[] | null;
}

export type MembershipTier = 'Basic' | 'Silver' | 'Gold' | 'Platinum' | 'VIP';

export type MembershipStatus = 'active' | 'pending' | 'expired' | 'suspended' | 'cancelled' | 'frozen';

export type PaymentStatus = 'paid' | 'pending' | 'overdue';

export type MembershipFreezeReason = 'travel' | 'medical' | 'military' | 'other' | 'retention';

export type MembershipCancellationReason =
  | 'price'
  | 'relocation'
  | 'injury'
  | 'dissatisfaction'
  | 'competitor'
  | 'other';

export interface MembershipFreezeWindow {
  startDate: string;
  endDate: string;
  reason: MembershipFreezeReason;
  resumedAt?: string;
}

/** Something the app did to a membership, such as a scheduled pause or a renewal, newest last. */
export interface MembershipActivity {
  at: string;
  text: string;
}

export interface MembershipPlanChange {
  tier: MembershipTier;
  effectiveDate: string;
  requestedAt: string;
  /** The studio's monthly price for the new tier when the change was requested; it applies from `effectiveDate`. */
  pricePerMonth?: number;
}

export interface MembershipRetentionEvent {
  requestedAt: string;
  reason: MembershipCancellationReason;
  offer: 'pause' | 'downgrade' | 'declined';
  accepted: boolean;
}

export interface EmergencyContact {
  name: string;
  phone: string;
  relation: string;
}

export interface VisitHistory {
  id: string;
  date: string;
  time: string;
  activity: string;
}

export interface MembershipInfo {
  id: string;
  tier: MembershipTier;
  status: MembershipStatus;
  startDate: string;
  endDate: string;
  pricePerMonth: number;
  paymentStatus: PaymentStatus;
  /** True while automatic monthly renewal through the studio's Razorpay account is taking payments. */
  autoRenew: boolean;
  perks: string[];
  /** The staff's own notes. The app never writes here; what it does goes to `activity`. */
  notes?: string;
  /** What the app did to the membership (the last 50 entries), newest last. */
  activity?: MembershipActivity[];
  freeze?: MembershipFreezeWindow;
  freezeHistory?: MembershipFreezeWindow[];
  pendingPlanChange?: MembershipPlanChange;
  pendingDowngradeTier?: MembershipTier | null;
  cancellation?: {
    requestedAt?: string;
    effectiveDate?: string;
    reason?: MembershipCancellationReason | string;
    status?: 'requested' | 'completed';
  };
  retentionHistory?: MembershipRetentionEvent[];
  lastOfflinePaymentConfirmation?: {
    confirmedAt: string;
    confirmedBy: string;
    renewalMonths?: number;
  };
  /** The latest payment made online through the studio's Razorpay account. */
  lastOnlinePayment?: {
    paymentId: string;
    paidAt: string;
    months: number;
    /** Whole rupees. */
    amount: number;
  };
  /** Automatic monthly renewal through the studio's Razorpay account (UPI AutoPay or a card), the latest one set up. */
  autopay?: MembershipAutopay;
}

/**
 * Razorpay's state for a membership's automatic renewal. created: the member has not finished setting it up.
 * authenticated: set up, first charge to come. active: charging each month. pending: a charge failed and Razorpay is
 * retrying it. halted: Razorpay stopped after its retries. cancelled and completed: it has ended.
 */
export type MembershipAutopayStatus = 'created' | 'authenticated' | 'active' | 'pending' | 'halted' | 'cancelled' | 'completed';

export interface MembershipAutopay {
  provider: 'razorpay';
  subscriptionId: string;
  status: MembershipAutopayStatus;
  /** Whole rupees taken each month: the plan's price when it was set up. */
  amount: number;
  requestedAt: string;
  /** The day of the first charge, in the studio's time zone; null when the first charge is taken at setup. */
  firstChargeOn: string | null;
  endedAt?: string;
}

export interface Member {
  id: string;
  name: string;
  email: string;
  phone: string;
  avatar: string;
  joinDate: string;
  emergencyContact: EmergencyContact;
  attendanceStreak: number;
  totalCheckIns: number;
  membership: MembershipInfo;
  /** The location the member belongs to, for roaming rules (#75); the main location when missing. */
  homeLocationId?: string;
  recentVisits: VisitHistory[];
  healthScreening?: {
    flagged: boolean;
    physicianClearanceRequired: boolean;
  };
  duplicateReview?: {
    status: 'unverified' | 'review_required' | 'reviewed';
    candidateMemberIds: string[];
    reviewedAt?: string;
    reviewedBy?: string;
  };
  /** What the member agreed to hear from the studio; the defaults below apply when missing. Only the member changes it. */
  contactPreferences?: ContactPreferences;
}

/** What a member agreed to hear from the studio by email and text message (#77). */
export interface ContactPreferences {
  /** Reminders about their own membership: a pause ending, the term ending. On unless the member turns them off. */
  reminders: boolean;
  /** Tips in their first month, on days 1, 7 and 30. Off unless the member opts in. */
  tips: boolean;
  /** Text messages to their phone as well as email. Off unless the member opts in. */
  sms: boolean;
  updatedAt: string;
}

export type NotificationTemplate = 'staff-invite' | 'welcome-day-1' | 'welcome-day-7' | 'welcome-day-30' | 'freeze-ending' | 'renewal-due';

/**
 * One message the studio sent or will send (#77), without its text. queued: waiting to go out. sent: the mail server
 * or SMS gateway took it. failed: it gave up after its retries. skipped: the channel was turned off before it went.
 */
export interface StudioNotification {
  id: string;
  channel: 'email' | 'sms';
  to: string;
  template: NotificationTemplate;
  subject: string | null;
  status: 'queued' | 'sent' | 'failed' | 'skipped';
  attempts: number;
  memberId: string | null;
  createdAt: string;
  sendAfter: string;
  sentAt: string | null;
  error: string | null;
}

/** GET /api/notifications (admin): whether email and SMS are set up on this server, and the latest messages. */
export interface StudioMessages {
  email: boolean;
  sms: boolean;
  messages: StudioNotification[];
}

/** A studio's own domain (#78): pending until its TXT record proves the studio controls it. */
export interface StudioDomain {
  domain: string;
  status: 'pending' | 'verified';
  /** The TXT record that proves it: its name and its value. */
  verificationName: string;
  verificationValue: string;
  createdAt: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  /** Why the last check failed, in words; null once verified or before any check. */
  lastError: string | null;
}

/** GET /api/studio/domains (admin): where the studio's app can be reached, and its own domains. */
export interface StudioAddress {
  /** The path address, which always works, such as /t/lotus. */
  path: string;
  /** https://{slug}.{platform domain}, or null when subdomains are not set up on this server. */
  subdomain: string | null;
  /** The host a studio's domain should point to (CNAME), or null when custom domains are not set up. */
  customDomainTarget: string | null;
  /** At most MAX_STUDIO_DOMAINS. */
  domains: StudioDomain[];
}

/** POST /api/studio/domains */
export interface StudioDomainRequest {
  domain: string;
}

/** GET /api/public/hosts/{host}: the studio a subdomain or verified custom domain serves. */
export interface HostStudio {
  slug: string;
}

export type OrientationRequestStatus = 'pending' | 'confirmed' | 'declined' | 'cancelled';

export interface OrientationRequest {
  id: string;
  memberId: string;
  memberName: string;
  memberEmail: string;
  preferredDate: string;
  preferredTime: string;
  notes: string;
  status: OrientationRequestStatus;
  createdAt: string;
  updatedAt: string;
  confirmedAt?: string;
  confirmedBy?: string;
  /** Set when the member booked one of the studio's orientation times; such a booking is confirmed at once. */
  slotId?: string;
  trainerName?: string;
}

/** An orientation time a trainer offers (staff publish them; a member books one). */
export interface OrientationSlot {
  id: string;
  /** The day and time at the slot's location, YYYY-MM-DD and HH:mm. */
  date: string;
  time: string;
  durationMinutes: number;
  trainerName: string;
  locationId: string;
  locationName: string;
  notes: string;
  /** Staff only: who booked it, or null while it is open. */
  booking?: { requestId: string; memberId: string; memberName: string } | null;
}

/** POST /api/orientations/slots (staff) */
export interface OrientationSlotRequest {
  date: string;
  time: string;
  durationMinutes: number;
  trainerName: string;
  /** Defaults to the main location. */
  locationId?: string;
  notes?: string;
}

/** GET /api/wallet/options (member): which wallets this server can issue passes for (#84). */
export interface WalletOptions {
  apple: boolean;
  google: boolean;
}

/** POST /api/wallet/google (member): the address that adds the pass to Google Wallet. */
export interface GoogleWalletLink {
  saveUrl: string;
}

/** POST /api/orientations/slots/:id/book (member) */
export interface OrientationSlotBooking {
  notes?: string;
}

export interface Branding {
  name: string;
  tagline: string;
  logo: string | null;
  primaryColor: string;
  theme: 'dark' | 'light';
  fontFamily: 'modern' | 'system' | 'arial' | 'georgia';
  countryCode: string;
  currency: string;
  locale: string;
}

/** The branding anyone can read (#34): with whether the studio is a sales demo. */
export interface PublicBranding extends Branding {
  isDemo: boolean;
}

/** The GST that a GST-inclusive price holds, when the studio is registered for GST. */
export interface GstBreakup {
  /** Percent, for example 18. */
  rate: number;
  /** The GST part of the price, in rupees, rounded to paise. */
  amount: number;
  /** The studio's GST identification number. */
  gstin: string;
}

/** A plan that new members can join (the public join page): only the plans the studio offers. */
export interface EnrollmentPlan {
  id: MembershipTier;
  name: string;
  /** In rupees, GST included. */
  monthlyPrice: number;
  description: string;
  perks: string[];
  /** Set when the studio has a GSTIN; null when it does not charge GST. */
  gst?: GstBreakup | null;
}

/** One of the studio's five membership tiers, as the studio set it. */
export interface MembershipPlan {
  id: MembershipTier;
  name: string;
  /** In whole rupees a month, GST included. */
  monthlyPrice: number;
  description: string;
  perks: string[];
  /** Whether new members can join it and current members can switch to it. */
  offered: boolean;
}

/** GET and PUT /api/membership-plans: the studio's tiers, in tier order, and its GST registration. */
export interface MembershipPricing {
  plans: MembershipPlan[];
  /** The studio's GSTIN, or null when it is not registered for GST. */
  gstin: string | null;
  /** The GST percent that prices include when the studio has a GSTIN. */
  gstRate: number;
}

/** What an admin sends to PUT /api/membership-plans. */
export interface MembershipPricingUpdate {
  plans: MembershipPlan[];
  gstin: string | null;
}

export interface EnrollmentWaiver {
  version: string;
  text: string;
  /** True for the sample text, which needs a lawyer's review; false once the studio has written its own. */
  legalReviewRequired: boolean;
}

/**
 * GET /api/payments/settings (admin): whether the studio's own Razorpay account is connected. The key id is public
 * (it is sent to members' browsers); the secrets are stored encrypted and never sent back.
 */
export interface PaymentGatewayStatus {
  provider: 'razorpay';
  connected: boolean;
  /** Whether this server can store payment keys at all (PAYMENT_SECRETS_KEY is set). */
  available: boolean;
  keyId: string | null;
  /** From the key id: rzp_test_… keys take test payments only. */
  mode: 'test' | 'live' | null;
  connectedAt: string | null;
  /** The path to enter as the webhook URL in the Razorpay dashboard, after the API's own address. */
  webhookPath: string;
}

/** PUT /api/payments/settings (admin): the keys from the studio's Razorpay dashboard. */
export interface PaymentGatewayConnect {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
}

/** GET /api/payments/options (signed in): whether members can pay online. */
export interface PaymentOptions {
  online: boolean;
  mode: 'test' | 'live' | null;
}

export type MemberPaymentPurpose = 'activation' | 'renewal';

/** One online payment attempt: created with a Razorpay order, paid once Razorpay confirms it. */
export interface MemberPayment {
  id: string;
  memberId: string;
  purpose: MemberPaymentPurpose;
  months: number;
  /** Whole rupees, GST included, as the studio's plan price. */
  amount: number;
  currency: 'INR';
  provider: 'razorpay';
  status: 'created' | 'paid' | 'failed';
  providerOrderId: string;
  providerPaymentId: string | null;
  /** Set for a monthly charge of automatic renewal. */
  providerSubscriptionId?: string;
  createdAt: string;
  paidAt: string | null;
  /** Money given back through Razorpay, oldest first. */
  refunds?: MemberPaymentRefund[];
}

/**
 * One refund of an online payment. pending: Razorpay is returning the money (normal refunds take 5 to 7 working
 * days). processed: returned. failed: Razorpay could not return it.
 */
export interface MemberPaymentRefund {
  id: string;
  providerRefundId: string | null;
  /** Whole rupees. */
  amount: number;
  status: 'pending' | 'processed' | 'failed';
  reason: string;
  /** The staff account that asked for it; null for one made in the Razorpay dashboard. Left out for members. */
  requestedBy?: string | null;
  createdAt: string;
  /** How many months of membership were taken back with a full refund. */
  monthsTakenBack?: number;
}

/** POST /api/payments/:id/refund (admin). Without an amount, all that has not been refunded yet. */
export interface PaymentRefundRequest {
  /** Whole rupees. */
  amount?: number;
  reason: string;
  /** Only with a full refund: shortens the membership by the months the payment paid for. */
  takeBackMonths?: boolean;
}

/** POST /api/payments/checkout (member). Activation is always one month. */
export interface PaymentCheckoutRequest {
  purpose: MemberPaymentPurpose;
  months?: 1 | 3 | 6 | 12;
}

/** What the browser passes to Razorpay Checkout. */
export interface PaymentCheckout {
  paymentId: string;
  provider: 'razorpay';
  keyId: string;
  orderId: string;
  /** In paise, as Razorpay takes it. */
  amount: number;
  currency: 'INR';
  studioName: string;
  description: string;
  prefill: { name: string; email: string; contact: string };
}

/** POST /api/payments/confirm (member): what Razorpay Checkout handed the browser after a payment. */
export interface PaymentConfirmation {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}

/** POST /api/payments/autopay (member): what the browser passes to Razorpay Checkout to set up automatic renewal. */
export interface AutopayCheckout {
  provider: 'razorpay';
  keyId: string;
  subscriptionId: string;
  /** Taken each month, in paise. */
  amount: number;
  currency: 'INR';
  studioName: string;
  description: string;
  /** The day of the first charge; null when Checkout takes it now. */
  firstChargeOn: string | null;
  prefill: { name: string; email: string; contact: string };
}

/** POST /api/payments/autopay/confirm (member): what Razorpay Checkout handed the browser after the setup. */
export interface AutopayConfirmation {
  razorpayPaymentId: string;
  razorpaySubscriptionId: string;
  razorpaySignature: string;
}

/** GET and PUT /api/waiver (admin): the studio's own waiver. Saving new text gives it a new version. */
export interface StudioWaiver extends EnrollmentWaiver {
  /** When an admin last saved it, or null for the default text. */
  updatedAt: string | null;
}

export interface EnrollmentSubmission {
  name: string;
  email: string;
  phone: string;
  planId: MembershipTier;
  startDate: string;
  dateOfBirth: string;
  channel: 'WEB';
  parqResponses: {
    heartCondition: boolean;
    chestPain: boolean;
    medicalAdvice: boolean;
    boneOrJointCondition: boolean;
  };
  waiverAccepted: boolean;
  contractAccepted: boolean;
  signerName: string;
  password: string;
  guardianName?: string;
  guardianSignature?: string;
  /** Another member's referral code (#74). */
  referralCode?: string;
  /** The waiver version the person read; the enrollment is refused if the studio has changed it since. */
  waiverVersion?: string;
  /** What the person agreed to hear; reminders are on unless they later turn them off. */
  contactPreferences?: { tips: boolean; sms: boolean };
}

export interface EnrollmentResult {
  enrollmentId: string;
  memberId: string;
  status: 'PENDING_PAYMENT';
  member: Member;
  paymentStatus: 'NOT_CONFIGURED';
  walletPassStatus: 'NOT_PROVISIONED';
  identityReviewRequired: boolean;
  csrfToken: string;
  user: AuthenticatedUser;
}

export interface StudioAmenity {
  name: string;
  description: string;
  icon: string;
  highlight?: boolean;
}

export interface RecoverySuite {
  id: string;
  name: string;
  description: string;
  duration: string;
  capacity: number;
  tier: 'Silver' | 'Gold' | 'Platinum' | 'VIP';
  price: number;
  availability: string;
}

export interface PersonalTrainingPackage {
  id: string;
  name: string;
  sessions: number;
  price: number;
  description: string;
  expiresIn: string;
}

export type ClassCategory = 'HIIT' | 'Yoga' | 'Spin' | 'Strength' | 'Pilates' | 'Boxing';
export type ClassIntensity = 'Low' | 'Medium' | 'High' | 'Extreme';
export type Weekday = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

/** A class: a weekly recurring schedule template. It meets on each of its `days`, every week, until it is cancelled. */
export interface StudioClass {
  id: string;
  /** The tenant location it belongs to. Always set on stored records; copies embedded in the studio record may lack it. */
  locationId?: string;
  name: string;
  category: ClassCategory;
  /** The instructor's name. A copy of the roster's, when `instructorId` is set. */
  trainer: string;
  /** Text form of the start and end time, for example "07:00 AM - 07:50 AM". */
  time: string;
  days: string[];
  /** Text form of the duration, for example "50 mins". */
  duration: string;
  capacity: number;
  spotsLeft: number;
  /** The room's name. A copy of the room list's, when `roomId` is set. */
  room: string;
  intensity: ClassIntensity;
  /** Start in the location's local time, "HH:MM" (24 hours). Missing only on old classes whose time text could not be read. */
  startTime?: string;
  durationMinutes?: number;
  /** Missing while nobody on the roster teaches it. */
  instructorId?: string;
  /** The room it reserves. Missing when it reserves none. */
  roomId?: string;
  /** Set while the studio has cancelled the class. Its bookings and waitlist are kept, in case it is restored. */
  cancelledAt?: string;
}

/** A class as members and visitors see it in the class list. */
export interface ScheduledClass extends StudioClass {
  /** What its instructor teaches, from the roster. */
  instructorSpecialties?: ClassCategory[];
  /** Coming dates on which someone else teaches it. */
  substitutes?: Array<{ date: string; trainer: string }>;
}

/** What staff send to create a class or to replace its details. */
export interface ClassDetails {
  /** The main location when missing. */
  locationId?: string;
  name: string;
  category: ClassCategory;
  intensity: ClassIntensity;
  days: Weekday[];
  startTime: string;
  durationMinutes: number;
  capacity: number;
  instructorId: string | null;
  roomId: string | null;
}

/** A member's booking or waitlist entry in a class the studio has cancelled. */
export interface CancelledClassNotice {
  classId: string;
  name: string;
  status: 'booked' | 'waiting';
}

/** A room or zone of one location. Two classes cannot use it at the same time. */
export interface Room {
  id: string;
  locationId: string;
  /** Unique within its location, ignoring case. */
  name: string;
  /** An inactive room keeps its history but cannot be given to a class. */
  active: boolean;
  createdAt: string;
}

/** Someone on the studio's instructor roster. Holds no contact or personal details on purpose. */
export interface Instructor {
  id: string;
  name: string;
  specialties: ClassCategory[];
  /** An inactive instructor keeps their history but cannot be given a class. */
  active: boolean;
  createdAt: string;
}

export type SubstitutionStatus = 'open' | 'assigned' | 'cancelled';

/** A request for someone else to teach a class on one date, because its instructor cannot. */
export interface ClassSubstitution {
  id: string;
  classId: string;
  /** The calendar date, one of the class's weekdays. */
  date: string;
  /** The class's own instructor, who cannot teach on that date. */
  instructorId: string;
  /** Who teaches instead. Null until one is assigned. */
  substituteId: string | null;
  status: SubstitutionStatus;
  createdAt: string;
  /** Every step, oldest first. */
  history: Array<{
    at: string;
    action: 'requested' | 'assigned' | 'reopened' | 'cancelled';
    /** The account of the staff member who did it. */
    by: string;
    /** The substitute who was assigned, or who dropped out. */
    substituteId?: string;
  }>;
}

/** Everything staff need to plan classes. */
export interface ClassPlan {
  /** Active and cancelled classes. */
  classes: StudioClass[];
  rooms: Room[];
  instructors: Instructor[];
  substitutions: ClassSubstitution[];
  locations: Array<{ id: string; name: string }>;
}

export interface ClassWaitlistEntry {
  id: string;
  classId: string;
  memberId: string;
  waitlistKey: string;
  status: 'waiting' | 'promoted' | 'cancelled';
  position: number;
  createdAt: string;
  promotedAt?: string;
  cancelledAt?: string;
}

export interface Trainer {
  id: string;
  name: string;
  specialty: string;
  experience: string;
  bio: string;
  avatar: string;
}

export interface StudioAnnouncement {
  id: string;
  title: string;
  date: string;
  content: string;
  tag: 'Facility' | 'Event' | 'Holiday' | 'New Class';
}

export interface PartnerGym {
  id: string;
  name: string;
  city: string;
  distanceMiles: number;
  status: 'Active' | 'Pilot' | 'Testing';
  reciprocityRate: string;
  guestAccessPerMonth: number;
  accessHours: string;
}

export type PerkCategory = 'Coffee' | 'Recovery' | 'Retail' | 'Nutrition';

/**
 * A perk members buy with loyalty points (#74, Pillar 6 Epics 6.2 and 6.3): an offer of a local merchant or of the
 * studio. Staff keep the catalog; it is no longer part of the studio record.
 */
export interface Perk {
  id: string;
  merchantName: string;
  category: PerkCategory;
  offer: string;
  benefit: string;
  pointsCost: number;
  /** How long a coupon is good for after it is issued, in days. */
  validDays: number;
  /** How many coupons one member may take; null for no limit. */
  limitPerMember: number | null;
  active: boolean;
  createdAt: string;
}

/** POST /api/loyalty/perks and PUT /api/loyalty/perks/{id}. */
export interface PerkDetails {
  merchantName: string;
  category: PerkCategory;
  offer: string;
  benefit: string;
  pointsCost: number;
  validDays: number;
  limitPerMember: number | null;
  /** Only on an edit; a new perk is active. */
  active?: boolean;
}

export type LoyaltyActivity = 'check-in' | 'referral' | 'redemption' | 'adjustment';

/** One change to a member's points. A member's balance is the sum of their entries. */
export interface LoyaltyEntry {
  id: string;
  memberId: string;
  activity: LoyaltyActivity;
  /** Positive when earned, negative when spent or taken off. */
  points: number;
  at: string;
  note: string;
}

/** A single-use coupon a member bought with points; the merchant or front desk checks its code once. */
export interface PerkCoupon {
  id: string;
  memberId: string;
  perkId: string;
  /** The perk as it was when the coupon was issued. */
  merchantName: string;
  offer: string;
  pointsCost: number;
  code: string;
  issuedAt: string;
  expiresAt: string;
  usedAt: string | null;
}

/**
 * A member who joined with another member's referral code (Epic 6.4). It converts, and both members get points,
 * when the new member's membership is activated within 30 days of joining.
 */
export interface Referral {
  id: string;
  referrerId: string;
  referredId: string;
  status: 'pending' | 'converted' | 'expired';
  createdAt: string;
  convertedAt?: string;
}

/** GET /api/loyalty/me, and GET /api/loyalty/members/{id} for staff. */
export interface MemberLoyalty {
  memberId: string;
  points: number;
  /** Weeks in a row, Monday to Sunday, with at least one check-in, up to this week or the last. */
  streakWeeks: number;
  /** The streak ends unless the member checks in this week. */
  streakAtRisk: boolean;
  referralCode: string;
  referralsConverted: number;
  referralsPending: number;
  /** The latest first, at most 50. */
  entries: LoyaltyEntry[];
  /** The latest first. */
  coupons: PerkCoupon[];
}

/** POST /api/loyalty/coupons/check: a coupon that was good, now used. */
export interface CouponCheck {
  coupon: PerkCoupon;
  memberName: string;
}

/** POST /api/loyalty/members/{id}/adjust */
export interface PointsAdjustment {
  points: number;
  note: string;
}

export type FacilityAssetCategory = 'Cardio' | 'Strength' | 'Recovery' | 'Infrastructure' | 'Access Control';
export type FacilityAssetStatus = 'Operational' | 'Degraded' | 'Out of Service' | 'Under Maintenance' | 'Decommissioned';
export type MaintenanceSeverity = 'P1' | 'P2' | 'P3';
export type MaintenanceStatus = 'Open' | 'Assigned' | 'In Progress' | 'Resolved' | 'Closed';

export interface FacilityAsset {
  id: string;
  /** The tenant location it belongs to. Always set on stored records; copies embedded in the studio record may lack it. */
  locationId?: string;
  tagCode: string;
  category: FacilityAssetCategory;
  make: string;
  model: string;
  serialNumber: string;
  commissionDate: string;
  warrantyExpiration: string;
  status: FacilityAssetStatus;
  locationZone: string;
  locationFloor: string;
  hasIoT: boolean;
  totalRunHours: number;
  lastHeartbeat?: string;
  lastInspection?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MaintenanceTicket {
  id: string;
  /** The tenant location it belongs to. Always set on stored records; copies embedded in the studio record may lack it. */
  locationId?: string;
  assetId: string;
  assetTag: string;
  reporterName: string;
  reporterType: 'member' | 'staff';
  severity: MaintenanceSeverity;
  issueType: string;
  description: string;
  photoUrls: string[];
  status: MaintenanceStatus;
  eta?: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
}

/**
 * A ticket as staff read it (#73): when the team should have answered by, from its severity (P1 four hours, P2 a
 * day, P3 a week after it was reported), and whether it is still open after that.
 */
export interface MaintenanceTicketView extends MaintenanceTicket {
  respondBy: string;
  escalated: boolean;
}

/** GET /api/facility/summary */
export interface FacilitySummary {
  totalAssets: number;
  operational: number;
  inMaintenance: number;
  openTickets: number;
  criticalTickets: number;
  /** Open tickets past their response time. */
  escalatedTickets: number;
  /** Active maintenance schedules whose next date has passed. */
  overdueMaintenance: number;
  /** Active cleaning areas past their interval. */
  overdueCleaning: number;
  /** The open ticket to deal with first: escalated ones, then by severity, then the oldest. */
  nextEscalation: MaintenanceTicketView | null;
}

/** POST /api/facility/assets and PUT /api/facility/assets/{id}. A new asset is Operational. */
export interface FacilityAssetDetails {
  /** The main location when missing. */
  locationId?: string;
  tagCode: string;
  category: FacilityAssetCategory;
  make: string;
  model: string;
  serialNumber: string;
  commissionDate: string;
  warrantyExpiration: string;
  locationZone: string;
  locationFloor: string;
  hasIoT: boolean;
  /** Only on an edit. */
  status?: FacilityAssetStatus;
}

/** One time a maintenance schedule's checklist was worked through. */
export interface MaintenanceCompletion {
  /** The day it was done, YYYY-MM-DD. */
  completedOn: string;
  at: string;
  /** The account that did it. */
  by: string;
  notes: string;
  photoUrls: string[];
}

/** A preventive maintenance schedule for one asset (#73, Pillar 1 Epic 1.2): a checklist worked through every so many days. */
export interface MaintenanceSchedule {
  id: string;
  /** The asset's location. */
  locationId: string;
  assetId: string;
  title: string;
  intervalDays: number;
  checklist: string[];
  /** YYYY-MM-DD. Moves on by intervalDays from the day it is done. */
  nextDueOn: string;
  active: boolean;
  createdAt: string;
  /** The latest first, at most 20. */
  completions: MaintenanceCompletion[];
}

/** A schedule as staff read it. */
export interface MaintenanceScheduleView extends MaintenanceSchedule {
  assetTag: string;
  overdue: boolean;
}

/** POST /api/facility/schedules and PUT /api/facility/schedules/{id}. */
export interface MaintenanceScheduleDetails {
  assetId: string;
  title: string;
  intervalDays: number;
  checklist: string[];
  nextDueOn: string;
  /** Only on an edit. */
  active?: boolean;
}

/** POST /api/facility/schedules/{id}/complete: every checklist item must be ticked. */
export interface MaintenanceCompletionRequest {
  checkedItems: string[];
  notes?: string;
  photoUrls?: string[];
}

/** A place staff clean on a round (#73, Pillar 1 Epic 1.4), such as a locker room, every so many minutes. */
export interface HygieneArea {
  id: string;
  locationId: string;
  /** Unique within its location, ignoring case. */
  name: string;
  intervalMinutes: number;
  active: boolean;
  createdAt: string;
}

/** One clean of an area. */
export interface HygieneLog {
  id: string;
  locationId: string;
  areaId: string;
  at: string;
  /** The account that logged it. */
  by: string;
  notes: string;
}

export interface HygieneAreaStatus extends HygieneArea {
  lastCleanedAt: string | null;
  /** When it should next be cleaned: an interval after the last clean, or now when it has never been cleaned. */
  dueAt: string;
  overdue: boolean;
}

/** GET /api/facility/hygiene: the areas, and the cleans of the last 24 hours, the latest first. */
export interface HygieneBoard {
  areas: HygieneAreaStatus[];
  recent: HygieneLog[];
}

/** POST /api/facility/hygiene/areas and PUT /api/facility/hygiene/areas/{id}. */
export interface HygieneAreaDetails {
  /** The main location when missing; only on a new area. */
  locationId?: string;
  name: string;
  intervalMinutes: number;
  /** Only on an edit. */
  active?: boolean;
}

/** POST /api/facility/hygiene/logs */
export interface HygieneLogRequest {
  areaId: string;
  notes?: string;
}

/**
 * A recovery amenity booked in time slices (#72, Pillar 2 Epic 2.4), such as a sauna with two pods: each slot of
 * `slotMinutes` can be booked once per unit, between `opensAt` and `closesAt` every day.
 */
export interface RecoveryService {
  id: string;
  locationId: string;
  name: string;
  description: string;
  slotMinutes: 15 | 30 | 45 | 60;
  /** Pods, chairs, or chambers: how many members a slot takes. */
  units: number;
  /** "HH:MM", the location's local time. */
  opensAt: string;
  closesAt: string;
  /** Bookings a member of each tier may make a calendar month; null for no limit, 0 for none. */
  monthlyCaps: Record<MembershipTier, number | null>;
  active: boolean;
  createdAt: string;
}

/** POST /api/offerings/recovery and PUT /api/offerings/recovery/{id}. */
export interface RecoveryServiceDetails {
  /** The main location when missing; only on a new service. */
  locationId?: string;
  name: string;
  description: string;
  slotMinutes: RecoveryService['slotMinutes'];
  units: number;
  opensAt: string;
  closesAt: string;
  monthlyCaps: Record<MembershipTier, number | null>;
  /** Only on an edit. */
  active?: boolean;
}

/** One slot of a day: when it starts and how many units are still free. */
export interface RecoverySlot {
  startTime: string;
  free: number;
}

export type AttendanceStatus = 'booked' | 'cancelled' | 'attended' | 'no-show';

export interface RecoveryBooking {
  id: string;
  serviceId: string;
  locationId: string;
  memberId: string;
  /** YYYY-MM-DD */
  date: string;
  startTime: string;
  /** Which pod, from 1. */
  unit: number;
  status: AttendanceStatus;
  /** True when it was cancelled inside the cancellation cutoff, which counts against the member like a no-show. */
  lateCancellation?: boolean;
  createdAt: string;
}

/** A booking as staff and the member read it. */
export interface RecoveryBookingView extends RecoveryBooking {
  serviceName: string;
  memberName: string;
}

/** POST /api/offerings/recovery/{id}/book */
export interface RecoveryBookingRequest {
  date: string;
  startTime: string;
}

export type PtCreditReason = 'package' | 'session' | 'refund' | 'adjustment';

/**
 * One change to a member's personal-training credits (#72, Epic 2.5 item 3). Credits come in lots that end on a
 * day: every entry names its lot's last day, so a session uses up, and a refund gives back, credits of one lot.
 */
export interface PtCreditEntry {
  id: string;
  memberId: string;
  credits: number;
  reason: PtCreditReason;
  /** YYYY-MM-DD, the last day the lot's credits can be used; null for credits that do not end. */
  expiresOn: string | null;
  at: string;
  /** The account that made the change. */
  by: string;
  note: string;
}

/** POST /api/offerings/pt/credits: credits for a package the member paid for at the desk. */
export interface PtCreditGrant {
  memberId: string;
  credits: number;
  /** Null for credits that do not end. */
  expiresInDays: number | null;
  note: string;
}

export interface PtSession {
  id: string;
  memberId: string;
  instructorId: string;
  locationId: string;
  date: string;
  startTime: string;
  durationMinutes: number;
  status: AttendanceStatus;
  lateCancellation?: boolean;
  /** The last day of the lot the session's credit came from. */
  creditExpiresOn: string | null;
  createdAt: string;
}

export interface PtSessionView extends PtSession {
  memberName: string;
  instructorName: string;
}

/** POST /api/offerings/pt/sessions */
export interface PtSessionRequest {
  memberId: string;
  instructorId: string;
  /** The main location when missing. */
  locationId?: string;
  date: string;
  startTime: string;
  durationMinutes: number;
}

/**
 * The studio's no-show and late-cancellation policy (Epic 2.2 item 3): cancelling inside the cutoff, or not coming,
 * counts as a strike; a member with `noShowLimit` strikes in `windowDays` cannot book recovery slots for `blockDays`
 * after the latest one. A session cancelled inside the cutoff, or missed, keeps its credit used.
 */
export interface OfferingPolicy {
  cancelCutoffHours: number;
  noShowLimit: number;
  windowDays: number;
  blockDays: number;
}

/** GET /api/offerings/me, and GET /api/offerings/members/{id} for staff. */
export interface MemberOfferings {
  memberId: string;
  ptCredits: number;
  /** The credit lots still to use, the soonest to end first. */
  ptCreditLots: Array<{ expiresOn: string | null; credits: number }>;
  ptSessions: PtSessionView[];
  recoveryBookings: RecoveryBookingView[];
  /** Strikes in the policy's window. */
  strikes: number;
  /** When the member may book recovery slots again, or null when they may now. */
  blockedUntil: string | null;
}

/**
 * What a studio lets visiting members do (#75, Pillar 5 Epic 5.1 item 3): some free visits a calendar month, and a fee
 * for each visit past them, or no visits past them.
 */
export interface RoamingTerms {
  /** Free visits a member may make in a calendar month; null for no limit. */
  monthlyFreeVisits: number | null;
  /** The fee, in the studio's smallest currency unit, for each visit past the free ones; null for no visits past them. */
  overQuotaFeeCents: number | null;
  /** The tiers that may visit; empty for every tier. */
  tiers: MembershipTier[];
}

/**
 * A directional rule between two of a tenant's locations: members whose home is `fromLocationId` visiting
 * `toLocationId`. Without a rule, members visit every location of their studio freely.
 */
export interface RoamingRule extends RoamingTerms {
  id: string;
  fromLocationId: string;
  toLocationId: string;
  active: boolean;
  createdAt: string;
}

export interface RoamingRuleDetails extends RoamingTerms {
  /** Only on a new rule. */
  fromLocationId?: string;
  toLocationId?: string;
  /** Only on an edit. */
  active?: boolean;
}

/**
 * One entry of a tenant's usage ledger (Epic 5.3 item 1). Entries are only added. `location`: a member visited another of
 * the tenant's locations; `partner-in`: a partner studio's member visited here, known only by `memberRef`; `partner-out`:
 * one of this studio's members visited a partner studio.
 */
export type NetworkVisitKind = 'location' | 'partner-in' | 'partner-out';

export interface NetworkVisit {
  id: string;
  kind: NetworkVisitKind;
  /** This studio's member, for `location` and `partner-out`. */
  memberId: string | null;
  /** The reference both studios of an agreement know the member by; null within one studio. */
  memberRef: string | null;
  /** The member's home location here, for `location` and `partner-out`. */
  homeLocationId: string | null;
  /** The location here that was visited, for `location` and `partner-in`. */
  visitedLocationId: string | null;
  /** The agreement and partner, for `partner-in` and `partner-out`. */
  agreementId: string | null;
  partnerName: string | null;
  feeCents: number;
  /** YYYY-MM, the calendar month the visit counts in. */
  month: string;
  at: string;
}

/** A visit as staff read it, with names. */
export interface NetworkVisitView extends NetworkVisit {
  memberName: string | null;
  homeLocationName: string | null;
  visitedLocationName: string | null;
}

/** One line of a month's statement: visits and fees from one home to one place visited. */
export interface NetworkStatementLine {
  /** A location name here, or a partner studio's name. */
  from: string;
  to: string;
  visits: number;
  feeCents: number;
}

/** GET /api/network/visits?month=YYYY-MM */
export interface NetworkLedger {
  month: string;
  visits: NetworkVisitView[];
  statement: NetworkStatementLine[];
}

/**
 * One studio's copy of a network agreement with another studio on the platform (#75; Pillar 8 §7). Both studios keep a
 * copy; it is active once both have agreed. Each studio sets the terms it gives the other's members, and a visit
 * exchanges only whether the member may enter and how many free visits are left, never either studio's member list.
 */
export type NetworkAgreementStatus = 'awaiting-partner' | 'awaiting-us' | 'active' | 'ended';

export interface NetworkAgreement {
  id: string;
  /** The same on both copies. */
  pairId: string;
  partnerTenantId: string;
  partnerName: string;
  status: NetworkAgreementStatus;
  /** What this studio gives the partner's members; null until this studio has agreed. */
  ourTerms: RoamingTerms | null;
  /** What the partner gives this studio's members; null until the partner has agreed. */
  partnerTerms: RoamingTerms | null;
  createdAt: string;
  updatedAt: string;
}

/** POST /api/network/agreements */
export interface NetworkAgreementProposal {
  /** The partner studio's web address name, as in /t/{slug}. */
  partnerSlug: string;
  terms: RoamingTerms;
}

/** Where a member may visit, and what is left this month: GET /api/network/me. */
export interface MemberNetworkPlace {
  /** A location id here, or an agreement id. */
  id: string;
  name: string;
  kind: 'location' | 'partner';
  /** False when the member's tier may not visit. */
  allowed: boolean;
  /** Free visits left this month; null for no limit. */
  freeVisitsLeft: number | null;
  /** The fee for a visit past the free ones; null for none past them. */
  overQuotaFeeCents: number | null;
  /** Partner studios only: whether the member has accepted the partner's waiver, needed before a first visit. */
  waiverAccepted?: boolean;
}

/** GET /api/network/partners/:id/waiver (member): the partner studio's waiver, accepted once before a first visit. */
export interface PartnerWaiver {
  partnerName: string;
  version: string;
  text: string;
  acceptedAt: string | null;
}

/** POST /api/network/partners/:id/waiver (member) */
export interface PartnerWaiverAcceptance {
  /** The member's full name as typed, which must match their membership. */
  signerName: string;
  /** The version they read; a waiver changed since must be read again. */
  version: string;
}

export interface MemberNetwork {
  homeLocationId: string;
  homeLocationName: string;
  places: MemberNetworkPlace[];
}

/** POST /api/access/verify */
export interface AccessCheck {
  token: string;
  /** Where the member is entering; the account's first location when missing. */
  locationId?: string;
}

export interface AccessVerification {
  accessGranted: true;
  /** This studio's member id, or a partner member's reference. */
  memberId: string;
  /** The member's name, or "Member of" and the partner's name for a partner's member. */
  memberName: string;
  locationId: string;
  /** Set when the member is visiting from another location or a partner studio. */
  roaming?: {
    from: string;
    feeCents: number;
    freeVisitsLeft: number | null;
  };
}

export interface StudioDetails {
  name: string;
  tagline: string;
  description: string;
  address: string;
  cityStateZip: string;
  phone: string;
  email: string;
  website: string;
  hours: {
    weekdays: string;
    saturday: string;
    sunday: string;
  };
  amenities: StudioAmenity[];
  trainers: Trainer[];
  /** The active classes, read from the class list with every request. */
  classes: StudioClass[];
  recoverySuites: RecoverySuite[];
  ptPackages: PersonalTrainingPackage[];
  announcements: StudioAnnouncement[];
  rules: string[];
  partnerGyms?: PartnerGym[];
  facilityAssets?: FacilityAsset[];
  maintenanceTickets?: MaintenanceTicket[];
}

// ---------------------------------------------------------------------------------------------------
// The platform console (/api/platform/...): the vendor's own accounts, and tenant metadata. Never member data.

export type PlatformRole = 'platform-admin' | 'platform-sales';

export interface PlatformUser {
  id: string;
  email: string;
  role: PlatformRole;
  active: boolean;
  /** Set while the account has a temporary password: it can only change its password and sign out until then. */
  mustChangePassword: boolean;
  createdAt: string;
}

/** Answers sign-in, "me", and a password change. */
export interface PlatformSession {
  user: PlatformUser;
  /** Send it as X-CSRF-Token with every request that is not a GET. */
  csrfToken: string;
}

export interface PlatformLoginRequest {
  email: string;
  password: string;
}

export interface PlatformPasswordChange {
  currentPassword: string;
  newPassword: string;
}

export type PlatformAuditOutcome = 'success' | 'denied' | 'failed';

export type PlatformAuditAction =
  | 'session.signed-in'
  | 'platform-user.listed'
  | 'platform-user.created'
  | 'platform-user.enabled'
  | 'platform-user.disabled'
  | 'platform-user.role-changed'
  | 'platform-user.password-reset'
  | 'platform-user.password-changed'
  | 'audit.viewed'
  | 'plan.listed'
  | 'plan.updated'
  | 'tenant.listed'
  | 'tenant.viewed'
  | 'tenant.created'
  | 'tenant.plan-changed'
  | 'tenant.limits-changed'
  | 'tenant.suspended'
  | 'tenant.reactivated'
  | 'tenant.offboarded'
  | 'tenant.exported'
  | 'tenant.deleted'
  | 'demo.listed'
  | 'demo.created'
  | 'demo.extended'
  | 'demo.credentials-regenerated'
  | 'demo.reset'
  | 'demo.deleted'
  | 'demo.purged'
  | 'diagnostics.viewed'
  | 'tenant.metrics-viewed';

/** GET /api/platform/tenants/:id/metrics: one customer's last 24 hours, oldest first, and its usage (#38). */
export interface TenantMetrics {
  tenantId: string;
  /** Requests and server errors (5xx) in each hour, from its start. */
  hours: Array<{ hour: string; requests: number; errors: number }>;
  totals: { requests: number; errors: number };
  usage: PlatformTenant['usage'];
  limits: PlatformTenant['limits'];
}

/** A scheduled job's latest run (6.6, #45). */
export interface JobRunSummary {
  name: 'membership-lifecycle' | 'demo-purge' | 'housekeeping' | 'notifications';
  startedAt: string;
  finishedAt: string;
  outcome: 'succeeded' | 'failed';
}

/** GET /api/platform/diagnostics: the service as a whole, for platform admins only (#45). */
export interface PlatformDiagnostics {
  generatedAt: string;
  applicationVersion: string;
  nodeVersion: string;
  runtime: string;
  uptimeSeconds: number;
  /** schemaVersion is null for a store without migrations. */
  database: { storage: string; schemaVersion: { applied: number; latest: number } | null };
  /** A job is healthy when it succeeded in the last 10 minutes; it runs every minute. */
  jobs: Array<{ name: JobRunSummary['name']; lastRun: JobRunSummary | null; lastSucceededAt: string | null; isHealthy: boolean }>;
  /** Customer tenants by status; demos are counted apart. */
  tenants: { total: number; byStatus: Record<TenantStatus, number>; demos: number };
}

/** One platform action or attempt. It names accounts and tenants by id only, and never holds member data or secrets. */
export interface PlatformAuditEvent {
  id: string;
  occurredAt: string;
  /** Null for startup, and for a sign-in that matched no account. */
  actorPlatformUserId: string | null;
  action: PlatformAuditAction;
  outcome: PlatformAuditOutcome;
  /** The tenant the action was about. It may have been deleted since. */
  tenantId: string | null;
  /** The platform account the action was about. */
  targetPlatformUserId: string | null;
  /** What changed: roles, plan codes, and limits. */
  details: Record<string, string | number | boolean | null>;
}

/** GET /api/platform/audit query. */
export interface PlatformAuditQuery {
  tenantId?: string;
  action?: PlatformAuditAction;
  /** 1 to 200, default 50. */
  limit?: number;
  /** The id of the last event of the previous page. */
  before?: string;
}

export interface PlatformAuditPage {
  /** Newest first. */
  events: PlatformAuditEvent[];
  /** Pass it as `before` to read the next page; null on the last page. */
  nextBefore: string | null;
}

export interface PlatformUserCreate {
  email: string;
  role: PlatformRole;
}

export interface PlatformUserRoleChange {
  role: PlatformRole;
}

/** Answers account creation and a password reset. */
export interface PlatformUserCredentials {
  user: PlatformUser;
  /** Shown this once and stored only as a hash. The account must change it at its next sign-in. */
  temporaryPassword: string;
}

// ---------------------------------------------------------------------------------------------------
// Plans, limits, and tenants

export type PlanCode = 'STARTER' | 'GROWTH' | 'ENTERPRISE';

export type PlanFeature =
  | 'member-directory'
  | 'class-booking'
  | 'facility-ops'
  | 'brand-customization'
  | 'network-roaming'
  | 'advanced-admin'
  | 'support-portal';

export interface Plan {
  code: PlanCode;
  maxLocations: number;
  includedSeats: number;
  maxActiveMembers: number;
  features: PlanFeature[];
}

/** Replaces a plan's definition, for every tenant on it. */
export type PlanUpdate = Omit<Plan, 'code'>;

/** A tenant's own limits, each null where the plan's applies. */
export interface PlanOverrides {
  maxSeats: number | null;
  maxLocations: number | null;
  maxActiveMembers: number | null;
}

/** The limits that apply to a tenant: its plan's, or its own where it has an override. */
export interface PlanLimits {
  maxSeats: number;
  maxLocations: number;
  maxActiveMembers: number;
}

/** How much of its limits a tenant uses. It can be over a limit that was lowered since: what exists stays. */
export interface TenantUsage {
  /** Active admin, staff, and franchise-owner accounts, and invitations that are still open (each reserves a seat). */
  seats: number;
  locations: number;
  /** Every member record, whatever its status. */
  members: number;
}

export type TenantStatus = 'active' | 'suspended' | 'offboarding' | 'deleted';

/** A tenant as the platform console sees it. */
export interface PlatformTenant {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  isDemo: boolean;
  createdAt: string;
  planCode: PlanCode;
  overrides: PlanOverrides;
  limits: PlanLimits;
  usage: TenantUsage;
  /** When the status last changed, or null if it never has. */
  statusChangedAt: string | null;
  /** While offboarding: from when the tenant may be deleted (the retention window, #28). Otherwise null. */
  deletableAfter: string | null;
  /** A demo's details (#30); null for other tenants. */
  demo: DemoInfo | null;
}

// ---------------------------------------------------------------------------------------------------
// Demo tenants (milestone 6.5, #29–#36)

export type DemoTemplateId = 'boutique-studio' | 'multi-location-chain';

/** A template a demo is loaded from. */
export interface DemoTemplateSummary {
  id: DemoTemplateId;
  version: number;
  name: string;
  description: string;
  locations: number;
}

export interface DemoInfo {
  templateId: DemoTemplateId;
  templateVersion: number;
  prospect: string;
  createdBy: string;
  /** The creator's email, or null when that account was removed. */
  createdByEmail: string | null;
  /** Sign-in is refused after this; the demo is removed 7 days later (#33). */
  expiresAt: string;
}

export interface DemoCreate {
  templateId: DemoTemplateId;
  /** Who the demo is for, such as a prospect's company. */
  prospect: string;
}

/** A demo account's sign-in, shown once when it is made or regenerated. */
export interface DemoCredential {
  role: 'admin' | 'staff' | 'member';
  email: string;
  password: string;
}

export interface DemoAccess {
  tenant: PlatformTenant;
  credentials: DemoCredential[];
  /** The studio's address: /t/{slug}. */
  url: string;
}

export interface TenantPlanChange {
  planCode: PlanCode;
}

/** What a tenant's admin sees of its own plan (GET /api/plan), for example "1 of 3 seats used". */
export interface TenantPlanSummary {
  planCode: PlanCode;
  features: PlanFeature[];
  limits: PlanLimits;
  usage: TenantUsage;
}

/** One of the tenant's sites. The main location also holds the studio record's address, contact details, and hours. */
export interface StudioLocation {
  id: string;
  name: string;
  /** An IANA time zone name, such as Asia/Kolkata. */
  timezone: string;
  address: string;
  cityStateZip: string;
  phone: string;
  email: string;
  hours: StudioDetails['hours'];
  /** The tenant's first location. */
  isMain: boolean;
  createdAt: string;
}

/** Everything but the name may be left out: the time zone is then Asia/Kolkata, and the other fields empty. */
export type LocationCreate = Pick<StudioLocation, 'name'>
  & Partial<Pick<StudioLocation, 'timezone' | 'address' | 'cityStateZip' | 'phone' | 'email' | 'hours'>>;

/** Fields left out stay as they are. */
export type LocationUpdate = Partial<LocationCreate>;

// ---------------------------------------------------------------------------------------------------
// Tenant onboarding and invitations (issues #25, #26)

/** The roles a tenant account can be invited to. */
export type InviteRole = 'admin' | 'staff' | 'franchise-owner';

/** POST /api/platform/tenants: a new tenant, its first location, and an invitation for its first admin. */
export interface NewTenantRequest {
  name: string;
  /** Lower-case letters, digits, and hyphens; the studio's address is /t/{slug}. */
  slug: string;
  planCode: PlanCode;
  /** Optional; null for any limit means the plan's. */
  overrides?: PlanOverrides;
  location: {
    name: string;
    address: string;
    /** IANA name, such as Asia/Kolkata. */
    timezone: string;
    /** Sets the studio's currency and number format. */
    countryCode: string;
  };
  ownerEmail: string;
}

/** An invitation as it is created: the only time its link is shown. The link works once, until `expiresAt`. */
export interface IssuedInvite {
  id: string;
  email: string;
  role: InviteRole;
  expiresAt: string;
  /** /t/{slug}/invite/{token}, on the studio's own address. */
  url: string;
  /** Whether the link also went to the invited address by email (#77). */
  emailed?: boolean;
}

/** POST /api/platform/tenants answer. */
export interface CreatedTenant {
  tenant: PlatformTenant;
  invite: IssuedInvite;
}

/** An open invitation as the studio's admin sees it; never its link. */
export interface PendingInvite {
  id: string;
  email: string;
  role: InviteRole;
  expiresAt: string;
  createdAt: string;
}

/** POST /api/auth/invites */
export interface StaffInviteRequest {
  email: string;
  role: InviteRole;
}

/** GET /api/public/t/{slug}/invites/{token}: what the invitation page shows before a password is set. */
export interface InvitePreview {
  email: string;
  role: InviteRole;
  studioName: string;
}

/** The first-run steps a new studio's admin works through (GET and PUT /api/setup). */
export type SetupStep = 'branding' | 'plans' | 'waiver' | 'staff';

export interface SetupProgress {
  /** Steps the admin marked done, in no particular order. */
  done: SetupStep[];
  /** True once the admin hides the checklist. */
  dismissed: boolean;
}

