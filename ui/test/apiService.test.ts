import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BRANDING } from '../src/branding/branding';
import { INITIAL_STUDIO_DETAILS } from './sample-data';
import { apiService } from '../src/services/apiService';
import { fail, makeMember, makeUser, mockFetch, ok, requests } from './helpers';

const member = makeMember();

beforeEach(() => {
  apiService.setCsrfToken(null);
  apiService.isApiOnline = false;
});

afterEach(() => {
  apiService.setCsrfToken(null);
});

describe('the studio address', () => {
  it('sends public calls to the studio the address names', async () => {
    window.history.replaceState(null, '', '/t/tenant-b');
    const fetch = mockFetch({ 'GET /public/t/tenant-b/branding': ok(DEFAULT_BRANDING) });
    expect(await apiService.getBranding()).toEqual(DEFAULT_BRANDING);
    expect(String(fetch.mock.calls[0][0])).toMatch(/\/public\/t\/tenant-b\/branding$/);
  });

  it('tells whether a studio is registered at the address', async () => {
    mockFetch({ 'GET /public/t/studio/branding': ok(DEFAULT_BRANDING) });
    expect(await apiService.studioAvailability()).toBe('available');
    mockFetch({ 'GET /public/t/studio/branding': fail('Studio not found', 404) });
    expect(await apiService.studioAvailability()).toBe('missing');
    mockFetch({ 'GET /public/t/studio/branding': fail('This studio is no longer available', 410) });
    expect(await apiService.studioAvailability()).toBe('closed');
    // Offline: the address may be right; the app shows its offline state instead.
    mockFetch({ 'GET /public/t/studio/branding': { networkError: true } });
    expect(await apiService.studioAvailability()).toBe('available');
  });
});

describe('base URL', () => {
  async function loadWith(env: Record<string, string | boolean>) {
    vi.resetModules();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value as string);
    return (await import('../src/services/apiService')).apiService.baseUrl;
  }

  it('uses VITE_API_URL when set, else localhost in development, else same-origin /api', async () => {
    expect(await loadWith({ VITE_API_URL: 'https://api.example.com/api' })).toBe('https://api.example.com/api');
    expect(await loadWith({ VITE_API_URL: '', DEV: true })).toBe('http://localhost:5000/api');
    expect(await loadWith({ VITE_API_URL: '', DEV: false })).toBe('/api');
  });
});

describe('requests and the response envelope', () => {
  it('sends cookies, and the CSRF token on mutations only', async () => {
    const fetch = mockFetch({ 'GET /members/MEM-T1': ok(member), 'PUT /members/MEM-T1': ok(member) });
    apiService.setCsrfToken('csrf-1');
    await apiService.getMember('MEM-T1');
    await apiService.updateMember('MEM-T1', { name: 'x' });
    const [getInit, putInit] = fetch.mock.calls.map(([, init]) => init as RequestInit);
    expect(getInit.credentials).toBe('include');
    expect(new Headers(getInit.headers).get('X-CSRF-Token')).toBeNull();
    expect(new Headers(putInit.headers).get('X-CSRF-Token')).toBe('csrf-1');
  });

  it('throws the API error, or a status message when there is none', async () => {
    mockFetch({ 'GET /members/A': fail('Member A not found', 404), 'GET /members/B': { status: 500, body: {} }, 'GET /members/C': { status: 200, body: { success: false } } });
    await expect(apiService.getMember('A')).rejects.toThrow('Member A not found');
    await expect(apiService.getMember('B')).rejects.toThrow('Request failed (500)');
    await expect(apiService.getMember('C')).rejects.toThrow('Request failed (200)');
  });

  it('reports the status when the answer is not JSON, such as an error page from a proxy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 })));
    await expect(apiService.getMembers()).rejects.toThrow('Request failed (502)');
  });

  it('explains when the API cannot be reached or does not answer in time, and marks it offline', async () => {
    apiService.isApiOnline = true;
    mockFetch({ 'GET /members': { networkError: true } });
    await expect(apiService.getMembers()).rejects.toThrow('The studio service could not be reached. Check your connection and try again.');
    expect(apiService.isApiOnline).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('signal timed out', 'TimeoutError'); }));
    await expect(apiService.getMembers()).rejects.toThrow('The studio service did not answer in time. Please try again.');
  });
});

