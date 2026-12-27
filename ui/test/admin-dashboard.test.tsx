import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminDashboard } from '../src/components/admin/AdminDashboard';
import { apiService } from '../src/services/apiService';
import type { Member } from '../src/types';
import { daysFromToday, makeMember, makePlanSummary, TODAY, makePricing } from './helpers';

const members: Member[] = [
  makeMember({ id: 'M-ANNA', name: 'Anna Active', email: 'anna@example.com', phone: '555-1111' }, { tier: 'Gold', endDate: daysFromToday(10), paymentStatus: 'paid', autoRenew: true }),
  makeMember({ id: 'M-BEN', name: 'Ben Basic', email: 'ben@example.com', phone: '555-2222' }, { tier: 'Basic', endDate: daysFromToday(90), paymentStatus: 'overdue' }),
  makeMember({ id: 'M-CARA', name: 'Cara Pending', email: 'cara@example.com', phone: '555-3333', duplicateReview: { status: 'review_required', candidateMemberIds: ['M-ANNA', 'M-GONE'] } }, { status: 'pending', paymentStatus: 'pending', endDate: TODAY }),
  makeMember({ id: 'M-DAN', name: 'Dan Expired', email: 'dan@example.com', phone: '555-4444' }, { status: 'expired', endDate: daysFromToday(-3) }),
  makeMember({ id: 'M-EVE', name: 'Eve Suspended', email: 'eve@example.com', phone: '555-5555' }, { status: 'suspended' }),
  makeMember({ id: 'M-FAY', name: 'Fay Lapsed', email: 'fay@example.com', phone: '555-6666' }, { endDate: daysFromToday(-2) }),
  makeMember({ id: 'M-GUS', name: 'Gus Unknown', email: 'gus@example.com', phone: '555-7777', duplicateReview: { status: 'review_required', candidateMemberIds: ['M-GONE'] } }, { status: 'pending', paymentStatus: 'pending' }),
  makeMember({ id: 'M-HAL', name: 'Hal Review', email: 'hal@example.com', phone: '555-8888', duplicateReview: { status: 'review_required' } as never }, { status: 'pending', paymentStatus: 'pending' })
];

type Props = React.ComponentProps<typeof AdminDashboard>;

function renderDashboard(overrides: Partial<Props> = {}) {
  const props: Props = {
    members,
    canManageMembers: true,
    canDeleteMembers: true,
    canRenewMemberships: true,
    canActivateMembers: true,
    canManageTeam: true,
    onStartEnrollment: vi.fn(),
    onUpdateMember: vi.fn().mockResolvedValue(undefined),
    onDeleteMember: vi.fn(),
    onQuickRenew: vi.fn(),
    onActivateMember: vi.fn(),
    onReviewIdentity: vi.fn(),
    onToast: vi.fn(),
    ...overrides
  };
  return { props, ...render(<AdminDashboard {...props} />) };
}

const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
const shown = () => screen.getAllByRole('row').slice(1).map((tr) => within(tr).getByText(/^[A-Z][a-z]+ [A-Z][a-z]+$/).textContent);

beforeEach(() => {
  vi.spyOn(apiService, 'getFacilitySummary').mockResolvedValue({ assets: [], tickets: [], summary: {} });
  vi.spyOn(apiService, 'getOrientationRequests').mockResolvedValue([]);
  vi.spyOn(apiService, 'getStaffAccounts').mockResolvedValue([]);
  vi.spyOn(apiService, 'getClassPlan').mockResolvedValue({ classes: [], rooms: [], instructors: [], substitutions: [], locations: [] });
  vi.spyOn(apiService, 'getPlanSummary').mockResolvedValue(makePlanSummary());
  vi.spyOn(apiService, 'getLocations').mockResolvedValue([]);
});

