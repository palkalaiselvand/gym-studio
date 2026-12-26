import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrandingPanel } from '../src/components/admin/BrandingPanel';
import { MemberModal } from '../src/components/admin/MemberModal';
import { editableStatuses } from '../src/utils/membership';
import { DEFAULT_BRANDING } from '../src/branding/branding';
import { apiService } from '../src/services/apiService';
import { addMonths, formatDateTime } from '../src/utils/dates';
import { makeMember, makePricing, TODAY } from './helpers';

describe('MemberModal', () => {
  const input = (placeholder: string) => screen.getByPlaceholderText(placeholder) as HTMLInputElement;
  const selects = () => screen.getAllByRole('combobox') as HTMLSelectElement[];
  const dateInputs = () => Array.from(document.querySelectorAll('input[type="date"]')) as HTMLInputElement[];

  beforeEach(() => {
    vi.spyOn(apiService, 'getMembershipPricing').mockResolvedValue(makePricing((plan) => ({ offered: plan.id !== 'VIP' })));
  });

  it('renders nothing when closed', () => {
    const { container } = render(<MemberModal isOpen={false} memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('prefills an existing member and saves the edited details', async () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    const member = makeMember({ emergencyContact: { name: 'Pat', phone: '555-1', relation: 'Partner' } }, { notes: 'Locker 12' });
    render(<MemberModal isOpen memberToEdit={member} onClose={onClose} onSave={onSave} />);
    expect(screen.getByText(`Edit Member: ${member.name}`)).toBeInTheDocument();
    expect(input('e.g. jordan.m@example.com')).toBeDisabled();
    expect(input('e.g. Alex Miller')).toHaveValue('Pat');

    await userEvent.clear(input('e.g. Jordan Miller'));
    await userEvent.type(input('e.g. Jordan Miller'), 'Renamed Member');
    await userEvent.type(input('e.g. +1 (555) 123-4567'), '9');
    expect(await screen.findByRole('option', { name: 'Platinum (₹2,999/mo)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'VIP (₹4,999/mo) · not offered' })).toBeInTheDocument();
    await userEvent.selectOptions(selects()[0], 'Platinum');
    expect(screen.getByText('Platinum Plan Highlights:')).toBeInTheDocument();
    expect(screen.getByText('Recovery and training. Includes Steam and ice bath')).toBeInTheDocument();
    await userEvent.selectOptions(selects()[1], 'suspended');
    await userEvent.selectOptions(selects()[2], 'overdue');
    await userEvent.type(input('e.g. Alex Miller'), 'ricia');
    await userEvent.type(input('e.g. +1 (555) 999-8888'), '0');
    await userEvent.clear(input('e.g. Spouse / Sibling / Friend'));
    await userEvent.type(screen.getByPlaceholderText(/special medical/i), ' and towel');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));

    // Only what changed goes out, so the save cannot put back what someone else changed meanwhile.
    expect(onSave).toHaveBeenCalledWith({
      name: 'Renamed Member',
      phone: '555-01009',
      emergencyContact: { name: 'Patricia', phone: '555-10', relation: 'Family' },
      membership: { tier: 'Platinum', status: 'suspended', paymentStatus: 'overdue', pricePerMonth: 2999, perks: ['Steam and ice bath'], notes: 'Locker 12 and towel' }
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('sends nothing when nothing changed, and only the dates or notes that did', async () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    const member = makeMember({}, { notes: 'Locker 12' });
    const { rerender } = render(<MemberModal isOpen memberToEdit={member} onClose={onClose} onSave={onSave} />);
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<MemberModal isOpen memberToEdit={{ ...member }} onClose={onClose} onSave={onSave} />);
    fireEvent.change(dateInputs()[0], { target: { value: '2026-01-01' } });
    fireEvent.change(dateInputs()[1], { target: { value: '2099-01-01' } });
    await userEvent.clear(screen.getByPlaceholderText(/special medical/i));
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(onSave).toHaveBeenCalledWith({ membership: { startDate: '2026-01-01', endDate: '2099-01-01', notes: '' } });

    // A contact with no phone or relation yet: filling in the relation alone sends the contact.
    rerender(<MemberModal isOpen memberToEdit={makeMember({ emergencyContact: { name: 'Pat', phone: '', relation: '' } })} onClose={onClose} onSave={onSave} />);
    await userEvent.type(input('e.g. Spouse / Sibling / Friend'), 'Partner');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(onSave).toHaveBeenLastCalledWith({ emergencyContact: { name: 'Pat', phone: '', relation: 'Partner' } });
  });

  it('lists the membership activity newest first, apart from the staff notes', () => {
    const member = makeMember({}, {
      notes: 'Locker 12',
      activity: [
        { at: '2026-12-01T09:00:00.000Z', text: 'Enrollment captured.' },
        { at: '2026-12-02T09:00:00.000Z', text: 'Activated after payment was collected outside the app.' }
      ]
    });
    const { rerender } = render(<MemberModal isOpen memberToEdit={member} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByPlaceholderText(/special medical/i)).toHaveValue('Locker 12');
    const entries = within(screen.getByRole('list', { name: 'Membership activity' })).getAllByRole('listitem');
    expect(entries.map((entry) => entry.textContent)).toEqual([
      `${formatDateTime('2026-12-02T09:00:00.000Z')}: Activated after payment was collected outside the app.`,
      `${formatDateTime('2026-12-01T09:00:00.000Z')}: Enrollment captured.`
    ]);
    rerender(<MemberModal isOpen memberToEdit={makeMember({}, { activity: [] })} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(screen.queryByRole('list', { name: 'Membership activity' })).not.toBeInTheDocument();
  });

  it('offers only the statuses staff may set, and Paid only for members who are already paid', () => {
    const statusOptions = () => Array.from(selects()[1].options).map((option) => option.textContent);
    const { rerender } = render(<MemberModal isOpen memberToEdit={makeMember()} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(statusOptions()).toEqual(['Active', 'Suspended (Pause)']);
    expect(screen.getByRole('option', { name: 'Paid' })).toBeEnabled();
    rerender(<MemberModal isOpen memberToEdit={makeMember({}, { status: 'frozen' })} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(statusOptions()).toEqual(['Frozen', 'Suspended (Pause)']);
    rerender(<MemberModal isOpen memberToEdit={makeMember({}, { status: 'suspended' })} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(statusOptions()).toEqual(['Suspended (Pause)', 'Active']);
    rerender(<MemberModal isOpen memberToEdit={makeMember({}, { status: 'pending', paymentStatus: 'pending' })} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(statusOptions()).toEqual(['Pending Approval']);
    expect(screen.getByRole('option', { name: 'Paid' })).toBeDisabled();
  });

  it.each([
    ['active', ['active', 'suspended']], ['frozen', ['frozen', 'suspended']], ['suspended', ['suspended', 'active']],
    ['pending', ['pending']], ['expired', ['expired']], ['cancelled', ['cancelled']]
  ] as const)('lets staff move a %s membership only to %j', (current, allowed) => {
    expect(editableStatuses(current)).toEqual(allowed);
  });

  it('starts a new registration with defaults, validates, and builds a new membership', async () => {
    const onSave = vi.fn();
    render(<MemberModal isOpen memberToEdit={null} onClose={vi.fn()} onSave={onSave} />);
    expect(screen.getByText('Register New Member')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Active' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Paid' })).toBeDisabled();
    expect(dateInputs()[0]).toHaveValue(TODAY);

    fireEvent.change(dateInputs()[0], { target: { value: '' } });
    fireEvent.change(dateInputs()[1], { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: /register member/i }));
    expect(screen.getByText('Full name is required')).toBeInTheDocument();
    expect(screen.getByText('Valid email is required')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();

    // Presets do nothing without a start date, then extend from it.
    await userEvent.click(screen.getByRole('button', { name: '+1 Month' }));
    expect(dateInputs()[1]).toHaveValue('');
    fireEvent.change(dateInputs()[0], { target: { value: '2027-01-15' } });
    for (const [label, expected] of [['+1 Month', '2027-02-15'], ['+3 Months', '2027-04-15'], ['+6 Months', '2027-07-15'], ['+1 Year', '2028-01-15']]) {
      await userEvent.click(screen.getByRole('button', { name: label }));
      expect(dateInputs()[1]).toHaveValue(expected);
    }
    fireEvent.change(dateInputs()[1], { target: { value: '2027-12-31' } });

    await userEvent.type(input('e.g. Jordan Miller'), 'New Person');
    await userEvent.type(input('e.g. jordan.m@example.com'), 'new@example.com');
    expect(await screen.findByText(/Full studio access\. Includes All-hours access, Unlimited classes…/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /register member/i }));
    const payload = onSave.mock.calls[0][0];
    expect(payload.id).toBeUndefined();
    expect(payload.membership).toMatchObject({ tier: 'Gold', status: 'pending', paymentStatus: 'pending', startDate: '2027-01-15', endDate: '2027-12-31', pricePerMonth: 1999 });
    expect(payload.membership.id).toMatch(/^MS-\d{6}$/);
  });

  it('copes with a stored member that has a legacy tier and no emergency contact or IDs', async () => {
    const onSave = vi.fn();
    const legacy = makeMember({ emergencyContact: undefined as never }, { tier: 'Diamond' as never, id: '', notes: undefined as never });
    render(<MemberModal isOpen memberToEdit={legacy} onClose={vi.fn()} onSave={onSave} />);
    expect(input('e.g. Alex Miller')).toHaveValue('');
    expect(screen.getByText('Diamond Plan Highlights:')).toBeInTheDocument();
    await userEvent.type(input('e.g. Alex Miller'), 'Sam');
    await userEvent.type(screen.getByPlaceholderText(/special medical/i), 'New note');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(onSave).toHaveBeenCalledWith({ emergencyContact: { name: 'Sam', phone: '', relation: 'Family' }, membership: { notes: 'New note' } });
  });

  it('keeps a member\'s own price when their tier stays, and refuses a new tier while the plans cannot be loaded', async () => {
    vi.spyOn(apiService, 'getMembershipPricing').mockRejectedValueOnce(new Error('Offline')).mockRejectedValueOnce('boom');
    const onSave = vi.fn();
    const member = makeMember({}, { tier: 'Gold', pricePerMonth: 1799, perks: ['Old perk'] });
    const { unmount } = render(<MemberModal isOpen memberToEdit={member} onClose={vi.fn()} onSave={onSave} />);
    expect(await screen.findByText('The studio’s plans could not be loaded. Offline')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Gold' })).toBeInTheDocument();
    await userEvent.clear(screen.getByPlaceholderText(/special medical/i));
    await userEvent.type(screen.getByPlaceholderText(/special medical/i), 'Prefers mornings');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    // The tier stays, so its price and perks are not sent at all.
    expect(onSave).toHaveBeenCalledWith({ membership: { notes: 'Prefers mornings' } });
    await userEvent.selectOptions(selects()[0], 'Silver');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('The studio’s plans could not be loaded, so the price of this tier is unknown.');
    expect(onSave).toHaveBeenCalledTimes(1);
    unmount();
    render(<MemberModal isOpen memberToEdit={member} onClose={vi.fn()} onSave={onSave} />);
    expect(await screen.findByText('The studio’s plans could not be loaded. Please try again.')).toBeInTheDocument();
  });

  it('shows the plans as loading until they arrive, and ignores them after closing', async () => {
    let resolve: (value: ReturnType<typeof makePricing>) => void = () => {};
    vi.spyOn(apiService, 'getMembershipPricing').mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const { rerender } = render(<MemberModal isOpen memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByText('Loading the studio’s plans…')).toBeInTheDocument();
    rerender(<MemberModal isOpen={false} memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
    resolve(makePricing());
    await waitFor(() => expect(screen.queryByText(/Plan Highlights/)).not.toBeInTheDocument());

    let reject: (reason: unknown) => void = () => {};
    vi.spyOn(apiService, 'getMembershipPricing').mockReturnValueOnce(new Promise((_done, fail) => { reject = fail; }));
    rerender(<MemberModal isOpen memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
    rerender(<MemberModal isOpen={false} memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
    reject(new Error('late'));
    rerender(<MemberModal isOpen memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(await screen.findByText(/Full studio access/)).toBeInTheDocument();
    expect(screen.queryByText(/late/)).not.toBeInTheDocument();
  });

  it('shows a plan without perks by its description alone', async () => {
    vi.spyOn(apiService, 'getMembershipPricing').mockResolvedValue(makePricing());
    render(<MemberModal isOpen memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
    await screen.findByRole('option', { name: 'VIP (₹4,999/mo)' });
    await userEvent.selectOptions(selects()[0], 'VIP');
    expect(screen.getByText('All-inclusive.')).toBeInTheDocument();
  });

  // New York changes its clocks between January and April, and is behind UTC; Kolkata is ahead of UTC and never
  // changes them. The presets work on calendar dates, so both give the same end dates.
  it.each(['America/New_York', 'Asia/Kolkata'])('extends by whole calendar months in %s', async (timeZone) => {
    const savedTz = process.env.TZ;
    process.env.TZ = timeZone;
    try {
      render(<MemberModal isOpen memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
      for (const [start, label, expected] of [
        ['2027-01-15', '+3 Months', '2027-04-15'],
        ['2027-04-01', '+6 Months', '2027-10-01'],
        ['2027-09-30', '+1 Year', '2028-09-30'],
        // A day the target month lacks becomes its last day, as the API does for renewals.
        ['2027-01-31', '+1 Month', '2027-02-28'],
        ['2027-11-30', '+3 Months', '2028-02-29']
      ]) {
        fireEvent.change(dateInputs()[0], { target: { value: start } });
        await userEvent.click(screen.getByRole('button', { name: label }));
        expect(dateInputs()[1]).toHaveValue(expected);
      }
    } finally {
      process.env.TZ = savedTz;
    }
  });

  it('proposes a one-year term for a new registration, starting today', () => {
    render(<MemberModal isOpen memberToEdit={null} onClose={vi.fn()} onSave={vi.fn()} />);
    expect(dateInputs()[0]).toHaveValue(TODAY);
    expect(dateInputs()[1]).toHaveValue(addMonths(TODAY, 12));
  });

  it('keeps automatic renewal off, closes from cancel, the icon, and the backdrop', async () => {
    const onClose = vi.fn();
    render(<MemberModal isOpen memberToEdit={makeMember()} onClose={onClose} onSave={vi.fn()} />);
    const autoRenew = screen.getByRole('checkbox');
    expect(autoRenew).toBeDisabled();
    expect(autoRenew).not.toBeChecked();
    await userEvent.click(screen.getByText('1. Member Identity'));
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(document.querySelector('.modal-header .btn-icon') as HTMLElement);
    await userEvent.click(document.querySelector('.modal-backdrop') as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe('BrandingPanel', () => {
  it('has no license section any more (#43)', () => {
    render(<BrandingPanel onBack={vi.fn()} />);
    expect(screen.queryByText(/license/i)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your studio’s data' })).toBeInTheDocument();
  });

  const user = () => userEvent.setup({ applyAccept: false });
  const logoInput = () => document.querySelector('input[accept^="image/png"]') as HTMLInputElement;


  it('edits and previews branding live, then saves it', async () => {
    const save = vi.spyOn(apiService, 'updateBranding').mockImplementation(async (branding) => branding);
    render(<BrandingPanel onBack={vi.fn()} />);
    const u = user();
    await u.clear(screen.getByLabelText('Studio name'));
    await u.type(screen.getByLabelText('Studio name'), 'Iron Works');
    await u.clear(screen.getByLabelText('Tagline'));
    await u.type(screen.getByLabelText('Tagline'), 'Lift more');
    // Gym Studio is sold in India only: there is no country to choose, and prices show in rupees.
    expect(screen.queryByLabelText(/country/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Indian rupee/)).toBeInTheDocument();
    expect(screen.getByText(/displays as/).textContent).toContain('₹1,499');
    fireEvent.input(screen.getByLabelText('Primary color'), { target: { value: '#112233' } });
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('#112233');
    await u.selectOptions(screen.getByLabelText('Color theme'), 'light');
    expect(document.documentElement.dataset.theme).toBe('light');
    await u.selectOptions(screen.getByLabelText('Color theme'), 'dark');
    for (const font of ['system', 'arial', 'georgia', 'modern']) {
      await u.selectOptions(screen.getByLabelText('Font family'), font);
    }
    expect(document.documentElement.style.getPropertyValue('--font-main')).toContain('Plus Jakarta Sans');
    await u.click(screen.getByRole('button', { name: /save branding/i }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Iron Works', tagline: 'Lift more', countryCode: 'IN', currency: 'INR', primaryColor: '#112233', theme: 'dark', fontFamily: 'modern' }));
    expect(await screen.findByText('Configuration saved.')).toBeInTheDocument();
    await u.type(screen.getByLabelText('Tagline'), '!');
    expect(screen.queryByText('Configuration saved.')).not.toBeInTheDocument();
  });

  it('reports save failures', async () => {
    vi.spyOn(apiService, 'updateBranding').mockRejectedValueOnce(new Error('Studio name must be 2-60 characters')).mockRejectedValueOnce('boom');
    render(<BrandingPanel onBack={vi.fn()} />);
    await user().click(screen.getByRole('button', { name: /save branding/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Studio name must be 2-60 characters');
    await user().click(screen.getByRole('button', { name: /save branding/i }));
    await waitFor(() => expect(screen.getAllByRole('alert')[0]).toHaveTextContent('Branding could not be saved.'));
  });

  it('accepts a small image logo, rejects other files, and can return to the default icon', async () => {
    render(<BrandingPanel onBack={vi.fn()} />);
    const u = user();
    fireEvent.change(logoInput(), { target: { files: [] } });
    expect(screen.queryByAltText('Logo preview')).not.toBeInTheDocument();
    await u.upload(logoInput(), new File(['gif'], 'logo.gif', { type: 'image/gif' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Logo must be a PNG, JPEG, WebP or SVG image.');
    await u.upload(logoInput(), new File([new Uint8Array(130 * 1024 + 1)], 'big.png', { type: 'image/png' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Logo must be 130 KB or smaller.');
    await u.upload(logoInput(), new File(['png'], 'logo.png', { type: 'image/png' }));
    expect(await screen.findByAltText('Logo preview')).toHaveAttribute('src', expect.stringMatching(/^data:image\/png;base64,/));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Use default icon' }));
    expect(screen.queryByAltText('Logo preview')).not.toBeInTheDocument();
  });


  it('downloads diagnostics and the data export, and reports download failures', async () => {
    vi.spyOn(apiService, 'downloadSupportDiagnostics').mockResolvedValueOnce(new Blob(['d'])).mockRejectedValueOnce('boom');
    vi.spyOn(apiService, 'downloadCustomerExport').mockResolvedValueOnce(new Blob(['e'])).mockRejectedValueOnce(new Error('Forbidden'));
    const createObjectURL = vi.fn(() => 'blob:download');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download); });
    render(<BrandingPanel onBack={vi.fn()} />);

    await user().click(screen.getByRole('button', { name: /download support diagnostics/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /export customer data/i })).toBeEnabled());
    await user().click(screen.getByRole('button', { name: /export customer data/i }));
    await waitFor(() => expect(clicked).toEqual(['gym-studio-support-diagnostics.json', 'gym-studio-data-export.json']));
    expect(document.querySelector('a[download]')).toBeNull();
    // The object URL is released a second later.
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledTimes(2));

    await user().click(screen.getByRole('button', { name: /export customer data/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Forbidden');
    await user().click(screen.getByRole('button', { name: /download support diagnostics/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Admin download could not be generated.'));
  });

  it('restores the saved branding when leaving without saving', async () => {
    const onBack = vi.fn();
    render(<BrandingPanel onBack={onBack} />);
    fireEvent.input(screen.getByLabelText('Primary color'), { target: { value: '#112233' } });
    await userEvent.click(screen.getByRole('button', { name: /back to directory/i }));
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe(DEFAULT_BRANDING.primaryColor);
    expect(onBack).toHaveBeenCalled();
  });
});