describe('session', () => {
  it('signs in, stores the CSRF token, and signs out', async () => {
    const fetch = mockFetch({
      'POST /public/t/studio/auth/login': ok({ user: makeUser('admin'), csrfToken: 'csrf-login', tenantSlug: 'studio' }),
      'POST /auth/logout': ok(undefined),
      'GET /auth/me': ok({ user: makeUser('admin'), csrfToken: 'csrf-me', tenantSlug: 'studio' })
    });
    const session = await apiService.login('a@b.co', 'pw');
    expect(session.user.role).toBe('admin');
    expect(apiService.isApiOnline).toBe(true);
    await apiService.logout();
    expect(new Headers((fetch.mock.calls[1][1] as RequestInit).headers).get('X-CSRF-Token')).toBe('csrf-login');
    await apiService.getCurrentUser();
    await apiService.logout();
    expect(new Headers((fetch.mock.calls[3][1] as RequestInit).headers).get('X-CSRF-Token')).toBe('csrf-me');
  });

  it('reports no session on 401', async () => {
    mockFetch({ 'GET /auth/me': fail('Authentication required', 401) });
    expect(await apiService.getCurrentUser()).toBeNull();
  });
});

describe('branding', () => {
  it('loads branding, or returns null when it cannot', async () => {
    mockFetch({ 'GET /public/t/studio/branding': ok(DEFAULT_BRANDING) });
    expect(await apiService.getBranding()).toEqual(DEFAULT_BRANDING);
    mockFetch({ 'GET /public/t/studio/branding': { networkError: true } });
    expect(await apiService.getBranding()).toBeNull();
  });

  it('saves branding', async () => {
    const fetch = mockFetch({ 'PUT /branding': ok(DEFAULT_BRANDING) });
    expect(await apiService.updateBranding(DEFAULT_BRANDING)).toEqual(DEFAULT_BRANDING);
    expect(JSON.parse((fetch.mock.calls[0][1] as RequestInit).body as string)).toEqual(DEFAULT_BRANDING);
  });
});

describe('health', () => {
  it('reports online, offline (error status), and offline (network error)', async () => {
    mockFetch({ 'GET /health': { status: 200, body: { status: 'online' } } });
    expect(await apiService.checkHealth()).toBe(true);
    expect(apiService.isApiOnline).toBe(true);
    mockFetch({ 'GET /health': { status: 503, body: {} } });
    expect(await apiService.checkHealth()).toBe(false);
    mockFetch({ 'GET /health': { networkError: true } });
    expect(await apiService.checkHealth()).toBe(false);
    expect(apiService.isApiOnline).toBe(false);
  });
});