describe('member table', () => {
  it('lists every member with plan, status, validity, billing, and renewal mode', async () => {
    renderDashboard();
    expect(screen.getByText(/of \d+ members/)).toHaveTextContent(`Showing ${members.length} of ${members.length} members`);
    expect(within(row('Anna Active')).getByText('10 days left')).toBeInTheDocument();
    expect(within(row('Anna Active')).getByText('Enabled')).toBeInTheDocument();
    expect(within(row('Ben Basic')).getByText(/days left/)).toBeInTheDocument();
    expect(within(row('Ben Basic')).getByText('Manual')).toBeInTheDocument();
    expect(within(row('Cara Pending')).getByText('Expires today')).toBeInTheDocument();
    expect(within(row('Dan Expired')).getByText('Expired')).toBeInTheDocument();
    expect(within(row('Eve Suspended')).getByText('Suspended')).toBeInTheDocument();
    expect(within(row('Fay Lapsed')).getByText('2d overdue')).toBeInTheDocument();
    await screen.findByText('No orientation requests have been submitted.');
  });

  it('shows possible duplicates and lets staff complete the review', async () => {
    const { props } = renderDashboard();
    expect(within(row('Cara Pending')).getByText('Possible match: Anna Active (M-ANNA)')).toBeInTheDocument();
    expect(within(row('Gus Unknown')).getByText('Possible match: record unavailable')).toBeInTheDocument();
    expect(within(row('Hal Review')).getByText('Possible match: record unavailable')).toBeInTheDocument();
    await userEvent.click(within(row('Cara Pending')).getByRole('button', { name: /mark duplicate review complete/i }));
    expect(props.onReviewIdentity).toHaveBeenCalledWith(members[2]);
  });

  it('searches by name, email, phone, and ID, and filters by tier, status, and billing', async () => {
    renderDashboard();
    const search = screen.getByPlaceholderText(/search by member name/i);
    for (const query of ['anna', 'BEN@EXAMPLE', '555-3333', 'm-dan']) {
      await userEvent.clear(search);
      await userEvent.type(search, query);
      expect(shown()).toHaveLength(1);
    }
    await userEvent.clear(search);
    await userEvent.type(search, '   ');
    expect(shown()).toHaveLength(members.length);
    await userEvent.clear(search);

    const [tier, status, payment] = screen.getAllByRole('combobox') as HTMLSelectElement[];
    await userEvent.selectOptions(tier, 'Basic');
    expect(shown()).toEqual(['Ben Basic']);
    await userEvent.selectOptions(tier, 'ALL');
    await userEvent.selectOptions(status, 'pending');
    expect(shown()).toEqual(['Cara Pending', 'Gus Unknown', 'Hal Review']);
    await userEvent.selectOptions(status, 'expiring_soon');
    expect(shown()).toEqual(['Anna Active']);
    await userEvent.selectOptions(status, 'ALL');
    await userEvent.selectOptions(payment, 'overdue');
    expect(shown()).toEqual(['Ben Basic']);
  });

  it('shows an empty state that resets every filter', async () => {
    renderDashboard();
    const [tier, status, payment] = screen.getAllByRole('combobox') as HTMLSelectElement[];
    await userEvent.type(screen.getByPlaceholderText(/search by member name/i), 'nobody');
    await userEvent.selectOptions(tier, 'VIP');
    await userEvent.selectOptions(status, 'suspended');
    await userEvent.selectOptions(payment, 'paid');
    expect(screen.getByText('No members match the filter criteria')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reset Filters' }));
    expect(shown()).toHaveLength(members.length);
    expect(tier.value).toBe('ALL');
    expect(status.value).toBe('ALL');
    expect(payment.value).toBe('ALL');
  });

  it('separates the phone number and member ID with a bullet', () => {
    renderDashboard();
    expect(within(row('Anna Active')).getByText(/555-1111/).textContent).toBe('555-1111 • M-ANNA');
  });
});

describe('row actions', () => {
  it('records offline payment for renewal and activation only after confirmation', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true);
    const { props } = renderDashboard();
    const renew = within(row('Anna Active')).getByTitle(/record offline payment and renew/i);
    await userEvent.click(renew);
    expect(props.onQuickRenew).not.toHaveBeenCalled();
    await userEvent.click(renew);
    expect(props.onQuickRenew).toHaveBeenCalledWith(members[0]);
    expect(within(row('Anna Active')).queryByTitle(/record offline payment and activate/i)).not.toBeInTheDocument();
    const activate = within(row('Cara Pending')).getByTitle(/record offline payment and activate/i);
    await userEvent.click(activate);
    expect(props.onActivateMember).not.toHaveBeenCalled();
    await userEvent.click(activate);
    expect(props.onActivateMember).toHaveBeenCalledWith(members[2]);
    expect(confirm.mock.calls[0][0]).toContain('does not process or collect a payment');
  });

  it('edits a member, closes the editor on success, and reports a failed save', async () => {
    const onUpdateMember = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Membership activation, renewal, and plan changes require payment setup')).mockRejectedValueOnce('boom');
    const { props } = renderDashboard({ onUpdateMember });
    const rename = async (name: string) => {
      await userEvent.click(within(row('Ben Basic')).getByTitle('Edit Membership Details'));
      const field = screen.getByPlaceholderText('e.g. Priya Sharma');
      await userEvent.clear(field);
      await userEvent.type(field, name);
      await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    };
    await userEvent.click(within(row('Ben Basic')).getByTitle('Edit Membership Details'));
    expect(screen.getByText('Edit Member: Ben Basic')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await rename('Ben Renamed');
    expect(onUpdateMember).toHaveBeenCalledWith('M-BEN', { name: 'Ben Renamed' });
    await waitFor(() => expect(screen.queryByText('Edit Member: Ben Basic')).not.toBeInTheDocument());

    await rename('Ben Again');
    await waitFor(() => expect(props.onToast).toHaveBeenCalledWith('Member could not be saved', 'Membership activation, renewal, and plan changes require payment setup', 'error'));
    await rename('Ben Thrice');
    await waitFor(() => expect(props.onToast).toHaveBeenLastCalledWith('Member could not be saved', 'Please try again.', 'error'));
  });

  it('deletes a member after confirmation in the dialog', async () => {
    const { props } = renderDashboard();
    await userEvent.click(within(row('Dan Expired')).getByTitle('Cancel / Delete Member'));
    await userEvent.click(screen.getByRole('button', { name: /confirm deletion/i }));
    expect(props.onDeleteMember).toHaveBeenCalledWith('M-DAN');
    expect(screen.queryByText('Cancel & Delete Membership')).not.toBeInTheDocument();
  });

  it('shows only the actions each role may use', () => {
    const { rerender, props } = renderDashboard({ canManageTeam: false, canDeleteMembers: false, canRenewMemberships: false, canActivateMembers: false });
    expect(within(row('Anna Active')).getByTitle(/record offline payment and renew/i)).toBeDisabled();
    expect(within(row('Cara Pending')).queryByTitle(/activate/i)).not.toBeInTheDocument();
    expect(within(row('Anna Active')).queryByTitle(/delete/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /manage team access/i })).not.toBeInTheDocument();

    rerender(<AdminDashboard {...props} canManageMembers={false} canManageTeam={false} canDeleteMembers={false} canRenewMemberships={false} canActivateMembers={false} />);
    expect(screen.queryByRole('button', { name: /enroll new member/i })).not.toBeInTheDocument();
    expect(within(row('Anna Active')).queryByTitle(/renew/i)).not.toBeInTheDocument();
    expect(within(row('Anna Active')).queryByTitle(/edit/i)).not.toBeInTheDocument();
    expect(screen.queryByText('New-member orientation requests')).not.toBeInTheDocument();
  });

  it('starts enrollment', async () => {
    const { props } = renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: /enroll new member/i }));
    expect(props.onStartEnrollment).toHaveBeenCalled();
  });
});

