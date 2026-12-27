// Onboarding a studio (#25), invitation links (#25, #26), staff invitations (#26), and the first-run checklist (#26).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { AcceptInvite } from '../src/components/AcceptInvite';
import { SetupChecklist } from '../src/components/admin/SetupChecklist';
import { TeamAccessPanel } from '../src/components/admin/TeamAccessPanel';
import { slugFrom } from '../src/components/platform/format';
import { apiService } from '../src/services/apiService';
import { platformService } from '../src/services/platformService';
import { inviteToken, leaveInviteAddress } from '../src/services/tenantAddress';
import type { CreatedTenant, InvitePreview, IssuedInvite, PendingInvite, SetupProgress } from '../src/types';
import { deferred, makePlanSummary, makeStudio, makeUser, mockFetch, ok, requests, makePricing } from './helpers';
import { ADMIN, makeTenant, openConsole, PLANS, SALES } from './platform-helpers';

const TOKEN = 'a'.repeat(43);
const PREVIEW: InvitePreview = { email: 'coach@lotus.test', role: 'staff', studioName: 'Lotus Yoga' };
const issued = (overrides: Partial<IssuedInvite> = {}): IssuedInvite => ({
  id: 'INV-1', email: 'coach@lotus.test', role: 'staff', expiresAt: '2026-12-29T10:00:00.000Z', url: `/t/lotus/invite/${TOKEN}`, ...overrides
});
const pending = (id: string, email: string): PendingInvite => ({ id, email, role: 'staff', expiresAt: '2026-12-29T10:00:00.000Z', createdAt: '2026-12-26T10:00:00.000Z' });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the service calls', () => {
  it('reach the API at the right addresses', async () => {
    window.history.replaceState(null, '', '/t/lotus');
    const signedIn = { user: makeUser('staff'), csrfToken: 'c', tenantSlug: 'lotus', tenantStatus: 'active', isDemo: false };
    const fetch = mockFetch({
      [`GET /public/t/lotus/invites/${TOKEN}`]: ok(PREVIEW),
      [`POST /public/t/lotus/invites/${TOKEN}/accept`]: ok(signedIn, 201),
      'GET /auth/invites': ok([]),
      'POST /auth/invites': ok(issued(), 201),
      'DELETE /auth/invites/INV-1': ok(null),
      'GET /setup': ok({ done: [], dismissed: false }),
      'PUT /setup': ok({ done: ['staff'], dismissed: false })
    });
    expect(await apiService.getInvite(TOKEN)).toEqual(PREVIEW);
    expect(await apiService.acceptInvite(TOKEN, 'long-enough-password')).toEqual(signedIn);
    expect(await apiService.getInvites()).toEqual([]);
    expect(await apiService.inviteStaff({ email: 'coach@lotus.test', role: 'staff' })).toEqual(issued());
    await apiService.withdrawInvite('INV-1');
    expect(await apiService.getSetupProgress()).toEqual({ done: [], dismissed: false });
    expect(await apiService.saveSetupProgress({ done: ['staff'], dismissed: false })).toEqual({ done: ['staff'], dismissed: false });
    expect(requests(fetch)).toHaveLength(7);
    // The session the invitation started sends its CSRF token.
    expect(new Headers(fetch.mock.calls[5 - 1][1]!.headers).get('X-CSRF-Token')).toBe('c');

    const created: CreatedTenant = { tenant: makeTenant(), invite: issued({ role: 'admin' }) };
    const platform = mockFetch({ 'POST /platform/tenants': ok(created, 201) });
    expect(await platformService.createTenant({
      name: 'Iron Works', slug: 'iron-works', planCode: 'GROWTH', ownerEmail: 'o@x.co',
      location: { name: 'Main', address: '', timezone: 'Asia/Kolkata', countryCode: 'IN' }
    })).toEqual(created);
    expect(requests(platform)).toEqual(['POST /platform/tenants']);
  });

  it('reads an invitation link from the address, and leaves it for the studio’s home', () => {
    window.history.replaceState(null, '', `/t/lotus/invite/${TOKEN}`);
    expect(inviteToken()).toBe(TOKEN);
    leaveInviteAddress();
    expect(window.location.pathname).toBe('/t/lotus');
    expect(inviteToken()).toBeNull();
    window.history.replaceState(null, '', '/t/lotus/invite/');
    expect(inviteToken()).toBeNull();
  });

  it('suggests an address from a studio name', () => {
    expect(slugFrom('Lotus Yoga, Pune')).toBe('lotus-yoga-pune');
    expect(slugFrom('  Café Ünïcode!! ')).toBe('cafe-unicode');
    expect(slugFrom(`${'a'.repeat(49)} b`)).toBe('a'.repeat(49));
  });
});

