// Network (#75): where a member's pass works, and the staff network panel: the desk check, roaming rules and home
// locations, partner studios, and the usage ledger.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkPanel } from '../src/components/admin/NetworkPanel';
import { NetworkCard } from '../src/components/member/NetworkCard';
import { apiService } from '../src/services/apiService';
import type { MemberNetwork, NetworkAgreement, NetworkLedger, RoamingRule, RoamingTerms, StudioLocation } from '../src/types';
import { deferred, makeMember, mockFetch, ok, requests } from './helpers';

const OPEN: RoamingTerms = { monthlyFreeVisits: null, overQuotaFeeCents: null, tiers: [] };
const rule = (id: string, overrides: Partial<RoamingRule> = {}): RoamingRule => ({
  id, fromLocationId: 'L1', toLocationId: 'L2', monthlyFreeVisits: 4, overQuotaFeeCents: 1500, tiers: [], active: true, createdAt: 'c', ...overrides
});
const agreement = (id: string, overrides: Partial<NetworkAgreement> = {}): NetworkAgreement => ({
  id, pairId: 'P', partnerTenantId: 'T', partnerName: `Studio ${id}`, status: 'active', ourTerms: OPEN, partnerTerms: { ...OPEN, monthlyFreeVisits: 2 },
  createdAt: 'c', updatedAt: 'u', ...overrides
});
const locations = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `L${index + 1}`, name: `Site ${index + 1}` })) as StudioLocation[];
const ledger = (overrides: Partial<NetworkLedger> = {}): NetworkLedger => ({
  month: '2026-12',
  visits: [
    { id: 'V1', kind: 'location', memberId: 'M1', memberRef: null, homeLocationId: 'L1', visitedLocationId: 'L2', agreementId: null, partnerName: null, feeCents: 1500,
      month: '2026-12', at: '2026-12-20T10:00:00.000Z', memberName: 'Asha Rao', homeLocationName: 'Site 1', visitedLocationName: 'Site 2' },
    { id: 'V2', kind: 'partner-in', memberId: null, memberRef: 'NET-ABC', homeLocationId: null, visitedLocationId: 'L1', agreementId: 'A1', partnerName: 'Studio B',
      feeCents: 0, month: '2026-12', at: '2026-12-21T10:00:00.000Z', memberName: null, homeLocationName: null, visitedLocationName: 'Site 1' },
    { id: 'V3', kind: 'partner-out', memberId: 'M9', memberRef: 'NET-DEF', homeLocationId: 'L1', visitedLocationId: null, agreementId: 'A1', partnerName: 'Studio B',
      feeCents: 0, month: '2026-12', at: '2026-12-22T10:00:00.000Z', memberName: null, homeLocationName: 'Site 1', visitedLocationName: null }
  ],
  statement: [{ from: 'Site 1', to: 'Site 2', visits: 1, feeCents: 1500 }],
  ...overrides
});

describe('where a member\'s pass works', () => {
  it('lists the other locations and partner studios with what is left this month', async () => {
    const network: MemberNetwork = {
      homeLocationId: 'L1', homeLocationName: 'Site 1',
      places: [
        { id: 'L2', name: 'Site 2', kind: 'location', allowed: true, freeVisitsLeft: 1, overQuotaFeeCents: 1500 },
        { id: 'L3', name: 'Site 3', kind: 'location', allowed: true, freeVisitsLeft: 2, overQuotaFeeCents: null },
        { id: 'L4', name: 'Site 4', kind: 'location', allowed: true, freeVisitsLeft: null, overQuotaFeeCents: null },
        { id: 'A1', name: 'Studio B', kind: 'partner', allowed: false, freeVisitsLeft: null, overQuotaFeeCents: null }
      ]
    };
    vi.spyOn(apiService, 'getMyNetwork').mockResolvedValue(network);
    render(<NetworkCard />);
    expect(await screen.findByText(/Your home is Site 1/)).toBeInTheDocument();
    expect(screen.getByText(/1 free visit left this month, then 15\.00 a visit/)).toBeInTheDocument();
    expect(screen.getByText(/2 free visits left this month$/)).toBeInTheDocument();
    expect(screen.getByText(/visit any time/)).toBeInTheDocument();
    expect(screen.getByText(/\(partner studio\): not included in your plan/)).toBeInTheDocument();
  });

  it('shows nothing with nowhere else to go, when it cannot load, or after it closes', async () => {
    vi.spyOn(apiService, 'getMyNetwork').mockResolvedValueOnce({ homeLocationId: 'L1', homeLocationName: 'Site 1', places: [] }).mockRejectedValueOnce(new Error('x'));
    const empty = render(<NetworkCard />);
    await waitFor(() => expect(apiService.getMyNetwork).toHaveBeenCalledTimes(1));
    expect(empty.container).toBeEmptyDOMElement();
    empty.unmount();
    const failed = render(<NetworkCard />);
    await waitFor(() => expect(apiService.getMyNetwork).toHaveBeenCalledTimes(2));
    expect(failed.container).toBeEmptyDOMElement();
    failed.unmount();
    const late = deferred<MemberNetwork>();
    vi.spyOn(apiService, 'getMyNetwork').mockReturnValueOnce(late.promise);
    const closed = render(<NetworkCard />);
    closed.unmount();
    await act(async () => { late.resolve({ homeLocationId: 'L1', homeLocationName: 'Site 1', places: [] }); });
  });
});