describe('members', () => {
  it('lists members with only the filters that narrow the list', async () => {
    const fetch = mockFetch({ 'GET /members': ok([member]) });
    expect(await apiService.getMembers()).toEqual([member]);
    await apiService.getMembers({ search: 'ann', tier: 'Gold', status: 'active', payment: 'paid' });
    await apiService.getMembers({ search: '', tier: 'ALL', status: 'ALL', payment: 'ALL' });
    const urls = fetch.mock.calls.map(([input]) => new URL(String(input)).search);
    expect(urls).toEqual(['', '?search=ann&tier=Gold&status=active&payment=paid', '']);
  });

  it('calls the member endpoints with the expected methods and bodies', async () => {
    const fetch = mockFetch({
      'PUT /members/MEM-T1': ok(member),
      'DELETE /members/MEM-T1': ok(undefined),
      'POST /members/MEM-T1/renew': ok(member),
      'POST /members/MEM-T1/freeze': ok(member),
      'POST /members/MEM-T1/resume': ok(member),
      'POST /members/MEM-T1/upgrade': ok(member),
      'POST /members/MEM-T1/downgrade': ok(member),
      'POST /members/MEM-T1/cancel': ok(member),
      'POST /members/MEM-T1/cancel-plan-change': ok(member),
      'POST /members/MEM-T1/activate': ok(member),
      'POST /members/MEM-T1/check-in': ok(member),
      'PATCH /members/MEM-T1/duplicate-review': ok(member)
    });
    await apiService.updateMember('MEM-T1', { name: 'n' });
    await apiService.deleteMember('MEM-T1');
    await apiService.quickRenew('MEM-T1');
    await apiService.quickRenew('MEM-T1', 3);
    await apiService.freezeMembership('MEM-T1', { endDate: '2027-01-01', reason: 'travel' });
    await apiService.resumeMembership('MEM-T1');
    await apiService.upgradeMembership('MEM-T1', 'VIP');
    await apiService.downgradeMembership('MEM-T1', 'Basic');
    await apiService.cancelMembership('MEM-T1', { reason: 'price', retentionOffer: 'declined' });
    await apiService.cancelMembership('MEM-T1', undefined as never);
    await apiService.cancelScheduledPlanChange('MEM-T1');
    await apiService.activateMember('MEM-T1');
    await apiService.checkIn('MEM-T1', 'Pool');
    await apiService.reviewMemberDuplicate('MEM-T1', 'reviewed');
    const bodies = fetch.mock.calls.map(([, init]) => (init as RequestInit).body ? JSON.parse((init as RequestInit).body as string) : null);
    expect(bodies).toEqual([
      { name: 'n' }, null, { months: 1, offlinePaymentConfirmed: true }, { months: 3, offlinePaymentConfirmed: true },
      { endDate: '2027-01-01', reason: 'travel' }, null, { tier: 'VIP' }, { tier: 'Basic' },
      { reason: 'price', retentionOffer: 'declined' }, {}, null, { offlinePaymentConfirmed: true }, { activity: 'Pool' }, { status: 'reviewed' }
    ]);
    expect(apiService.isApiOnline).toBe(true);
  });
});

describe('studio and facility', () => {
  it('loads studio details and keeps no copy in the browser', async () => {
    mockFetch({ 'GET /public/t/studio/studio': ok({ ...INITIAL_STUDIO_DETAILS, name: 'Live Studio' }) });
    expect((await apiService.getStudioDetails()).name).toBe('Live Studio');
    expect(apiService.isApiOnline).toBe(true);
    expect(localStorage).toHaveLength(0);
  });

  it('fails, without sample or older data, when the studio cannot be loaded', async () => {
    mockFetch({ 'GET /public/t/studio/studio': ok(INITIAL_STUDIO_DETAILS) });
    await apiService.getStudioDetails();
    mockFetch({ 'GET /public/t/studio/studio': { networkError: true } });
    await expect(apiService.getStudioDetails()).rejects.toThrow('could not be reached');
    expect(apiService.isApiOnline).toBe(false);
    mockFetch({ 'GET /public/t/studio/studio': fail('Studio information not found', 404) });
    await expect(apiService.getStudioDetails()).rejects.toThrow('Studio information not found');
    mockFetch({ 'GET /public/t/studio/studio': { status: 200, body: { success: true } } });
    await expect(apiService.getStudioDetails()).rejects.toThrow('The studio details could not be loaded.');
  });

  it('loads facility data, tolerating a missing summary', async () => {
    mockFetch({ 'GET /facility/assets': ok([{ id: 'A' }]), 'GET /facility/tickets': ok([{ id: 'T' }]), 'GET /facility/summary': ok({ totalAssets: 1 }) });
    expect(await apiService.getFacilitySummary()).toEqual({ assets: [{ id: 'A' }], tickets: [{ id: 'T' }], summary: { totalAssets: 1 } });
    mockFetch({ 'GET /facility/assets': ok([]), 'GET /facility/tickets': ok([]), 'GET /facility/summary': ok(undefined) });
    expect(await apiService.getFacilitySummary()).toEqual({ assets: [], tickets: [], summary: undefined });
  });

  it.each([
    ['a request fails', ok([]), fail('Tickets are down', 500), 'Tickets are down'],
    ['the equipment list is missing', ok(null), ok([]), 'The equipment and maintenance data is invalid.'],
    ['the ticket list is missing', ok([]), ok('x'), 'The equipment and maintenance data is invalid.']
  ])('fails instead of reporting no tickets when %s', async (_label, assets, tickets, message) => {
    mockFetch({ 'GET /facility/assets': assets, 'GET /facility/tickets': tickets, 'GET /facility/summary': ok({}) });
    await expect(apiService.getFacilitySummary()).rejects.toThrow(message);
  });
});

