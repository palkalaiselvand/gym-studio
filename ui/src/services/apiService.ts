import type {
  EnrollmentPlan,
  EnrollmentResult,
  EnrollmentSubmission,
  EnrollmentWaiver,
  Branding,
  CancelledClassNotice,
  ClassDetails,
  ClassPlan,
  ClassSubstitution,
  CouponCheck,
  FacilityAsset,
  FacilityAssetDetails,
  MemberLoyalty,
  MemberNetwork,
  MemberOfferings,
  NetworkAgreement,
  NetworkLedger,
  RoamingRule,
  RoamingRuleDetails,
  RoamingTerms,
  AccessVerification,
  OfferingPolicy,
  MembershipPricing,
  MembershipPricingUpdate,
  StudioWaiver,
  MemberPayment,
  AutopayCheckout,
  AutopayConfirmation,
  PaymentRefundRequest,
  StudioMessages,
  HostStudio,
  StudioAddress,
  StudioDomain,
  PaymentCheckout,
  PaymentCheckoutRequest,
  PaymentConfirmation,
  PaymentGatewayConnect,
  PaymentGatewayStatus,
  PaymentOptions,
  PtCreditGrant,
  PtSessionRequest,
  PtSessionView,
  RecoveryBookingView,
  RecoveryService,
  RecoveryServiceDetails,
  RecoverySlot,
  Perk,
  PerkCoupon,
  PerkDetails,
  PointsAdjustment,
  HygieneAreaDetails,
  HygieneAreaStatus,
  HygieneBoard,
  HygieneLog,
  HygieneLogRequest,
  MaintenanceCompletionRequest,
  MaintenanceScheduleDetails,
  MaintenanceScheduleView,
  MaintenanceTicketView,
  Instructor,
  InvitePreview,
  IssuedInvite,
  PendingInvite,
  SetupProgress,
  StaffInviteRequest,
  Member,
  MembershipCancellationReason,
  MembershipFreezeReason,
  OrientationRequest,
  OrientationSlot,
  WalletOptions,
  GoogleWalletLink,
  OrientationSlotRequest,
  PartnerWaiver,
  PartnerWaiverAcceptance,
  Room,
  ScheduledClass,
  StaffAccount,
  StaffAccountCreate,
  StaffAccountUpdate,
  StudioClass,
  StudioDetails,
  StudioLocation,
  PublicBranding,
  TenantSession,
  LocationCreate,
  LocationUpdate,
  TenantPlanSummary,
} from '../types';
import { API_BASE_URL } from './apiBaseUrl';
import { tenantSlug } from './tenantAddress';

let csrfToken: string | null = null;

/** A public endpoint of the studio the address names: /public/t/{slug}/... (the session decides the rest). */
function publicPath(path: string): string {
  return `/public/t/${encodeURIComponent(tenantSlug())}${path}`;
}

/** Sends a request. When no response comes, it throws an error that is fit to show to the user. */
async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (csrfToken && !['GET', 'HEAD', 'OPTIONS'].includes((init.method || 'GET').toUpperCase())) {
    headers.set('X-CSRF-Token', csrfToken);
  }
  try {
    return await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers,
      credentials: 'include'
    });
  } catch (error) {
    apiService.isApiOnline = false;
    throw new Error(
      (error as Error).name === 'TimeoutError'
        ? 'The studio service did not answer in time. Please try again.'
        : 'The studio service could not be reached. Check your connection and try again.',
      { cause: error }
    );
  }
}

/** Unwraps the response envelope. Anything else, such as a proxy's error page, is an error with the status. */
async function readResponse<T>(response: Response): Promise<T> {
  const json = await response.json().catch(() => null);
  if (!response.ok || json?.success !== true) {
    throw new Error(json?.error || `Request failed (${response.status})`);
  }
  return json.data as T;
}