describe('the staff network panel', () => {
  const onToast = vi.fn();
  const onBack = vi.fn();
  const members = [makeMember({ id: 'M1', name: 'Asha Rao' })];

  function stubLoad({ rules = [rule('R1'), rule('R2', { active: false, tiers: ['Gold'], overQuotaFeeCents: null, toLocationId: 'L9' })], agreements = [agreement('A1')], count = 2 } = {}) {
    vi.spyOn(apiService, 'getRoamingRules').mockResolvedValue(rules);
    vi.spyOn(apiService, 'getAgreements').mockResolvedValue(agreements);
    vi.spyOn(apiService, 'getLocations').mockResolvedValue(locations(count));
    return vi.spyOn(apiService, 'getNetworkLedger').mockResolvedValue(ledger());
  }

  beforeEach(() => { onToast.mockReset(); onBack.mockReset(); });

  it('checks a pass at a desk, and says when it is refused', async () => {
    stubLoad();
    const verify = vi.spyOn(apiService, 'verifyAccessPass')
      .mockResolvedValueOnce({ accessGranted: true, memberId: 'NET-ABC', memberName: 'Member of Studio B', locationId: 'L2', roaming: { from: 'Studio B', feeCents: 800, freeVisitsLeft: 0 } })
      .mockResolvedValueOnce({ accessGranted: true, memberId: 'M1', memberName: 'Asha Rao', locationId: 'L1', roaming: { from: 'Site 2', feeCents: 0, freeVisitsLeft: null } })
      .mockResolvedValueOnce({ accessGranted: true, memberId: 'M1', memberName: 'Asha Rao', locationId: 'L1' })
      .mockRejectedValueOnce(new Error('Membership is inactive or unpaid'))
      .mockRejectedValueOnce('odd');
    render(<NetworkPanel members={members} canEdit isAdmin onBack={onBack} onToast={onToast} />);
    const desk = within(await screen.findByRole('form', { name: 'Check a pass' }));
    await userEvent.selectOptions(desk.getByLabelText('Desk'), 'L2');
    await userEvent.type(desk.getByLabelText('Pass code'), ' token-1 ');
    await userEvent.click(desk.getByRole('button', { name: 'Check' }));
    expect(verify).toHaveBeenLastCalledWith('token-1', 'L2');
    expect(await screen.findByText(/Charge 8\.00 for this visit\. 0 free left this month\./)).toBeInTheDocument();
    expect(desk.getByLabelText('Pass code')).toHaveValue('');
    await userEvent.selectOptions(desk.getByLabelText('Desk'), 'Site 1');
    await userEvent.type(desk.getByLabelText('Pass code'), 'token-2');
    await userEvent.click(desk.getByRole('button', { name: 'Check' }));
    expect(verify).toHaveBeenLastCalledWith('token-2', undefined);
    expect(await screen.findByText(/visiting from Site 2\. No charge\./)).toBeInTheDocument();
    await userEvent.type(desk.getByLabelText('Pass code'), 'token-3');
    await userEvent.click(desk.getByRole('button', { name: 'Check' }));
    expect((await screen.findByRole('status')).textContent).toBe('Let in: Asha Rao');
    await userEvent.type(desk.getByLabelText('Pass code'), 'token-4');
    await userEvent.click(desk.getByRole('button', { name: 'Check' }));
    expect(onToast).toHaveBeenCalledWith('Not let in', 'Membership is inactive or unpaid', 'error');
    await userEvent.click(desk.getByRole('button', { name: 'Check' }));
    expect(onToast).toHaveBeenLastCalledWith('Not let in', 'The pass could not be checked.', 'error');
    await userEvent.click(screen.getByRole('button', { name: 'Back to directory' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('adds, edits, pauses, and uses again a roaming rule, and sets a home location', async () => {
    stubLoad();
    const create = vi.spyOn(apiService, 'createRoamingRule').mockResolvedValue(rule('R3'));
    const update = vi.spyOn(apiService, 'updateRoamingRule').mockResolvedValue(rule('R1'));
    const home = vi.spyOn(apiService, 'setHomeLocation').mockResolvedValue(members[0]);
    render(<NetworkPanel members={members} canEdit isAdmin onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText('Every tier: 4 free a month, then 15.00 a visit')).toBeInTheDocument();
    expect(screen.getByText('Gold: 4 free a month, no visits after')).toBeInTheDocument();
    expect(screen.getByText('Another location')).toBeInTheDocument();

    const form = within(screen.getByRole('form', { name: 'New roaming rule' }));
    await userEvent.selectOptions(form.getByLabelText('Members of'), 'L2');
    await userEvent.selectOptions(form.getByLabelText('Visiting'), 'L1');
    await userEvent.type(form.getByLabelText(/Free visits a month/), '3');
    await userEvent.type(form.getByLabelText(/Fee per visit/), '500');
    await userEvent.click(form.getByLabelText('VIP'));
    await userEvent.click(form.getByLabelText('Gold'));
    await userEvent.click(form.getByLabelText('VIP'));
    await userEvent.click(form.getByLabelText('Silver'));
    await userEvent.click(form.getByRole('button', { name: 'Add rule' }));
    expect(create).toHaveBeenCalledWith({ monthlyFreeVisits: 3, overQuotaFeeCents: 500, tiers: ['Silver', 'Gold'], fromLocationId: 'L2', toLocationId: 'L1' });
    expect(onToast).toHaveBeenCalledWith('Network updated', 'Members of Site 2 visiting Site 1 now follow the rule.', 'success');

    await userEvent.click(screen.getByRole('button', { name: 'Edit the rule from Site 1 to Site 2' }));
    const edit = within(screen.getByRole('form', { name: 'Edit roaming rule' }));
    expect(edit.getByText('Rule for members of Site 1 visiting Site 2')).toBeInTheDocument();
    await userEvent.click(edit.getByRole('button', { name: 'Stop editing' }));
    await userEvent.click(screen.getByRole('button', { name: 'Edit the rule from Site 1 to Site 2' }));
    const again = within(screen.getByRole('form', { name: 'Edit roaming rule' }));
    await userEvent.clear(again.getByLabelText(/Free visits a month/));
    await userEvent.clear(again.getByLabelText(/Fee per visit/));
    await userEvent.click(again.getByRole('button', { name: 'Save rule' }));
    expect(update).toHaveBeenLastCalledWith('R1', OPEN);
    expect(screen.getByRole('form', { name: 'New roaming rule' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Pause the rule from Site 1 to Site 2' }));
    expect(update).toHaveBeenLastCalledWith('R1', expect.objectContaining({ active: false }));
    await userEvent.click(screen.getByRole('button', { name: 'Use the rule from Site 1 to Another location' }));
    expect(update).toHaveBeenLastCalledWith('R2', expect.objectContaining({ active: true }));
    create.mockRejectedValueOnce(new Error('Choose two different locations'));
    await userEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(onToast).toHaveBeenLastCalledWith('Nothing changed', 'Choose two different locations', 'error');
    create.mockRejectedValueOnce('odd');
    await userEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(onToast).toHaveBeenLastCalledWith('Nothing changed', 'The change could not be saved.', 'error');

    const homeForm = within(screen.getByRole('form', { name: 'Home location' }));
    await userEvent.selectOptions(homeForm.getByLabelText('Member'), 'M1');
    await userEvent.selectOptions(homeForm.getByLabelText('Home location'), 'L2');
    await userEvent.click(homeForm.getByRole('button', { name: 'Set home' }));
    expect(home).toHaveBeenCalledWith('M1', 'L2');
    expect(homeForm.getByLabelText('Member')).toHaveValue('');
    home.mockRejectedValueOnce(new Error('No'));
    await userEvent.selectOptions(homeForm.getByLabelText('Member'), 'M1');
    await userEvent.click(homeForm.getByRole('button', { name: 'Set home' }));
    expect(homeForm.getByLabelText('Member')).toHaveValue('M1');
  });

  it('proposes, agrees to, changes, and ends agreements with partner studios', async () => {
    stubLoad({ agreements: [
      agreement('A1'), agreement('A2', { status: 'awaiting-us', ourTerms: null }), agreement('A3', { status: 'awaiting-partner', partnerTerms: null }),
      agreement('A4', { status: 'ended' })
    ] });
    const propose = vi.spyOn(apiService, 'proposeAgreement').mockResolvedValue(agreement('A5'));
    const accept = vi.spyOn(apiService, 'acceptAgreement').mockResolvedValue(agreement('A2'));
    const terms = vi.spyOn(apiService, 'setAgreementTerms').mockResolvedValue(agreement('A1'));
    const end = vi.spyOn(apiService, 'endAgreement').mockResolvedValue(agreement('A1'));
    render(<NetworkPanel members={members} canEdit isAdmin onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText('Waiting for you to agree')).toBeInTheDocument();
    expect(screen.getAllByText('Not set yet')).toHaveLength(2);
    expect(screen.getAllByText('Every tier: 2 free a month, no visits after', { selector: 'td' }).length).toBeGreaterThan(0);
    const form = within(screen.getByRole('form', { name: 'Propose an agreement' }));
    await userEvent.type(form.getByLabelText(/Free visits a month/), '4');
    await userEvent.type(form.getByLabelText(/web address name/), 'studio-b');
    await userEvent.click(form.getByRole('button', { name: 'Propose with these terms' }));
    expect(propose).toHaveBeenCalledWith('studio-b', { ...OPEN, monthlyFreeVisits: 4 });
    expect(form.getByLabelText(/web address name/)).toHaveValue('');
    propose.mockRejectedValueOnce(new Error('No studio on the platform has that address'));
    await userEvent.type(form.getByLabelText(/web address name/), 'nowhere');
    await userEvent.click(form.getByRole('button', { name: 'Propose with these terms' }));
    expect(form.getByLabelText(/web address name/)).toHaveValue('nowhere');

    await userEvent.click(screen.getByRole('button', { name: 'Agree with Studio A2' }));
    expect(accept).toHaveBeenCalledWith('A2', { ...OPEN, monthlyFreeVisits: 4 });
    await userEvent.click(screen.getByRole('button', { name: 'Give Studio A1 the terms below' }));
    expect(terms).toHaveBeenCalledWith('A1', { ...OPEN, monthlyFreeVisits: 4 });
    await userEvent.click(screen.getByRole('button', { name: 'End the agreement with Studio A1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Decline the agreement with Studio A2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw the agreement with Studio A3' }));
    expect(end.mock.calls.map(([id]) => id)).toEqual(['A1', 'A2', 'A3']);
    expect(screen.queryByRole('button', { name: /Studio A4/ })).not.toBeInTheDocument();
  });

  it('shows the month\'s statement and visits, another month, and a ledger that cannot load', async () => {
    const ledgerLoad = stubLoad();
    render(<NetworkPanel members={members} canEdit isAdmin onBack={onBack} onToast={onToast} />);
    const statement = within(await screen.findByRole('table', { name: 'Statement' }));
    expect(statement.getByText('15.00')).toBeInTheDocument();
    const visits = within(screen.getByRole('table', { name: 'Visits' }));
    expect(visits.getByText('Asha Rao')).toBeInTheDocument();
    expect(visits.getByText('NET-ABC')).toBeInTheDocument();
    expect(visits.getByText('NET-DEF')).toBeInTheDocument();
    expect(visits.getAllByText('Studio B')).toHaveLength(2);
    ledgerLoad.mockResolvedValueOnce(ledger({ visits: [{ ...ledger().visits[0], memberName: null }] }));
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-11' } });
    await waitFor(() => expect(ledgerLoad).toHaveBeenLastCalledWith('2026-11'));
    ledgerLoad.mockResolvedValueOnce(ledger({ visits: [{ ...ledger().visits[0], memberName: null, memberRef: null }] }));
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-10' } });
    expect(await screen.findByText('A removed member')).toBeInTheDocument();
    ledgerLoad.mockResolvedValueOnce(ledger({ visits: [], statement: [] }));
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-09' } });
    expect(await screen.findByText('No visits away from home that month.')).toBeInTheDocument();
    ledgerLoad.mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('odd');
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '2026-08' } });
    expect(await screen.findByText('Offline')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('The visits could not be loaded.')).toBeInTheDocument();
  });

  it('only reads for a franchise owner, and explains roaming with one location', async () => {
    stubLoad({ rules: [], agreements: [], count: 1 });
    render(<NetworkPanel members={members} canEdit={false} isAdmin={false} onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText(/With a second location/)).toBeInTheDocument();
    expect(screen.getByText('You have no partner studios yet.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Check a pass' })).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Propose an agreement' })).not.toBeInTheDocument();
  });

  it('shows staff the rules without editing them, and no desk choice at one location', async () => {
    stubLoad({ rules: [], count: 2 });
    render(<NetworkPanel members={members} canEdit isAdmin={false} onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText('There are no rules yet.')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'New roaming rule' })).not.toBeInTheDocument();
    expect(screen.getByRole('form', { name: 'Home location' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Studio A1/ })).not.toBeInTheDocument();
  });

  it('shows a load error, keeps the last data after a failed reload, and ignores answers after it closes', async () => {
    stubLoad({ count: 1 });
    vi.spyOn(apiService, 'getRoamingRules').mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('odd').mockResolvedValue([]);
    const view = render(<NetworkPanel members={members} canEdit isAdmin onBack={onBack} onToast={onToast} />);
    expect(await screen.findByText('Offline')).toBeInTheDocument();
    expect(screen.queryByText('Loading the network…')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('The network could not be loaded.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('form', { name: 'Check a pass' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Desk')).not.toBeInTheDocument();
    view.unmount();

    const late = deferred<RoamingRule[]>();
    const failed = deferred<RoamingRule[]>();
    const lateLedger = deferred<NetworkLedger>();
    const failedLedger = deferred<NetworkLedger>();
    vi.spyOn(apiService, 'getRoamingRules').mockReturnValueOnce(late.promise).mockReturnValueOnce(failed.promise).mockResolvedValue([]);
    render(<NetworkPanel members={members} canEdit isAdmin onBack={onBack} onToast={onToast} />).unmount();
    render(<NetworkPanel members={members} canEdit isAdmin onBack={onBack} onToast={onToast} />).unmount();
    await act(async () => { late.resolve([]); failed.reject(new Error('late')); });
    vi.spyOn(apiService, 'getNetworkLedger').mockReturnValueOnce(lateLedger.promise).mockReturnValueOnce(failedLedger.promise);
    const third = render(<NetworkPanel members={members} canEdit isAdmin onBack={onBack} onToast={onToast} />);
    await screen.findByText('Visits and statement');
    third.unmount();
    const fourth = render(<NetworkPanel members={members} canEdit isAdmin onBack={onBack} onToast={onToast} />);
    await screen.findByText('Visits and statement');
    fourth.unmount();
    await act(async () => { lateLedger.resolve(ledger()); failedLedger.reject(new Error('late')); });
    expect(onToast).not.toHaveBeenCalled();
  });
});

describe('the network API calls', () => {
  it('reach their addresses', async () => {
    const echo = ({ body }: { body: unknown }) => ok(body ?? 'read');
    const fetch = mockFetch({
      'GET /network/me': echo, 'GET /network/rules': echo, 'POST /network/rules': echo, 'PUT /network/rules/R%201': echo, 'PUT /network/members/M1/home': echo,
      'GET /network/visits': echo, 'GET /network/agreements': echo, 'POST /network/agreements': echo, 'POST /network/agreements/A1/accept': echo,
      'PUT /network/agreements/A1/terms': echo, 'POST /network/agreements/A1/end': echo, 'POST /access/verify': echo
    });
    expect(await apiService.getMyNetwork()).toBe('read');
    expect(await apiService.getRoamingRules()).toBe('read');
    expect(await apiService.createRoamingRule(OPEN)).toEqual(OPEN);
    expect(await apiService.updateRoamingRule('R 1', OPEN)).toEqual(OPEN);
    expect(await apiService.setHomeLocation('M1', 'L2')).toEqual({ locationId: 'L2' });
    expect(await apiService.getNetworkLedger('2026-12')).toBe('read');
    expect(await apiService.getAgreements()).toBe('read');
    expect(await apiService.proposeAgreement('b', OPEN)).toEqual({ partnerSlug: 'b', terms: OPEN });
    expect(await apiService.acceptAgreement('A1', OPEN)).toEqual({ terms: OPEN });
    expect(await apiService.setAgreementTerms('A1', OPEN)).toEqual({ terms: OPEN });
    expect(await apiService.endAgreement('A1')).toEqual({});
    expect(await apiService.verifyAccessPass('t', 'L2')).toEqual({ token: 't', locationId: 'L2' });
    expect(requests(fetch)).toHaveLength(12);
    expect(String(fetch.mock.calls[5][0])).toContain('?month=2026-12');
  });
});