describe('facility work', () => {
  it('reads and changes assets, maintenance schedules, and cleaning rounds at their addresses', async () => {
    const echo = ({ body }: { body: unknown }) => ok(body ?? 'read');
    const fetch = mockFetch({
      'GET /facility/assets': echo, 'POST /facility/assets': echo, 'PUT /facility/assets/A%201': echo,
      'GET /facility/schedules': echo, 'POST /facility/schedules': echo, 'PUT /facility/schedules/S1': echo, 'POST /facility/schedules/S1/complete': echo,
      'GET /facility/hygiene': echo, 'POST /facility/hygiene/areas': echo, 'PUT /facility/hygiene/areas/H1': echo, 'POST /facility/hygiene/logs': echo
    });
    const asset = { tagCode: 'T' } as never;
    const schedule = { title: 'S' } as never;
    expect(await apiService.getFacilityAssets()).toBe('read');
    expect(await apiService.createFacilityAsset(asset)).toEqual({ tagCode: 'T' });
    expect(await apiService.updateFacilityAsset('A 1', asset)).toEqual({ tagCode: 'T' });
    expect(await apiService.getMaintenanceSchedules()).toBe('read');
    expect(await apiService.createMaintenanceSchedule(schedule)).toEqual({ title: 'S' });
    expect(await apiService.updateMaintenanceSchedule('S1', schedule)).toEqual({ title: 'S' });
    expect(await apiService.completeMaintenanceSchedule('S1', { checkedItems: ['a'] })).toEqual({ checkedItems: ['a'] });
    expect(await apiService.getHygieneBoard()).toBe('read');
    expect(await apiService.createHygieneArea({ name: 'Lockers', intervalMinutes: 60 })).toEqual({ name: 'Lockers', intervalMinutes: 60 });
    expect(await apiService.updateHygieneArea('H1', { name: 'L', intervalMinutes: 30, active: false })).toMatchObject({ active: false });
    expect(await apiService.logHygieneClean({ areaId: 'H1' })).toEqual({ areaId: 'H1' });
    expect(requests(fetch)).toHaveLength(11);
  });
});

describe('admin downloads', () => {


  it('downloads the export and diagnostics, and reports download errors', async () => {
    mockFetch({ 'GET /support/export': { status: 200, body: { schemaVersion: 1 } }, 'GET /support/diagnostics': { status: 200, body: { ok: true } } });
    expect(await (await apiService.downloadCustomerExport()).text()).toContain('schemaVersion');
    expect(await (await apiService.downloadSupportDiagnostics()).text()).toContain('ok');
    mockFetch({ 'GET /support/export': fail('Forbidden', 403) });
    await expect(apiService.downloadCustomerExport()).rejects.toThrow('Forbidden');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 502 })));
    await expect(apiService.downloadSupportDiagnostics()).rejects.toThrow('Request failed (502)');
  });
});