/** Changes the class schedule (staff). */
async function changeSchedule<T>(method: 'POST' | 'PUT' | 'PATCH', path: string, body: unknown): Promise<T> {
  const response = await apiFetch(`/schedule${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000)
  });
  return readResponse<T>(response);
}

/** Reads a JSON answer. */
async function getJson<T>(path: string): Promise<T> {
  return readResponse<T>(await apiFetch(path, { signal: AbortSignal.timeout(3000) }));
}

/** Sends a JSON body and reads the answer. */
async function sendJson<T>(method: 'POST' | 'PUT' | 'PATCH', path: string, body: unknown): Promise<T> {
  return readResponse<T>(await apiFetch(path, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000)
  }));
}

export const apiService = {
  baseUrl: API_BASE_URL,
  isApiOnline: false,

  setCsrfToken(token: string | null): void {
    csrfToken = token;
  },

  async getBranding(): Promise<PublicBranding | null> {
    try {
      const response = await apiFetch(publicPath('/branding'), { signal: AbortSignal.timeout(3000) });
      return await readResponse<PublicBranding>(response);
    } catch {
      return null;
    }
  },

  async updateBranding(branding: Branding): Promise<Branding> {
    const response = await apiFetch('/branding', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(branding)
    });
    return readResponse<Branding>(response);
  },

  /** False when no studio is registered at the address (the public API answers 404); true when offline. */
  /**
   * Whether the address names a studio: 'missing' when none has it, 'closed' when its studio is offboarding or
   * deleted (#28). An unreachable API counts as available, so the app can say what is wrong instead.
   */
  async studioAvailability(): Promise<'available' | 'missing' | 'closed'> {
    try {
      const response = await apiFetch(publicPath('/branding'), { signal: AbortSignal.timeout(3000) });
      return response.status === 404 ? 'missing' : response.status === 410 ? 'closed' : 'available';
    } catch {
      return 'available';
    }
  },

  /** The signed-in user, and the slug of the studio the session belongs to. */
  async getCurrentUser(): Promise<TenantSession | null> {
    const response = await apiFetch('/auth/me');
    if (response.status === 401) return null;
    const data = await readResponse<TenantSession>(response);
    csrfToken = data.csrfToken;
    this.isApiOnline = true;
    return data;
  },

  /** Signs in to the studio the address names. */
  async login(email: string, password: string): Promise<TenantSession> {
    const response = await apiFetch(publicPath('/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await readResponse<TenantSession>(response);
    csrfToken = data.csrfToken;
    this.isApiOnline = true;
    return data;
  },

  async logout(): Promise<void> {
    const response = await apiFetch('/auth/logout', { method: 'POST' });
    await readResponse<undefined>(response);
    csrfToken = null;
  },

  /** Who an invitation link is for. */
  async getInvite(token: string): Promise<InvitePreview> {
    const response = await apiFetch(publicPath(`/invites/${encodeURIComponent(token)}`), { signal: AbortSignal.timeout(4000) });
    return readResponse<InvitePreview>(response);
  },

  /** Creates the invited account with the chosen password, and signs it in. */
  async acceptInvite(token: string, password: string): Promise<TenantSession> {
    const response = await apiFetch(publicPath(`/invites/${encodeURIComponent(token)}/accept`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    const data = await readResponse<TenantSession>(response);
    csrfToken = data.csrfToken;
    this.isApiOnline = true;
    return data;
  },

  async getInvites(): Promise<PendingInvite[]> {
    const response = await apiFetch('/auth/invites', { signal: AbortSignal.timeout(3000) });
    return readResponse<PendingInvite[]>(response);
  },

  async inviteStaff(input: StaffInviteRequest): Promise<IssuedInvite> {
    const response = await apiFetch('/auth/invites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<IssuedInvite>(response);
  },

  async withdrawInvite(id: string): Promise<void> {
    const response = await apiFetch(`/auth/invites/${encodeURIComponent(id)}`, { method: 'DELETE', signal: AbortSignal.timeout(4000) });
    await readResponse<null>(response);
  },

  async getSetupProgress(): Promise<SetupProgress> {
    const response = await apiFetch('/setup', { signal: AbortSignal.timeout(3000) });
    return readResponse<SetupProgress>(response);
  },

  async saveSetupProgress(progress: SetupProgress): Promise<SetupProgress> {
    const response = await apiFetch('/setup', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(progress),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<SetupProgress>(response);
  },

  async getStaffAccounts(): Promise<StaffAccount[]> {
    const response = await apiFetch('/auth/users', { signal: AbortSignal.timeout(3000) });
    return readResponse<StaffAccount[]>(response);
  },

  async createStaffAccount(input: StaffAccountCreate): Promise<StaffAccount> {
    const response = await apiFetch('/auth/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<StaffAccount>(response);
  },

  async updateStaffAccount(id: string, updates: StaffAccountUpdate): Promise<StaffAccount> {
    const response = await apiFetch(`/auth/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<StaffAccount>(response);
  },

  async checkHealth(): Promise<boolean> {
    try {
      const res = await fetch(`${API_BASE_URL}/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        this.isApiOnline = true;
        return true;
      }
    } catch {
      this.isApiOnline = false;
    }
    return false;
  },

  async getMembers(filters?: {
    search?: string;
    tier?: string;
    status?: string;
    payment?: string;
  }): Promise<Member[]> {
    const params = new URLSearchParams();
    if (filters?.search) params.append('search', filters.search);
    if (filters?.tier && filters.tier !== 'ALL') params.append('tier', filters.tier);
    if (filters?.status && filters.status !== 'ALL') params.append('status', filters.status);
    if (filters?.payment && filters.payment !== 'ALL') params.append('payment', filters.payment);
    const response = await apiFetch(`/members?${params.toString()}`, { signal: AbortSignal.timeout(3000) });
    const members = await readResponse<Member[]>(response);
    this.isApiOnline = true;
    return members;
  },

  async getMember(id: string): Promise<Member | undefined> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(3000) });
    const json = await readResponse<Member>(response);
    this.isApiOnline = true;
    return json;
  },

  async updateMember(id: string, updates: Partial<Member>): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
      signal: AbortSignal.timeout(4000)
    });
    const member = await readResponse<Member>(response);
    this.isApiOnline = true;
    return member;
  },

  async deleteMember(id: string): Promise<void> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(4000)
    });
    await readResponse<undefined>(response);
    this.isApiOnline = true;
  },

  async quickRenew(id: string, months = 1): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/renew`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ months, offlinePaymentConfirmed: true }),
      signal: AbortSignal.timeout(4000)
    });
    const member = await readResponse<Member>(response);
    this.isApiOnline = true;
    return member;
  },

  async freezeMembership(id: string, input: { startDate?: string; endDate: string; reason: MembershipFreezeReason }): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/freeze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(4000)
    });
    const member = await readResponse<Member>(response);
    this.isApiOnline = true;
    return member;
  },

  async resumeMembership(id: string): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
      signal: AbortSignal.timeout(4000)
    });
    const member = await readResponse<Member>(response);
    this.isApiOnline = true;
    return member;
  },

  async upgradeMembership(id: string, tier: Member['membership']['tier']): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier }),
      signal: AbortSignal.timeout(4000)
    });
    const member = await readResponse<Member>(response);
    this.isApiOnline = true;
    return member;
  },

  async downgradeMembership(id: string, tier: Member['membership']['tier']): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/downgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier }),
      signal: AbortSignal.timeout(4000)
    });
    const member = await readResponse<Member>(response);
    this.isApiOnline = true;
    return member;
  },

  async cancelMembership(id: string, input: {
    reason: MembershipCancellationReason;
    retentionOffer: 'pause' | 'downgrade' | 'declined';
    offerTier?: Member['membership']['tier'];
  }): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input || {}),
      signal: AbortSignal.timeout(4000)
    });
    const member = await readResponse<Member>(response);
    this.isApiOnline = true;
    return member;
  },

  async cancelScheduledPlanChange(id: string): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/cancel-plan-change`, {
      method: 'POST',
      signal: AbortSignal.timeout(4000)
    });
    const member = await readResponse<Member>(response);
    this.isApiOnline = true;
    return member;
  },

  async activateMember(id: string): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ offlinePaymentConfirmed: true }),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<Member>(response);
  },

  async checkIn(id: string, activity?: string): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activity }),
      signal: AbortSignal.timeout(4000)
    });
    const member = await readResponse<Member>(response);
    this.isApiOnline = true;
    return member;
  },

  async getAccessPass(): Promise<{ token: string; expiresAt: string }> {
    const response = await apiFetch('/access/pass', { signal: AbortSignal.timeout(3000) });
    return readResponse<{ token: string; expiresAt: string }>(response);
  },

  async verifyAccessPass(token: string, locationId?: string): Promise<AccessVerification> {
    const response = await apiFetch('/access/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(locationId ? { token, locationId } : { token }),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<AccessVerification>(response);
  },

  // The reads below never substitute sample or cached data for a missing answer: they throw, and the caller shows it.

  async getStudioDetails(): Promise<StudioDetails> {
    const response = await apiFetch(publicPath('/studio'), { signal: AbortSignal.timeout(3000) });
    const studio = await readResponse<StudioDetails | undefined>(response);
    if (!studio) throw new Error('The studio details could not be loaded.');
    this.isApiOnline = true;
    return studio;
  },

  /** The assets and tickets of the locations the account works at, the most urgent tickets first. */
  async getFacilitySummary(): Promise<{ assets: FacilityAsset[]; tickets: MaintenanceTicketView[]; summary?: Record<string, unknown> }> {
    const [assets, tickets, summary] = await Promise.all(
      ['/facility/assets', '/facility/tickets', '/facility/summary'].map(async (path) =>
        readResponse<unknown>(await apiFetch(path, { signal: AbortSignal.timeout(3000) })))
    );
    if (!Array.isArray(assets) || !Array.isArray(tickets)) throw new Error('The equipment and maintenance data is invalid.');
    this.isApiOnline = true;
    return { assets, tickets, summary: summary as Record<string, unknown> | undefined };
  },

  // Facility work (#73): assets, preventive maintenance, and cleaning rounds.
  getFacilityAssets: (): Promise<FacilityAsset[]> => getJson('/facility/assets'),
  createFacilityAsset: (details: FacilityAssetDetails): Promise<FacilityAsset> => sendJson('POST', '/facility/assets', details),
  updateFacilityAsset: (id: string, details: FacilityAssetDetails): Promise<FacilityAsset> =>
    sendJson('PUT', `/facility/assets/${encodeURIComponent(id)}`, details),
  getMaintenanceSchedules: (): Promise<MaintenanceScheduleView[]> => getJson('/facility/schedules'),
  createMaintenanceSchedule: (details: MaintenanceScheduleDetails): Promise<MaintenanceScheduleView> => sendJson('POST', '/facility/schedules', details),
  updateMaintenanceSchedule: (id: string, details: MaintenanceScheduleDetails): Promise<MaintenanceScheduleView> =>
    sendJson('PUT', `/facility/schedules/${encodeURIComponent(id)}`, details),
  completeMaintenanceSchedule: (id: string, request: MaintenanceCompletionRequest): Promise<MaintenanceScheduleView> =>
    sendJson('POST', `/facility/schedules/${encodeURIComponent(id)}/complete`, request),
  getHygieneBoard: (): Promise<HygieneBoard> => getJson('/facility/hygiene'),
  createHygieneArea: (details: HygieneAreaDetails): Promise<HygieneAreaStatus> => sendJson('POST', '/facility/hygiene/areas', details),
  updateHygieneArea: (id: string, details: HygieneAreaDetails): Promise<HygieneAreaStatus> =>
    sendJson('PUT', `/facility/hygiene/areas/${encodeURIComponent(id)}`, details),
  logHygieneClean: (request: HygieneLogRequest): Promise<HygieneLog> => sendJson('POST', '/facility/hygiene/logs', request),

  // Loyalty and perks (#74).
  getMyLoyalty: (): Promise<MemberLoyalty> => getJson('/loyalty/me'),
  getPerks: (): Promise<Perk[]> => getJson('/loyalty/perks'),
  createPerk: (details: PerkDetails): Promise<Perk> => sendJson('POST', '/loyalty/perks', details),
  updatePerk: (id: string, details: PerkDetails): Promise<Perk> => sendJson('PUT', `/loyalty/perks/${encodeURIComponent(id)}`, details),
  redeemPerk: (id: string): Promise<PerkCoupon> => sendJson('POST', `/loyalty/perks/${encodeURIComponent(id)}/redeem`, {}),
  checkCoupon: (code: string): Promise<CouponCheck> => sendJson('POST', '/loyalty/coupons/check', { code }),
  getMemberLoyalty: (memberId: string): Promise<MemberLoyalty> => getJson(`/loyalty/members/${encodeURIComponent(memberId)}`),
  adjustPoints: (memberId: string, adjustment: PointsAdjustment): Promise<MemberLoyalty> =>
    sendJson('POST', `/loyalty/members/${encodeURIComponent(memberId)}/adjust`, adjustment),

  // Recovery slots, personal training, and the no-show policy (#72).
  getMyOfferings: (): Promise<MemberOfferings> => getJson('/offerings/me'),
  getMemberOfferings: (memberId: string): Promise<MemberOfferings> => getJson(`/offerings/members/${encodeURIComponent(memberId)}`),
  /** The studio's five tiers, rupee prices (GST included), and GSTIN. */
  getMembershipPricing: (): Promise<MembershipPricing> => getJson('/membership-plans'),
  saveMembershipPricing: (pricing: MembershipPricingUpdate): Promise<MembershipPricing> => sendJson('PUT', '/membership-plans', pricing),
  /** The studio's own waiver (admins). */
  getStudioWaiver: (): Promise<StudioWaiver> => getJson('/waiver'),
  // Online payments through the studio's own Razorpay account (Phase 7).
  getPaymentSettings: (): Promise<PaymentGatewayStatus> => getJson('/payments/settings'),
  /** Razorpay checks the keys first, so this can take a few seconds. */
  connectPayments: async (keys: PaymentGatewayConnect): Promise<PaymentGatewayStatus> => readResponse<PaymentGatewayStatus>(await apiFetch('/payments/settings', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(keys), signal: AbortSignal.timeout(15_000)
  })),
  disconnectPayments: async (): Promise<PaymentGatewayStatus> =>
    readResponse<PaymentGatewayStatus>(await apiFetch('/payments/settings', { method: 'DELETE', signal: AbortSignal.timeout(4000) })),
  getPaymentOptions: (): Promise<PaymentOptions> => getJson('/payments/options'),
  /** Creates the Razorpay order, which can take a few seconds. */
  startPaymentCheckout: async (request: PaymentCheckoutRequest): Promise<PaymentCheckout> => readResponse<PaymentCheckout>(await apiFetch('/payments/checkout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(15_000)
  })),
  confirmPayment: async (confirmation: PaymentConfirmation): Promise<{ payment: MemberPayment; member: Member }> =>
    readResponse<{ payment: MemberPayment; member: Member }>(await apiFetch('/payments/confirm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(confirmation), signal: AbortSignal.timeout(15_000)
    })),
  /** Creates the Razorpay subscription, which can take a few seconds. */
  startAutopay: async (): Promise<AutopayCheckout> => readResponse<AutopayCheckout>(await apiFetch('/payments/autopay', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15_000)
  })),
  confirmAutopay: async (confirmation: AutopayConfirmation): Promise<Member> => readResponse<Member>(await apiFetch('/payments/autopay/confirm', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(confirmation), signal: AbortSignal.timeout(15_000)
  })),
  /** The studio a subdomain or a studio's own domain serves, or null when no studio uses the host (#78). */
  findHostStudio: async (host: string): Promise<string | null> => {
    const response = await apiFetch(`/public/hosts/${encodeURIComponent(host)}`, { signal: AbortSignal.timeout(4000) });
    return response.status === 404 ? null : (await readResponse<HostStudio>(response)).slug;
  },
  /** Where the studio's app can be reached, and its own domains (admins). */
  getStudioAddress: (): Promise<StudioAddress> => getJson('/studio/domains'),
  addStudioDomain: (domain: string): Promise<StudioDomain> => sendJson('POST', '/studio/domains', { domain }),
  /** Looks for the domain's TXT record, which can take a few seconds. */
  verifyStudioDomain: async (domain: string): Promise<StudioDomain> => readResponse<StudioDomain>(await apiFetch(`/studio/domains/${encodeURIComponent(domain)}/verify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15_000)
  })),
  removeStudioDomain: async (domain: string): Promise<void> => {
    await readResponse<null>(await apiFetch(`/studio/domains/${encodeURIComponent(domain)}`, { method: 'DELETE', signal: AbortSignal.timeout(4000) }));
  },
  /** Whether email and SMS are set up, and the studio's latest messages (admins). */
  getStudioMessages: (): Promise<StudioMessages> => getJson('/notifications'),
  /** A member's online payments, newest first (staff). */
  getMemberPayments: (memberId: string): Promise<MemberPayment[]> => getJson(`/payments?memberId=${encodeURIComponent(memberId)}`),
  /** Asks Razorpay for the refund, which can take a few seconds (admins). */
  refundPayment: async (paymentId: string, request: PaymentRefundRequest): Promise<{ payment: MemberPayment; member: Member | null }> =>
    readResponse<{ payment: MemberPayment; member: Member | null }>(await apiFetch(`/payments/${encodeURIComponent(paymentId)}/refund`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(15_000)
    })),
  /** Members turn off their own; staff name the member. */
  stopAutopay: async (memberId?: string): Promise<Member> => readResponse<Member>(await apiFetch(
    memberId ? `/payments/autopay?memberId=${encodeURIComponent(memberId)}` : '/payments/autopay',
    { method: 'DELETE', signal: AbortSignal.timeout(15_000) }
  )),
  saveStudioWaiver: (text: string): Promise<StudioWaiver> => sendJson('PUT', '/waiver', { text }),
  getOfferingPolicy: (): Promise<OfferingPolicy> => getJson('/offerings/policy'),
  saveOfferingPolicy: (policy: OfferingPolicy): Promise<OfferingPolicy> => sendJson('PUT', '/offerings/policy', policy),
  getRecoveryServices: (): Promise<RecoveryService[]> => getJson('/offerings/recovery'),
  createRecoveryService: (details: RecoveryServiceDetails): Promise<RecoveryService> => sendJson('POST', '/offerings/recovery', details),
  updateRecoveryService: (id: string, details: RecoveryServiceDetails): Promise<RecoveryService> =>
    sendJson('PUT', `/offerings/recovery/${encodeURIComponent(id)}`, details),
  getRecoverySlots: (serviceId: string, date: string): Promise<RecoverySlot[]> =>
    getJson(`/offerings/recovery/${encodeURIComponent(serviceId)}/slots?date=${encodeURIComponent(date)}`),
  bookRecoverySlot: (serviceId: string, date: string, startTime: string): Promise<RecoveryBookingView> =>
    sendJson('POST', `/offerings/recovery/${encodeURIComponent(serviceId)}/book`, { date, startTime }),
  getRecoveryBookings: (date: string): Promise<RecoveryBookingView[]> => getJson(`/offerings/recovery/bookings?date=${encodeURIComponent(date)}`),
  cancelRecoveryBooking: (id: string): Promise<RecoveryBookingView> => sendJson('POST', `/offerings/recovery/bookings/${encodeURIComponent(id)}/cancel`, {}),
  markRecoveryBooking: (id: string, status: 'attended' | 'no-show'): Promise<RecoveryBookingView> =>
    sendJson('PATCH', `/offerings/recovery/bookings/${encodeURIComponent(id)}`, { status }),
  grantPtCredits: (grant: PtCreditGrant): Promise<MemberOfferings> => sendJson('POST', '/offerings/pt/credits', grant),
  /** Sessions from today on. */
  getPtSessions: (): Promise<PtSessionView[]> => getJson('/offerings/pt/sessions'),
  bookPtSession: (request: PtSessionRequest): Promise<PtSessionView> => sendJson('POST', '/offerings/pt/sessions', request),
  cancelPtSession: (id: string): Promise<PtSessionView> => sendJson('POST', `/offerings/pt/sessions/${encodeURIComponent(id)}/cancel`, {}),
  markPtSession: (id: string, status: 'attended' | 'no-show'): Promise<PtSessionView> =>
    sendJson('PATCH', `/offerings/pt/sessions/${encodeURIComponent(id)}`, { status }),

  // Network: roaming rules, the usage ledger, and agreements with other studios (#75).
  getMyNetwork: (): Promise<MemberNetwork> => getJson('/network/me'),
  /** A partner studio's waiver, accepted before a first visit there (member). */
  getPartnerWaiver: (agreementId: string): Promise<PartnerWaiver> => getJson(`/network/partners/${encodeURIComponent(agreementId)}/waiver`),
  acceptPartnerWaiver: (agreementId: string, acceptance: PartnerWaiverAcceptance): Promise<PartnerWaiver> =>
    sendJson('POST', `/network/partners/${encodeURIComponent(agreementId)}/waiver`, acceptance),
  getRoamingRules: (): Promise<RoamingRule[]> => getJson('/network/rules'),
  createRoamingRule: (details: RoamingRuleDetails): Promise<RoamingRule> => sendJson('POST', '/network/rules', details),
  updateRoamingRule: (id: string, details: RoamingRuleDetails): Promise<RoamingRule> => sendJson('PUT', `/network/rules/${encodeURIComponent(id)}`, details),
  setHomeLocation: (memberId: string, locationId: string): Promise<Member> =>
    sendJson('PUT', `/network/members/${encodeURIComponent(memberId)}/home`, { locationId }),
  getNetworkLedger: (month: string): Promise<NetworkLedger> => getJson(`/network/visits?month=${encodeURIComponent(month)}`),
  getAgreements: (): Promise<NetworkAgreement[]> => getJson('/network/agreements'),
  proposeAgreement: (partnerSlug: string, terms: RoamingTerms): Promise<NetworkAgreement> => sendJson('POST', '/network/agreements', { partnerSlug, terms }),
  acceptAgreement: (id: string, terms: RoamingTerms): Promise<NetworkAgreement> =>
    sendJson('POST', `/network/agreements/${encodeURIComponent(id)}/accept`, { terms }),
  setAgreementTerms: (id: string, terms: RoamingTerms): Promise<NetworkAgreement> =>
    sendJson('PUT', `/network/agreements/${encodeURIComponent(id)}/terms`, { terms }),
  endAgreement: (id: string): Promise<NetworkAgreement> => sendJson('POST', `/network/agreements/${encodeURIComponent(id)}/end`, {}),

  async downloadCustomerExport(): Promise<Blob> {
    return this.downloadAdminFile('/support/export');
  },

  async downloadSupportDiagnostics(): Promise<Blob> {
    return this.downloadAdminFile('/support/diagnostics');
  },

  async downloadAdminFile(path: string): Promise<Blob> {
    const response = await apiFetch(path, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) {
      const json = await response.json().catch(() => null);
      throw new Error(json?.error || `Request failed (${response.status})`);
    }
    this.isApiOnline = true;
    return response.blob();
  },

  async getEnrollmentPlans(): Promise<EnrollmentPlan[]> {
    const response = await apiFetch(publicPath('/enrollments/plans'), { signal: AbortSignal.timeout(3000) });
    const plans = await readResponse<EnrollmentPlan[]>(response);
    if (!Array.isArray(plans)) throw new Error('The membership plans could not be loaded.');
    this.isApiOnline = true;
    return plans;
  },

  /** The waiver the member signs. Only the studio's own text will do, so there is no substitute when it is missing. */
  async getEnrollmentWaiver(): Promise<EnrollmentWaiver> {
    const response = await apiFetch(publicPath('/enrollments/waiver'), { signal: AbortSignal.timeout(3000) });
    const waiver = await readResponse<Partial<EnrollmentWaiver> | undefined>(response);
    if (typeof waiver?.text !== 'string' || typeof waiver.version !== 'string') {
      throw new Error('The enrollment waiver could not be loaded.');
    }
    return waiver as EnrollmentWaiver;
  },

  async submitEnrollment(submission: EnrollmentSubmission): Promise<EnrollmentResult> {
    const res = await apiFetch(publicPath('/enrollments'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(submission),
      signal: AbortSignal.timeout(8000)
    });
    const result = await readResponse<EnrollmentResult>(res);
    csrfToken = result.csrfToken;
    this.isApiOnline = true;
    return result;
  },

  /** The active classes of the studio the address names, with their open spots right now. */
  async getClasses(): Promise<ScheduledClass[]> {
    const response = await apiFetch(publicPath('/classes'), { signal: AbortSignal.timeout(4000) });
    return readResponse<ScheduledClass[]>(response);
  },

  /** The member's bookings and waitlist places in classes the studio has cancelled. */
  async getCancelledClasses(): Promise<CancelledClassNotice[]> {
    const response = await apiFetch('/classes/cancelled/me', { signal: AbortSignal.timeout(4000) });
    return readResponse<CancelledClassNotice[]>(response);
  },

  async getClassPlan(): Promise<ClassPlan> {
    const response = await apiFetch('/schedule', { signal: AbortSignal.timeout(8000) });
    return readResponse<ClassPlan>(response);
  },

  createClass(details: ClassDetails): Promise<StudioClass> {
    return changeSchedule('POST', '/classes', details);
  },

  updateClass(id: string, details: ClassDetails): Promise<StudioClass> {
    return changeSchedule('PUT', `/classes/${encodeURIComponent(id)}`, details);
  },

  setClassStatus(id: string, status: 'active' | 'cancelled'): Promise<StudioClass> {
    return changeSchedule('PATCH', `/classes/${encodeURIComponent(id)}/status`, { status });
  },

  createRoom(room: { name: string; locationId?: string }): Promise<Room> {
    return changeSchedule('POST', '/rooms', room);
  },

  updateRoom(id: string, room: Pick<Room, 'name' | 'active'>): Promise<Room> {
    return changeSchedule('PUT', `/rooms/${encodeURIComponent(id)}`, room);
  },

  createInstructor(instructor: Pick<Instructor, 'name' | 'specialties'>): Promise<Instructor> {
    return changeSchedule('POST', '/instructors', instructor);
  },

  updateInstructor(id: string, instructor: Pick<Instructor, 'name' | 'specialties' | 'active'>): Promise<Instructor> {
    return changeSchedule('PUT', `/instructors/${encodeURIComponent(id)}`, instructor);
  },

  requestSubstitute(request: { classId: string; date: string; substituteId?: string }): Promise<ClassSubstitution> {
    return changeSchedule('POST', '/substitutions', request);
  },

  updateSubstitution(id: string, change: { status: ClassSubstitution['status']; substituteId?: string }): Promise<ClassSubstitution> {
    return changeSchedule('PATCH', `/substitutions/${encodeURIComponent(id)}`, change);
  },

  async bookClass(classId: string): Promise<void> {
    const response = await apiFetch(`/classes/${encodeURIComponent(classId)}/book`, {
      method: 'POST',
      signal: AbortSignal.timeout(3000)
    });
    await readResponse<unknown>(response);
  },

  async cancelClass(classId: string): Promise<void> {
    const response = await apiFetch(`/classes/${encodeURIComponent(classId)}/cancel`, {
      method: 'POST',
      signal: AbortSignal.timeout(3000)
    });
    await readResponse<unknown>(response);
  },

  async getClassBookings(): Promise<string[]> {
    const response = await apiFetch('/classes/bookings/me', { signal: AbortSignal.timeout(3000) });
    return readResponse<string[]>(response);
  },

  async joinWaitlist(classId: string): Promise<{ classId: string; position: number }> {
    const response = await apiFetch(`/classes/${encodeURIComponent(classId)}/waitlist`, {
      method: 'POST',
      signal: AbortSignal.timeout(4000)
    });
    const data = await readResponse<{ classId: string; position: number }>(response);
    this.isApiOnline = true;
    return data;
  },

  async leaveWaitlist(classId: string): Promise<void> {
    const response = await apiFetch(`/classes/${encodeURIComponent(classId)}/waitlist`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(4000)
    });
    await readResponse<unknown>(response);
    this.isApiOnline = true;
  },

  async getMyWaitlistedClasses(): Promise<string[]> {
    const response = await apiFetch('/classes/waitlist/me', { signal: AbortSignal.timeout(3000) });
    return readResponse<string[]>(response);
  },

  /** Which wallets this server can issue passes for (members). */
  getWalletOptions: (): Promise<WalletOptions> => getJson('/wallet/options'),
  /** The Apple Wallet pass's address; the browser downloads it with the member's session. */
  appleWalletUrl: `${API_BASE_URL}/wallet/apple`,
  getGoogleWalletLink: (): Promise<GoogleWalletLink> => sendJson('POST', '/wallet/google', {}),
  /** Withdraws a member's wallet passes, as when a phone is lost (staff). */
  async withdrawWalletPasses(memberId: string): Promise<{ withdrawn: number }> {
    return readResponse<{ withdrawn: number }>(await apiFetch(`/wallet/members/${encodeURIComponent(memberId)}`, { method: 'DELETE', signal: AbortSignal.timeout(4000) }));
  },
  /** The orientation times on offer from today on, with their bookings (staff). */
  getOrientationSlots: (): Promise<OrientationSlot[]> => getJson('/orientations/slots'),
  addOrientationSlot: (slot: OrientationSlotRequest): Promise<OrientationSlot> => sendJson('POST', '/orientations/slots', slot),
  async withdrawOrientationSlot(id: string): Promise<void> {
    await readResponse<null>(await apiFetch(`/orientations/slots/${encodeURIComponent(id)}`, { method: 'DELETE', signal: AbortSignal.timeout(4000) }));
  },
  /** The orientation times still free (members). */
  getOpenOrientationSlots: (): Promise<OrientationSlot[]> => getJson('/orientations/slots/open'),
  bookOrientationSlot: (id: string, notes: string): Promise<OrientationRequest> => sendJson('POST', `/orientations/slots/${encodeURIComponent(id)}/book`, { notes }),

  async getMyOrientationRequests(): Promise<OrientationRequest[]> {
    const response = await apiFetch('/orientations/me', { signal: AbortSignal.timeout(3000) });
    return readResponse<OrientationRequest[]>(response);
  },

  async createOrientationRequest(input: { preferredDate: string; preferredTime: string; notes: string }): Promise<OrientationRequest> {
    const response = await apiFetch('/orientations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<OrientationRequest>(response);
  },

  async cancelOrientationRequest(id: string): Promise<OrientationRequest> {
    const response = await apiFetch(`/orientations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<OrientationRequest>(response);
  },

  async getOrientationRequests(): Promise<OrientationRequest[]> {
    const response = await apiFetch('/orientations', { signal: AbortSignal.timeout(3000) });
    return readResponse<OrientationRequest[]>(response);
  },

  async updateOrientationRequestStatus(id: string, status: 'confirmed' | 'declined'): Promise<OrientationRequest> {
    const response = await apiFetch(`/orientations/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<OrientationRequest>(response);
  },

  async reviewMemberDuplicate(id: string, status: 'reviewed' | 'review_required'): Promise<Member> {
    const response = await apiFetch(`/members/${encodeURIComponent(id)}/duplicate-review`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<Member>(response);
  },

  /** The studio's plan, its limits, and how much of them is used. Administrators only. */
  async getPlanSummary(): Promise<TenantPlanSummary> {
    const response = await apiFetch('/plan', { signal: AbortSignal.timeout(3000) });
    return readResponse<TenantPlanSummary>(response);
  },

  /** The studio's sites, the main one first. */
  async getLocations(): Promise<StudioLocation[]> {
    const response = await apiFetch('/locations', { signal: AbortSignal.timeout(3000) });
    return readResponse<StudioLocation[]>(response);
  },

  async createLocation(input: LocationCreate): Promise<StudioLocation> {
    const response = await apiFetch('/locations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<StudioLocation>(response);
  },

  async updateLocation(id: string, changes: LocationUpdate): Promise<StudioLocation> {
    const response = await apiFetch(`/locations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
      signal: AbortSignal.timeout(4000)
    });
    return readResponse<StudioLocation>(response);
  }
};
