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
export type ApiContractVersion = '1.1';

export type UserRole = 'admin' | 'staff' | 'franchise-owner' | 'member';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  memberId: string | null;
  studioId: string;
}

export interface StaffAccount {
  id: string;
  email: string;
  role: 'staff' | 'franchise-owner';
  studioId: string;
  active: boolean;
  createdAt: string;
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

export interface MembershipPlanChange {
  tier: MembershipTier;
  effectiveDate: string;
  requestedAt: string;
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
  autoRenew: boolean;
  perks: string[];
  notes?: string;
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

export interface EnrollmentPlan {
  id: MembershipTier;
  name: string;
  monthlyPrice: number;
  description: string;
  perks: string[];
}

export interface EnrollmentWaiver {
  version: string;
  text: string;
  legalReviewRequired: boolean;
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

export interface MerchantPerk {
  id: string;
  merchantName: string;
  category: 'Coffee' | 'Recovery' | 'Retail' | 'Nutrition';
  offer: string;
  benefit: string;
  pointsCost: number;
  validFor: string;
}

export interface LoyaltySummary {
  currentPoints: number;
  streakDays: number;
  activeChallenges: number;
  challengeTitle: string;
  referralCode: string;
  referralsThisMonth: number;
}

export type LicenseSku = 'STARTER' | 'GROWTH' | 'ENTERPRISE';
export type LicenseState = 'active' | 'trial' | 'grace-period' | 'expired' | 'unlicensed';

export interface LicenseConfig {
  licenseId: string;
  sku: LicenseSku;
  status: LicenseState;
  issuedAt: string;
  expiresAt: string | null;
  gracePeriodDays: number;
  maxStudios: number;
  maxMembers: number;
  customerName: string;
  features: string[];
  customDomain: string | null;
  emailFrom: string | null;
}

export interface SignedLicenseFile {
  payload: Omit<LicenseConfig, 'status'> & { expiresAt: string };
  signature: string;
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
  merchantPerks?: MerchantPerk[];
  loyaltySummary?: LoyaltySummary;
  facilityAssets?: FacilityAsset[];
  maintenanceTickets?: MaintenanceTicket[];
}