describe('enrollment', () => {
  it('loads plans and waiver from the API', async () => {
    mockFetch({ 'GET /public/t/studio/enrollments/plans': ok([{ id: 'Gold' }]), 'GET /public/t/studio/enrollments/waiver': ok({ version: 'v2', text: 'Waiver text', legalReviewRequired: true }) });
    expect(await apiService.getEnrollmentPlans()).toEqual([{ id: 'Gold' }]);
    expect((await apiService.getEnrollmentWaiver()).version).toBe('v2');
  });

  it.each([
    ['an error status', fail('Plans are down', 500), fail('Waiver is down', 500), 'Plans are down', 'Waiver is down'],
    ['a network error', { networkError: true }, { networkError: true }, 'could not be reached', 'could not be reached'],
    ['an invalid payload', ok({}), ok({ text: 1 }), 'The membership plans could not be loaded.', 'The enrollment waiver could not be loaded.'],
    ['a waiver without a version', ok({}), ok({ text: 'only text' }), 'The membership plans could not be loaded.', 'The enrollment waiver could not be loaded.'],
    ['a missing waiver', ok({}), ok(undefined), 'The membership plans could not be loaded.', 'The enrollment waiver could not be loaded.']
  ])('fails, without sample plans or a sample waiver, on %s', async (_label, plans, waiver, planError, waiverError) => {
    mockFetch({ 'GET /public/t/studio/enrollments/plans': plans, 'GET /public/t/studio/enrollments/waiver': waiver });
    await expect(apiService.getEnrollmentPlans()).rejects.toThrow(planError);
    await expect(apiService.getEnrollmentWaiver()).rejects.toThrow(waiverError);
  });

  it('submits an enrollment and adopts the new session token', async () => {
    const fetch = mockFetch({ 'POST /public/t/studio/enrollments': ok({ csrfToken: 'csrf-enrolled', member, user: makeUser('member') }, 201), 'POST /auth/logout': ok(undefined) });
    const result = await apiService.submitEnrollment({ name: 'x' } as never);
    expect(result.csrfToken).toBe('csrf-enrolled');
    await apiService.logout();
    expect(new Headers((fetch.mock.calls[1][1] as RequestInit).headers).get('X-CSRF-Token')).toBe('csrf-enrolled');
  });
});

describe('classes, waitlist, orientations, staff, access, and reset', () => {
  it('calls each endpoint and returns its data', async () => {
    const fetch = mockFetch({
      'POST /classes/CLS-1/book': ok({}),
      'POST /classes/CLS-1/cancel': ok({}),
      'GET /classes/bookings/me': ok(['CLS-1']),
      'POST /classes/CLS-1/waitlist': ok({ classId: 'CLS-1', position: 2 }),
      'DELETE /classes/CLS-1/waitlist': ok({}),
      'GET /classes/waitlist/me': ok(['CLS-1']),
      'GET /orientations/me': ok([{ id: 'O1' }]),
      'POST /orientations': ok({ id: 'O2' }, 201),
      'DELETE /orientations/O2': ok({ id: 'O2', status: 'cancelled' }),
      'GET /orientations': ok([{ id: 'O2' }]),
      'PATCH /orientations/O2/status': ok({ id: 'O2', status: 'confirmed' }),
      'GET /auth/users': ok([{ id: 'U1' }]),
      'POST /auth/users': ok({ id: 'U2' }, 201),
      'PATCH /auth/users/U2': ok({ id: 'U2', active: false }),
      'GET /access/pass': ok({ token: 't', expiresAt: 'e' }),
      'POST /access/verify': ok({ accessGranted: true, memberId: 'M', memberName: 'N' })
    });
    await apiService.bookClass('CLS-1');
    await apiService.cancelClass('CLS-1');
    expect(await apiService.getClassBookings()).toEqual(['CLS-1']);
    expect(await apiService.joinWaitlist('CLS-1')).toEqual({ classId: 'CLS-1', position: 2 });
    await apiService.leaveWaitlist('CLS-1');
    expect(await apiService.getMyWaitlistedClasses()).toEqual(['CLS-1']);
    expect(await apiService.getMyOrientationRequests()).toEqual([{ id: 'O1' }]);
    expect(await apiService.createOrientationRequest({ preferredDate: 'd', preferredTime: 't', notes: '' })).toEqual({ id: 'O2' });
    expect((await apiService.cancelOrientationRequest('O2')).status).toBe('cancelled');
    expect(await apiService.getOrientationRequests()).toEqual([{ id: 'O2' }]);
    expect((await apiService.updateOrientationRequestStatus('O2', 'confirmed')).status).toBe('confirmed');
    expect(await apiService.getStaffAccounts()).toEqual([{ id: 'U1' }]);
    expect(await apiService.createStaffAccount({ email: 'e', password: 'p', role: 'staff' })).toEqual({ id: 'U2' });
    expect((await apiService.updateStaffAccount('U2', { active: false })).active).toBe(false);
    expect(await apiService.getAccessPass()).toEqual({ token: 't', expiresAt: 'e' });
    expect((await apiService.verifyAccessPass('t')).accessGranted).toBe(true);
    expect(requests(fetch)).toHaveLength(16);
  });

});