describe('panels and facility data', () => {
  it('opens and closes the locations', async () => {
    renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: 'Locations' }));
    expect(await screen.findByText('0 of 1 locations used.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide locations' }));
    expect(screen.queryByText('0 of 1 locations used.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Locations' }));
    await userEvent.click(screen.getByRole('button', { name: /back to directory/i }));
    expect(screen.queryByText('0 of 1 locations used.')).not.toBeInTheDocument();
  });

  it('opens and closes team access and branding', async () => {
    renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: /manage team access/i }));
    expect(await screen.findByText('Create a staff account')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /hide team access/i }));
    expect(screen.queryByText('Create a staff account')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /manage team access/i }));
    await userEvent.click(screen.getAllByRole('button', { name: /back to directory/i })[0]);
    expect(screen.queryByText('Create a staff account')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^branding$/i }));
    expect(await screen.findByText(/branding & localization/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /hide branding/i }));
    expect(screen.queryByText(/branding & localization/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^branding$/i }));
    await userEvent.click(screen.getByRole('button', { name: /back to directory/i }));
    expect(screen.queryByText(/branding & localization/i)).not.toBeInTheDocument();

    vi.spyOn(apiService, 'getMembershipPricing').mockResolvedValue(makePricing());
    vi.spyOn(apiService, 'getStudioWaiver').mockResolvedValue({ version: 'demo-v1', text: 'Sample waiver', legalReviewRequired: true, updatedAt: null });
    await userEvent.click(screen.getByRole('button', { name: /^plans & pricing$/i }));
    expect(await screen.findByRole('heading', { name: /plans & pricing/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /hide plans & pricing/i }));
    expect(screen.queryByRole('heading', { name: /plans & pricing/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^plans & pricing$/i }));
    await userEvent.click(await screen.findByRole('button', { name: /back to directory/i }));
    expect(screen.queryByRole('heading', { name: /plans & pricing/i })).not.toBeInTheDocument();
  });

  it('shows facility data, or that it could not be loaded, and never "no open tickets" without data', async () => {
    vi.spyOn(apiService, 'getFacilitySummary')
      .mockResolvedValueOnce({ assets: [{ id: 'A', tagCode: 'TAG-A', model: 'M', locationZone: 'Z', status: 'Operational', totalRunHours: 5 }] as never, tickets: [] })
      .mockRejectedValueOnce(new Error('Tickets are down'))
      .mockRejectedValueOnce('boom')
      .mockResolvedValueOnce({ assets: [], tickets: [] });
    const first = renderDashboard();
    expect(screen.getByText('Loading equipment and maintenance tickets…')).toBeInTheDocument();
    expect(screen.queryByText('No open maintenance tickets.')).not.toBeInTheDocument();
    expect(await screen.findByText('TAG-A')).toBeInTheDocument();
    first.unmount();

    renderDashboard();
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded, so open tickets may be missing here. Tickets are down/);
    expect(screen.queryByText('No open maintenance tickets.')).not.toBeInTheDocument();
    expect(screen.queryByText(/active tickets/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Please try again.'));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No open maintenance tickets.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('suspension banner', () => {
  it('tells staff of a suspended studio what they can still do', async () => {
    const view = renderDashboard({ isSuspended: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('Your studio’s account is suspended.');
    expect(screen.getByRole('alert')).toHaveTextContent('Contact your provider.');
    view.unmount();
    renderDashboard();
    await screen.findByText('Membership Management');
    expect(screen.queryByText(/account is suspended/)).not.toBeInTheDocument();
  });

});

describe('class schedule', () => {
  it('opens for every staff role, to change only for those who manage members', async () => {
    const { unmount } = renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: 'Class schedule' }));
    expect(await screen.findByRole('button', { name: 'Add a class' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide class schedule' }));
    expect(screen.queryByRole('heading', { name: 'Class schedule' })).not.toBeInTheDocument();
    unmount();

    renderDashboard({ canManageMembers: false, canManageTeam: false });
    await userEvent.click(screen.getByRole('button', { name: 'Class schedule' }));
    expect(await screen.findByText('There are no classes yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a class' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to directory' }));
    expect(screen.queryByRole('heading', { name: 'Class schedule' })).not.toBeInTheDocument();
  });
});

describe('facility work', () => {
  it('opens for every staff role, and reloads the dashboard\'s facility panel on the way back', async () => {
    vi.spyOn(apiService, 'getFacilityAssets').mockResolvedValue([]);
    vi.spyOn(apiService, 'getMaintenanceSchedules').mockResolvedValue([]);
    vi.spyOn(apiService, 'getHygieneBoard').mockResolvedValue({ areas: [], recent: [] });
    vi.spyOn(apiService, 'getLocations').mockResolvedValue([]);
    const summary = vi.mocked(apiService.getFacilitySummary);
    const { unmount } = renderDashboard();
    await userEvent.click(screen.getByRole('button', { name: 'Facility work' }));
    expect(await screen.findByRole('form', { name: 'New asset' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide facility work' }));
    expect(screen.queryByRole('heading', { name: 'Facility work' })).not.toBeInTheDocument();
    unmount();

    renderDashboard({ canManageMembers: false, canManageTeam: false });
    await userEvent.click(screen.getByRole('button', { name: 'Facility work' }));
    expect(await screen.findByText('There are no assets yet.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'New asset' })).not.toBeInTheDocument();
    const loads = summary.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Back to directory' }));
    expect(screen.queryByRole('heading', { name: 'Facility work' })).not.toBeInTheDocument();
    expect(summary.mock.calls.length).toBe(loads + 1);
  });
});

describe('loyalty and perks', () => {
  it('opens for every staff role and closes again', async () => {
    vi.spyOn(apiService, 'getPerks').mockResolvedValue([]);
    renderDashboard({ canManageMembers: false, canManageTeam: false });
    await userEvent.click(screen.getByRole('button', { name: 'Loyalty & perks' }));
    expect(await screen.findByText('There are no perks yet.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Check a coupon' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide loyalty' }));
    expect(screen.queryByText('There are no perks yet.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Loyalty & perks' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Back to directory' }));
    expect(screen.queryByText('There are no perks yet.')).not.toBeInTheDocument();
  });
});

describe('recovery and training', () => {
  it('opens for every staff role and closes again', async () => {
    vi.spyOn(apiService, 'getRecoveryServices').mockResolvedValue([]);
    vi.spyOn(apiService, 'getRecoveryBookings').mockResolvedValue([]);
    vi.spyOn(apiService, 'getPtSessions').mockResolvedValue([]);
    vi.spyOn(apiService, 'getOfferingPolicy').mockResolvedValue({ cancelCutoffHours: 4, noShowLimit: 3, windowDays: 30, blockDays: 7 });
    vi.spyOn(apiService, 'getClassPlan').mockResolvedValue({ instructors: [] } as never);
    vi.spyOn(apiService, 'getLocations').mockResolvedValue([]);
    renderDashboard({ canManageMembers: false, canManageTeam: false });
    await userEvent.click(screen.getByRole('button', { name: 'Recovery & training' }));
    expect(await screen.findByText('There are no recovery services yet.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide recovery & training' }));
    expect(screen.queryByText('There are no recovery services yet.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Recovery & training' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Back to directory' }));
    expect(screen.queryByText('There are no recovery services yet.')).not.toBeInTheDocument();
  });
});

describe('network', () => {
  it('opens for every staff role and closes again', async () => {
    vi.spyOn(apiService, 'getRoamingRules').mockResolvedValue([]);
    vi.spyOn(apiService, 'getAgreements').mockResolvedValue([]);
    vi.spyOn(apiService, 'getLocations').mockResolvedValue([]);
    vi.spyOn(apiService, 'getNetworkLedger').mockResolvedValue({ month: '2026-12', visits: [], statement: [] });
    renderDashboard({ canManageMembers: false, canManageTeam: false });
    await userEvent.click(screen.getByRole('button', { name: 'Network' }));
    expect(await screen.findByText('You have no partner studios yet.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide network' }));
    expect(screen.queryByText('You have no partner studios yet.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Network' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Back to directory' }));
    expect(screen.queryByText('You have no partner studios yet.')).not.toBeInTheDocument();
  });
});

describe('days left', () => {
  it('says one day in the singular, counted on the calendar', () => {
    renderDashboard({ members: [makeMember({ id: 'M-IVY', name: 'Ivy Tomorrow', email: 'ivy@example.com', phone: '555-9999' }, { endDate: daysFromToday(1) })] });
    expect(within(row('Ivy Tomorrow')).getByText('1 day left')).toBeInTheDocument();
  });
});