describe('an invitation link', () => {
  it('shows who it is for, checks the two passwords match, and signs the new account in', async () => {
    vi.spyOn(apiService, 'getInvite').mockResolvedValue(PREVIEW);
    const accept = vi.spyOn(apiService, 'acceptInvite').mockResolvedValue({ user: makeUser('staff'), csrfToken: 'c', tenantSlug: 'lotus', tenantStatus: 'active', isDemo: false });
    const onAccepted = vi.fn();
    render(<AcceptInvite token={TOKEN} onAccepted={onAccepted} onLeave={vi.fn()} />);
    expect(screen.getByText('Opening your invitation…')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Join as staff' })).toBeInTheDocument();
    expect(screen.getByText('Lotus Yoga')).toBeInTheDocument();
    expect(screen.getByText(/Choose a password for coach@lotus.test/)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/^Password/), 'long-enough-password');
    await userEvent.type(screen.getByLabelText('Type the password again'), 'long-enough-passwore');
    await userEvent.click(screen.getByRole('button', { name: /create my account/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('The two passwords are not the same.');
    expect(accept).not.toHaveBeenCalled();

    await userEvent.clear(screen.getByLabelText('Type the password again'));
    await userEvent.type(screen.getByLabelText('Type the password again'), 'long-enough-password');
    await userEvent.click(screen.getByRole('button', { name: /create my account/i }));
    expect(accept).toHaveBeenCalledWith(TOKEN, 'long-enough-password');
    await waitFor(() => expect(onAccepted).toHaveBeenCalledWith({ user: makeUser('staff'), csrfToken: 'c', tenantSlug: 'lotus', tenantStatus: 'active', isDemo: false }));
  });

  it('names the role of an administrator and a franchise owner', async () => {
    vi.spyOn(apiService, 'getInvite').mockResolvedValueOnce({ ...PREVIEW, role: 'admin' }).mockResolvedValueOnce({ ...PREVIEW, role: 'franchise-owner' });
    const first = render(<AcceptInvite token={TOKEN} onAccepted={vi.fn()} onLeave={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Join as an administrator' })).toBeInTheDocument();
    first.unmount();
    render(<AcceptInvite token={TOKEN} onAccepted={vi.fn()} onLeave={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Join as a franchise owner' })).toBeInTheDocument();
  });

  it('says why a link does not work, and why an account could not be made', async () => {
    vi.spyOn(apiService, 'getInvite')
      .mockRejectedValueOnce(new Error('This invitation link is not valid or has expired'))
      .mockRejectedValueOnce('boom')
      .mockResolvedValue(PREVIEW);
    const onLeave = vi.fn();
    const first = render(<AcceptInvite token={TOKEN} onAccepted={vi.fn()} onLeave={onLeave} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('This invitation link is not valid or has expired');
    await userEvent.click(screen.getByRole('button', { name: 'Go to the sign-in page' }));
    expect(onLeave).toHaveBeenCalled();
    first.unmount();
    const second = render(<AcceptInvite token={TOKEN} onAccepted={vi.fn()} onLeave={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The invitation could not be loaded.');
    second.unmount();

    vi.spyOn(apiService, 'acceptInvite').mockRejectedValueOnce(new Error('An account already exists for this email address')).mockRejectedValueOnce('boom');
    render(<AcceptInvite token={TOKEN} onAccepted={vi.fn()} onLeave={vi.fn()} />);
    await userEvent.type(await screen.findByLabelText(/^Password/), 'long-enough-password');
    await userEvent.type(screen.getByLabelText('Type the password again'), 'long-enough-password');
    await userEvent.click(screen.getByRole('button', { name: /create my account/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('An account already exists for this email address');
    await userEvent.click(screen.getByRole('button', { name: /create my account/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The invitation could not be accepted.'));
  });

  it('ignores an answer that arrives after it closed', async () => {
    const late = deferred<InvitePreview>();
    const failed = deferred<InvitePreview>();
    vi.spyOn(apiService, 'getInvite').mockReturnValueOnce(late.promise).mockReturnValueOnce(failed.promise);
    render(<AcceptInvite token={TOKEN} onAccepted={vi.fn()} onLeave={vi.fn()} />).unmount();
    render(<AcceptInvite token={TOKEN} onAccepted={vi.fn()} onLeave={vi.fn()} />).unmount();
    await act(async () => { late.resolve(PREVIEW); failed.reject(new Error('late')); });
    expect(screen.queryByText('Lotus Yoga')).not.toBeInTheDocument();
  });

  it('opens from the studio app at its address, and leads to the new account’s view', async () => {
    vi.spyOn(apiService, 'checkHealth').mockResolvedValue(true);
    vi.spyOn(apiService, 'studioAvailability').mockResolvedValue('available');
    vi.spyOn(apiService, 'getCurrentUser').mockResolvedValue(null);
    vi.spyOn(apiService, 'getMembers').mockResolvedValue([]);
    vi.spyOn(apiService, 'getFacilitySummary').mockResolvedValue({ assets: [], tickets: [] });
      vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([]);
    vi.spyOn(apiService, 'getStudioDetails').mockResolvedValue(makeStudio());
    vi.spyOn(apiService, 'getInvite').mockResolvedValue(PREVIEW);
    vi.spyOn(apiService, 'acceptInvite').mockResolvedValue({ user: makeUser('staff'), csrfToken: 'c', tenantSlug: 'studio', tenantStatus: 'active', isDemo: false });
    window.history.replaceState(null, '', `/t/studio/invite/${TOKEN}`);
    const view = render(<App />);
    await userEvent.type(await screen.findByLabelText(/^Password/), 'long-enough-password');
    await userEvent.type(screen.getByLabelText('Type the password again'), 'long-enough-password');
    await userEvent.click(screen.getByRole('button', { name: /create my account/i }));
    expect(await screen.findByText('Membership Management')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/t/studio');
    view.unmount();

    vi.spyOn(apiService, 'getInvite').mockRejectedValue(new Error('This invitation link is not valid or has expired'));
    window.history.replaceState(null, '', `/t/studio/invite/${TOKEN}`);
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Go to the sign-in page' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/t/studio');
  });
});

describe('staff invitations', () => {
  beforeEach(() => {
    vi.spyOn(apiService, 'getPlanSummary').mockResolvedValue(makePlanSummary());
    vi.spyOn(apiService, 'getStaffAccounts').mockResolvedValue([]);
    vi.spyOn(apiService, 'getStudioMessages').mockResolvedValue({ email: false, sms: false, messages: [] });
  });

  const inviteForm = () => within(screen.getByRole('heading', { name: 'Invite someone' }).closest('form') as HTMLElement);

  it('lists open invitations, shows a new link once, copies it, and withdraws invitations', async () => {
    vi.spyOn(apiService, 'getInvites').mockResolvedValue([pending('INV-0', 'old@lotus.test')]);
    const invite = vi.spyOn(apiService, 'inviteStaff').mockResolvedValue(issued());
    const withdraw = vi.spyOn(apiService, 'withdrawInvite').mockResolvedValue();
    const summary = vi.spyOn(apiService, 'getPlanSummary');
    render(<TeamAccessPanel onBack={vi.fn()} />);
    expect(screen.getByText('Loading invitations…')).toBeInTheDocument();
    expect(await screen.findByText('old@lotus.test')).toBeInTheDocument();

    await userEvent.type(inviteForm().getByLabelText('Email'), 'coach@lotus.test');
    await userEvent.selectOptions(inviteForm().getByLabelText('Role'), 'franchise-owner');
    await userEvent.click(screen.getByRole('button', { name: /create invitation link/i }));
    expect(invite).toHaveBeenCalledWith({ email: 'coach@lotus.test', role: 'franchise-owner' });
    const link = await screen.findByLabelText('Invitation link for coach@lotus.test');
    expect(link).toHaveValue(`${window.location.origin}/t/lotus/invite/${TOKEN}`);
    expect(screen.queryByText(/We emailed this link/)).not.toBeInTheDocument();
    await userEvent.click(link);
    expect((link as HTMLInputElement).selectionEnd).toBe((link as HTMLInputElement).value.length);
    expect(inviteForm().getByLabelText('Email')).toHaveValue('');
    // The seat count is read again: the invitation took a seat.
    await waitFor(() => expect(summary.mock.calls.length).toBeGreaterThan(1));

    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await userEvent.click(screen.getByRole('button', { name: /copy/i }));
    expect(await screen.findByText('Link copied.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /copy/i }));
    expect(await screen.findByText(/did not allow copying/)).toBeInTheDocument();

    const rowOf = (email: string) => screen.getAllByText(email).find((cell) => cell.closest('tr'))!.closest('tr') as HTMLElement;
    await userEvent.click(within(rowOf('old@lotus.test')).getByRole('button', { name: 'Withdraw' }));
    expect(withdraw).toHaveBeenCalledWith('INV-0');
    await waitFor(() => expect(screen.queryByText('old@lotus.test')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Invitation link for coach@lotus.test')).toBeInTheDocument();
    await userEvent.click(within(rowOf('coach@lotus.test')).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(screen.queryByLabelText('Invitation link for coach@lotus.test')).not.toBeInTheDocument());
    expect(screen.getByText('No invitation is waiting to be used.')).toBeInTheDocument();
  });

  it('reports invitations that cannot be loaded, made, or withdrawn', async () => {
    vi.spyOn(apiService, 'getInvites').mockRejectedValueOnce(new Error('Forbidden')).mockRejectedValueOnce('boom').mockResolvedValue([pending('INV-0', 'old@lotus.test')]);
    vi.spyOn(apiService, 'inviteStaff').mockRejectedValueOnce(new Error('Seat limit reached (3 of 3). Contact your provider to add seats.')).mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'withdrawInvite').mockRejectedValueOnce(new Error('Gone')).mockRejectedValueOnce('boom');
    const first = render(<TeamAccessPanel onBack={vi.fn()} />);
    expect(await screen.findByText('The invitation list is not available.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Forbidden');
    first.unmount();
    const second = render(<TeamAccessPanel onBack={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Invitations could not be loaded.');
    second.unmount();

    render(<TeamAccessPanel onBack={vi.fn()} />);
    await screen.findByText('old@lotus.test');
    const send = async () => {
      await userEvent.clear(inviteForm().getByLabelText('Email'));
      await userEvent.type(inviteForm().getByLabelText('Email'), 'third@lotus.test');
      await userEvent.click(screen.getByRole('button', { name: /create invitation link/i }));
    };
    await send();
    expect(await screen.findByRole('alert')).toHaveTextContent('Seat limit reached (3 of 3)');
    await send();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The invitation could not be created.'));
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Gone'));
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The invitation could not be withdrawn.'));
    expect(screen.getByText('old@lotus.test')).toBeInTheDocument();
  });

  it('lists a new invitation even when the list could not be loaded', async () => {
    vi.spyOn(apiService, 'getInvites').mockRejectedValue(new Error('Forbidden'));
    vi.spyOn(apiService, 'inviteStaff').mockResolvedValue(issued());
    render(<TeamAccessPanel onBack={vi.fn()} />);
    await screen.findByText('The invitation list is not available.');
    await userEvent.type(inviteForm().getByLabelText('Email'), 'coach@lotus.test');
    await userEvent.click(screen.getByRole('button', { name: /create invitation link/i }));
    expect(await screen.findByRole('button', { name: 'Withdraw' })).toBeInTheDocument();
  });

  it('ignores invitations that arrive after it closed', async () => {
    const late = deferred<PendingInvite[]>();
    const failed = deferred<PendingInvite[]>();
    vi.spyOn(apiService, 'getInvites').mockReturnValueOnce(late.promise).mockReturnValueOnce(failed.promise);
    render(<TeamAccessPanel onBack={vi.fn()} />).unmount();
    render(<TeamAccessPanel onBack={vi.fn()} />).unmount();
    await act(async () => { late.resolve([pending('INV-L', 'late@lotus.test')]); failed.reject(new Error('late')); });
    expect(screen.queryByText('late@lotus.test')).not.toBeInTheDocument();
  });
});

describe('the first-run checklist', () => {
  it('keeps the steps the admin marks, opens each step’s screen, and can be hidden', async () => {
    vi.spyOn(apiService, 'getSetupProgress').mockResolvedValue({ done: ['waiver'], dismissed: false });
    const save = vi.spyOn(apiService, 'saveSetupProgress').mockImplementation(async (progress) => progress);
    const onOpen = vi.fn();
    render(<SetupChecklist onOpen={onOpen} />);
    expect(await screen.findByRole('heading', { name: /get your studio ready/i })).toBeInTheDocument();
    expect(screen.getByText('1 of 4 done')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark “Write your waiver” as not done' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Mark “Invite your team” as done' }));
    expect(save).toHaveBeenLastCalledWith({ done: ['waiver', 'staff'], dismissed: false });
    expect(await screen.findByText('2 of 4 done')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mark “Write your waiver” as not done' }));
    expect(save).toHaveBeenLastCalledWith({ done: ['staff'], dismissed: false });

    for (const [label, step] of [['Open branding', 'branding'], ['Open plans & pricing', 'plans'], ['Open the waiver', 'waiver'], ['Open team access', 'staff']] as const) {
      await userEvent.click(screen.getByRole('button', { name: label }));
      expect(onOpen).toHaveBeenLastCalledWith(step);
    }
    await userEvent.click(screen.getByRole('button', { name: 'Hide this checklist' }));
    expect(save).toHaveBeenLastCalledWith({ done: ['staff'], dismissed: true });
    await waitFor(() => expect(screen.queryByRole('heading', { name: /get your studio ready/i })).not.toBeInTheDocument());
  });

  it('puts the marks back and says so when they cannot be saved', async () => {
    vi.spyOn(apiService, 'getSetupProgress').mockResolvedValue({ done: [], dismissed: false });
    vi.spyOn(apiService, 'saveSetupProgress').mockRejectedValueOnce(new Error('Forbidden')).mockRejectedValueOnce('boom');
    render(<SetupChecklist onOpen={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Mark “Set your brand” as done' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Forbidden');
    expect(screen.getByText('0 of 4 done')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mark “Set your brand” as done' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The checklist could not be saved.'));
  });

  it('stays out of the way when it is hidden, finished, or cannot be loaded', async () => {
    const steps: SetupProgress['done'] = ['branding', 'plans', 'waiver', 'staff'];
    const late = deferred<SetupProgress>();
    const load = vi.spyOn(apiService, 'getSetupProgress')
      .mockResolvedValueOnce({ done: [], dismissed: true })
      .mockResolvedValueOnce({ done: steps, dismissed: false })
      .mockRejectedValueOnce(new Error('Forbidden'))
      .mockReturnValueOnce(late.promise);
    for (let shown = 0; shown < 3; shown += 1) {
      const view = render(<SetupChecklist onOpen={vi.fn()} />);
      await waitFor(() => expect(load).toHaveBeenCalledTimes(shown + 1));
      await act(async () => undefined);
      expect(view.container).toBeEmptyDOMElement();
      view.unmount();
    }
    render(<SetupChecklist onOpen={vi.fn()} />).unmount();
    await act(async () => { late.resolve({ done: [], dismissed: false }); });
    expect(screen.queryByRole('heading', { name: /get your studio ready/i })).not.toBeInTheDocument();
  });

  it('opens branding, team access, and plans and pricing from the dashboard', async () => {
    vi.spyOn(apiService, 'checkHealth').mockResolvedValue(true);
    vi.spyOn(apiService, 'studioAvailability').mockResolvedValue('available');
    vi.spyOn(apiService, 'getCurrentUser').mockResolvedValue({ user: makeUser('admin'), csrfToken: 'c', tenantSlug: 'studio', tenantStatus: 'active', isDemo: false });
    vi.spyOn(apiService, 'getMembers').mockResolvedValue([]);
    vi.spyOn(apiService, 'getFacilitySummary').mockResolvedValue({ assets: [], tickets: [] });
      vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([]);
    vi.spyOn(apiService, 'getPlanSummary').mockResolvedValue(makePlanSummary());
    vi.spyOn(apiService, 'getStaffAccounts').mockResolvedValue([]);
    vi.spyOn(apiService, 'getInvites').mockResolvedValue([]);
    vi.spyOn(apiService, 'getSetupProgress').mockResolvedValue({ done: [], dismissed: false });
    vi.spyOn(apiService, 'getMembershipPricing').mockResolvedValue(makePricing());
    vi.spyOn(apiService, 'getStudioWaiver').mockResolvedValue({ version: 'v1', text: 'w', legalReviewRequired: false, updatedAt: null });
    window.history.replaceState(null, '', '/t/studio');
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open team access' }));
    expect(await screen.findByRole('heading', { name: /team access/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open branding' }));
    expect(await screen.findByRole('button', { name: /hide branding/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open plans & pricing' }));
    expect(await screen.findByRole('heading', { name: /plans & pricing/i })).toBeInTheDocument();
  });
});

describe('onboarding a studio in the console', () => {
  const created: CreatedTenant = {
    tenant: makeTenant({ id: 't-lotus', slug: 'lotus-yoga-pune', name: 'Lotus Yoga, Pune' }),
    invite: issued({ role: 'admin', email: 'owner@lotus.test', url: `/t/lotus-yoga-pune/invite/${TOKEN}` })
  };

  it('is offered to platform administrators only', async () => {
    vi.spyOn(platformService, 'getTenants').mockResolvedValue([]);
    vi.spyOn(platformService, 'getTenant').mockRejectedValue(new Error('Tenant not found'));
    const first = await openConsole('/platform/tenants', ADMIN, 'Tenants');
    expect(screen.getByRole('link', { name: 'New studio' })).toHaveAttribute('href', '/platform/tenants/new');
    first.unmount();
    const second = await openConsole('/platform/tenants', SALES, 'Demo tenants');
    expect(screen.queryByRole('link', { name: 'New studio' })).not.toBeInTheDocument();
    second.unmount();
    await openConsole('/platform/tenants/new', SALES, 'Tenant');
    expect(await screen.findByRole('alert')).toHaveTextContent('Tenant not found');
  });

  it('creates the studio, shows the first admin’s link once, and opens the new tenant', async () => {
    const create = vi.spyOn(platformService, 'createTenant').mockRejectedValueOnce(new Error('Another studio already uses that address')).mockResolvedValue(created);
    vi.spyOn(platformService, 'getTenant').mockResolvedValue(created.tenant);
    vi.spyOn(platformService, 'getPlans').mockResolvedValue(PLANS);
    await openConsole('/platform/tenants/new', ADMIN, 'New studio');
    await userEvent.type(screen.getByLabelText('Studio name'), 'Lotus Yoga, Pune');
    expect(screen.getByLabelText(/^Address/)).toHaveValue('lotus-yoga-pune');
    expect(screen.getByText('Address: /t/lotus-yoga-pune')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Plan'), 'GROWTH');
    await userEvent.type(screen.getByLabelText('Staff seats'), '5');
    await userEvent.clear(screen.getByLabelText('Location name'));
    await userEvent.type(screen.getByLabelText('Location name'), 'Koregaon Park');
    await userEvent.type(screen.getByLabelText('Street address'), '7 North Main Road');
    expect(screen.queryByLabelText('Country')).not.toBeInTheDocument();
    expect(screen.getByText('Country: India. Studios show prices in rupees.')).toBeInTheDocument();
    expect(screen.getByLabelText('Time zone')).toHaveValue('Asia/Kolkata');
    await userEvent.selectOptions(screen.getByLabelText('Time zone'), 'Europe/London');
    await userEvent.type(screen.getByLabelText('Email address'), 'owner@lotus.test');
    await userEvent.click(screen.getByRole('button', { name: 'Create studio' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Another studio already uses that address');

    // A typed address replaces the suggested one, also when the name changes afterwards.
    await userEvent.clear(screen.getByLabelText(/^Address/));
    await userEvent.type(screen.getByLabelText(/^Address/), 'Lotus-Pune');
    await userEvent.type(screen.getByLabelText('Studio name'), '!');
    expect(screen.getByLabelText(/^Address/)).toHaveValue('lotus-pune');
    await userEvent.click(screen.getByRole('button', { name: 'Create studio' }));
    expect(create).toHaveBeenLastCalledWith({
      name: 'Lotus Yoga, Pune!', slug: 'lotus-pune', planCode: 'GROWTH', ownerEmail: 'owner@lotus.test',
      location: { name: 'Koregaon Park', address: '7 North Main Road', timezone: 'Europe/London', countryCode: 'IN' },
      overrides: { maxSeats: 5, maxLocations: null, maxActiveMembers: null }
    });

    const dialog = await screen.findByRole('dialog', { name: 'Lotus Yoga, Pune is ready' });
    expect(within(dialog).getByLabelText('Invitation link')).toHaveValue(`${window.location.origin}/t/lotus-yoga-pune/invite/${TOKEN}`);
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy' }));
    expect(await within(dialog).findByText('Copied.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy' }));
    expect(await within(dialog).findByText(/did not allow copying/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'I have saved it' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Lotus Yoga, Pune' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/platform/tenants/t-lotus');
    expect(screen.getByText('Lotus Yoga, Pune was created.')).toBeInTheDocument();
  });
});