describe('the class schedule', () => {
  it('reads the live classes of the studio the address names, and the member\'s cancelled ones', async () => {
    window.history.replaceState(null, '', '/t/tenant-b');
    mockFetch({ 'GET /public/t/tenant-b/classes': ok([{ id: 'CLS-1' }]), 'GET /classes/cancelled/me': ok([{ classId: 'CLS-2' }]) });
    expect(await apiService.getClasses()).toEqual([{ id: 'CLS-1' }]);
    expect(await apiService.getCancelledClasses()).toEqual([{ classId: 'CLS-2' }]);
  });

  it('sends each change to its route, and passes on why one was refused', async () => {
    const sent: unknown[] = [];
    const record = (request: { method: string; url: string; body: unknown }) => {
      sent.push([request.method, new URL(request.url, 'http://localhost').pathname.replace(/^\/api\/schedule/, ''), request.body]);
      return ok({ id: 'saved' });
    };
    mockFetch({
      'GET /schedule': ok({ classes: [] }),
      'POST /schedule/classes': record, 'PUT /schedule/classes/C%201': record, 'PATCH /schedule/classes/C1/status': record,
      'POST /schedule/rooms': record, 'PUT /schedule/rooms/R1': record,
      'POST /schedule/instructors': record, 'PUT /schedule/instructors/I1': record,
      'POST /schedule/substitutions': record, 'PATCH /schedule/substitutions/S1': fail('The class is cancelled', 409)
    });
    const details = { name: 'Flow' } as never;
    expect(await apiService.getClassPlan()).toEqual({ classes: [] });
    expect(await apiService.createClass(details)).toEqual({ id: 'saved' });
    await apiService.updateClass('C 1', details);
    await apiService.setClassStatus('C1', 'cancelled');
    await apiService.createRoom({ name: 'Loft' });
    await apiService.updateRoom('R1', { name: 'Loft', active: false });
    await apiService.createInstructor({ name: 'Asha', specialties: [] });
    await apiService.updateInstructor('I1', { name: 'Asha', specialties: [], active: true });
    await apiService.requestSubstitute({ classId: 'C1', date: '2026-12-28' });
    expect(sent).toEqual([
      ['POST', '/classes', { name: 'Flow' }], ['PUT', '/classes/C%201', { name: 'Flow' }], ['PATCH', '/classes/C1/status', { status: 'cancelled' }],
      ['POST', '/rooms', { name: 'Loft' }], ['PUT', '/rooms/R1', { name: 'Loft', active: false }],
      ['POST', '/instructors', { name: 'Asha', specialties: [] }], ['PUT', '/instructors/I1', { name: 'Asha', specialties: [], active: true }],
      ['POST', '/substitutions', { classId: 'C1', date: '2026-12-28' }]
    ]);
    await expect(apiService.updateSubstitution('S1', { status: 'open' })).rejects.toThrow('The class is cancelled');
  });
});
