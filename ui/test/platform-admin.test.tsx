// What only platform administrators open: plan definitions (#22), platform users (#21), the audit log (#19), and
// diagnostics (#45).
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { platformService } from '../src/services/platformService';
import { formatDuration, formatShare } from '../src/components/platform/format';
import type { PlatformAuditEvent, PlatformAuditPage, PlatformDiagnostics, PlatformUserCredentials } from '../src/types';
import { deferred } from './helpers';
import { ADMIN, makePlatformUser, makeTenant, openConsole, PLANS, SALES } from './platform-helpers';

const dialog = () => screen.getByRole('dialog');
const inDialog = (name: string) => within(dialog()).getByRole('button', { name });
const noDialog = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

describe('plans', () => {
  beforeEach(() => {
    vi.spyOn(platformService, 'getPlans').mockResolvedValue(PLANS);
  });
  const edit = async () => {
    await openConsole('/platform/plans', ADMIN, 'Plans');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit the Growth plan' }));
  };
  const retype = async (label: string, value: string) => {
    await userEvent.clear(within(dialog()).getByLabelText(label));
    await userEvent.type(within(dialog()).getByLabelText(label), value);
  };

  it('lists limits and features, and reports a failed load', async () => {
    vi.spyOn(platformService, 'getPlans').mockRejectedValueOnce(new Error('Plans could not be loaded')).mockResolvedValue([{ ...PLANS[0], features: [] }, PLANS[1]]);
    await openConsole('/platform/plans', ADMIN, 'Plans');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    const growth = await screen.findByRole('region', { name: 'Growth' });
    expect(growth).toHaveTextContent('Staff seats10Locations3Members5,000');
    expect(within(growth).getByText('Facility operations')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Starter' })).getByText('None')).toBeInTheDocument();
  });

  it('saves an extended plan at once, and shows a failure in the dialog', async () => {
    await edit();
    expect(within(dialog()).getByLabelText('Staff seats')).toHaveFocus();
    const save = vi.spyOn(platformService, 'savePlan')
      .mockRejectedValueOnce(new Error('The plan could not be saved'))
      .mockImplementation(async (code, plan) => ({ code, ...plan }));
    await retype('Staff seats', '12');
    await userEvent.click(within(dialog()).getByLabelText('Support portal'));
    await userEvent.click(inDialog('Save plan'));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('The plan could not be saved');
    await userEvent.click(inDialog('Save plan'));
    await noDialog();
    expect(save).toHaveBeenLastCalledWith('GROWTH', {
      includedSeats: 12, maxLocations: 3, maxActiveMembers: 5000, features: ['member-directory', 'class-booking', 'facility-ops', 'support-portal']
    });
    expect(screen.getByText('The Growth plan was saved.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Growth' })).toHaveTextContent('Staff seats12');
    expect(screen.getByRole('region', { name: 'Starter' })).toHaveTextContent('Staff seats3');
    expect(screen.getByRole('button', { name: 'Edit the Growth plan' })).toHaveFocus();
  });

  it('asks before taking something away, and keeps what was typed when that is cancelled', async () => {
    await edit();
    const save = vi.spyOn(platformService, 'savePlan').mockImplementation(async (code, plan) => ({ code, ...plan }));
    await retype('Locations', '2');
    await userEvent.click(within(dialog()).getByLabelText('Facility operations'));
    await userEvent.click(inDialog('Save plan'));
    expect(screen.getByRole('dialog', { name: 'Reduce the Growth plan?' })).toBeInTheDocument();
    expect(within(dialog()).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Locations: 3 → 2. Tenants above it keep what they have, but cannot add more.',
      'Facility operations: turned off for every tenant on this plan.'
    ]);
    await userEvent.click(inDialog('Cancel'));
    expect(within(dialog()).getByLabelText('Locations')).toHaveValue(2);
    expect(save).not.toHaveBeenCalled();
    await userEvent.click(inDialog('Save plan'));
    await userEvent.click(inDialog('Save plan'));
    await noDialog();
    expect(save).toHaveBeenCalledWith('GROWTH', { includedSeats: 10, maxLocations: 2, maxActiveMembers: 5000, features: ['member-directory', 'class-booking'] });
  });

  it('changes nothing when editing is cancelled', async () => {
    await edit();
    await userEvent.click(inDialog('Cancel'));
    await noDialog();
  });
});

describe('platform users', () => {
  const credentials = (user: PlatformUserCredentials['user']): PlatformUserCredentials =>
    ({ user: { ...user, mustChangePassword: true }, temporaryPassword: 'one-time-secret' });
  const row = (email: string) => screen.getByRole('cell', { name: email }).closest('tr') as HTMLElement;

  beforeEach(() => {
    vi.spyOn(platformService, 'getUsers').mockResolvedValue([ADMIN, SALES]);
  });

  it('lists accounts, leaves the own one alone, and reports a failed load', async () => {
    vi.spyOn(platformService, 'getUsers').mockRejectedValueOnce(new Error('Platform accounts could not be loaded'));
    await openConsole('/platform/users', ADMIN, 'Platform users');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('cell', { name: SALES.email })).toBeInTheDocument();
    expect(within(row(ADMIN.email)).queryByRole('button')).not.toBeInTheDocument();
    expect(within(row(ADMIN.email)).getByText('Your account. Another administrator can change it.')).toBeInTheDocument();
  });

  it('adds an account and shows its temporary password once', async () => {
    const newcomer = makePlatformUser('nia', 'platform-admin');
    const create = vi.spyOn(platformService, 'createUser')
      .mockRejectedValueOnce(new Error('A platform account already exists for this email address'))
      .mockResolvedValue(credentials(newcomer));
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error('not allowed'));
    await openConsole('/platform/users', ADMIN, 'Platform users');
    await userEvent.click(await screen.findByRole('button', { name: 'Add a user' }));
    await userEvent.click(inDialog('Cancel'));
    await userEvent.click(screen.getByRole('button', { name: 'Add a user' }));
    await userEvent.type(within(dialog()).getByLabelText('Email address'), newcomer.email);
    await userEvent.selectOptions(within(dialog()).getByRole('combobox', { name: 'Role' }), 'platform-admin');
    await userEvent.click(inDialog('Add user'));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('already exists');
    await userEvent.click(inDialog('Add user'));
    expect(create).toHaveBeenLastCalledWith(newcomer.email, 'platform-admin');

    expect(await screen.findByRole('dialog', { name: 'Temporary password' })).toBeInTheDocument();
    expect(within(dialog()).getByLabelText('Temporary password')).toHaveValue('one-time-secret');
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await userEvent.click(inDialog('Copy'));
    expect(writeText).toHaveBeenCalledWith('one-time-secret');
    expect(await within(dialog()).findByText('Copied.')).toBeInTheDocument();
    await userEvent.click(inDialog('Copy'));
    expect(await within(dialog()).findByText(/did not allow copying/)).toBeInTheDocument();
    // Escape must not lose the password.
    await userEvent.keyboard('{Escape}');
    await userEvent.click(inDialog('I have saved it'));
    await noDialog();
    expect(document.body).not.toHaveTextContent('one-time-secret');
    expect(within(row(newcomer.email)).getByText('Temporary password')).toBeInTheDocument();
  });

  it('disables an account after asking, and enables it again', async () => {
    const disabled = { ...SALES, active: false };
    const disable = vi.spyOn(platformService, 'disableUser').mockRejectedValueOnce(new Error('This is the last active platform administrator.')).mockResolvedValue(disabled);
    const enable = vi.spyOn(platformService, 'enableUser').mockRejectedValueOnce(new Error('The platform account could not be enabled')).mockResolvedValue(SALES);
    await openConsole('/platform/users', ADMIN, 'Platform users');
    await userEvent.click(await screen.findByRole('button', { name: `Disable ${SALES.email}` }));
    expect(disable).not.toHaveBeenCalled();
    await userEvent.click(inDialog('Disable'));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('This is the last active platform administrator.');
    await userEvent.click(inDialog('Disable'));
    await noDialog();
    expect(within(row(SALES.email)).getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByText(`${SALES.email} was disabled.`)).toBeInTheDocument();

    const button = screen.getByRole('button', { name: `Enable ${SALES.email}` });
    expect(button).toHaveFocus();
    await userEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('The platform account could not be enabled');
    await userEvent.click(button);
    expect(enable).toHaveBeenLastCalledWith(SALES.id);
    expect(await within(row(SALES.email)).findByText('Active')).toBeInTheDocument();
  });

  it('changes a role in both directions, after saying what it means', async () => {
    const change = vi.spyOn(platformService, 'changeUserRole').mockImplementation(async (_id, role) => ({ ...SALES, role }));
    await openConsole('/platform/users', ADMIN, 'Platform users');
    const press = () => userEvent.click(screen.getByRole('button', { name: `Change role of ${SALES.email}` }));
    await screen.findByRole('cell', { name: SALES.email });
    await press();
    expect(dialog()).toHaveTextContent('They will see every tenant');
    await userEvent.click(inDialog('Change role'));
    await noDialog();
    expect(change).toHaveBeenLastCalledWith(SALES.id, 'platform-admin');
    expect(screen.getByText(`The role of ${SALES.email} is now Platform administrator.`)).toBeInTheDocument();
    await press();
    expect(dialog()).toHaveTextContent('They will see demo tenants only.');
    await userEvent.click(inDialog('Change role'));
    await noDialog();
    expect(change).toHaveBeenLastCalledWith(SALES.id, 'platform-sales');
  });

  it('resets a password after asking, and shows the temporary one', async () => {
    vi.spyOn(platformService, 'resetUserPassword').mockResolvedValue(credentials(SALES));
    await openConsole('/platform/users', ADMIN, 'Platform users');
    const button = await screen.findByRole('button', { name: `Reset password of ${SALES.email}` });
    await userEvent.click(button);
    await userEvent.click(inDialog('Cancel'));
    expect(platformService.resetUserPassword).not.toHaveBeenCalled();
    await userEvent.click(button);
    await userEvent.click(inDialog('Reset password'));
    expect(await screen.findByRole('textbox', { name: 'Temporary password' })).toHaveValue('one-time-secret');
    await userEvent.click(inDialog('I have saved it'));
    expect(button).toHaveFocus();
  });
});

describe('the audit log', () => {
  const entry = (id: string, overrides: Partial<PlatformAuditEvent> = {}): PlatformAuditEvent => ({
    id, occurredAt: '2026-12-24T10:15:30.000Z', actorPlatformUserId: ADMIN.id, action: 'tenant.plan-changed', outcome: 'success',
    tenantId: 't-iron', targetPlatformUserId: null, details: {}, ...overrides
  });
  const page = (events: PlatformAuditEvent[], nextBefore: string | null = null): PlatformAuditPage => ({ events, nextBefore });
  const cells = () => screen.getAllByRole('row').slice(1).map((tr) => within(tr).getAllByRole('cell').map((cell) => cell.textContent));

  beforeEach(() => {
    vi.spyOn(platformService, 'getTenants').mockResolvedValue([makeTenant()]);
    vi.spyOn(platformService, 'getUsers').mockResolvedValue([ADMIN, SALES]);
  });

  it('names who did what to whom, and what changed', async () => {
    vi.spyOn(platformService, 'getAuditLog').mockResolvedValue(page([
      entry('1', { details: { planCode: 'STARTER', previousPlanCode: 'GROWTH' } }),
      entry('2', { action: 'tenant.limits-changed', tenantId: 't-gone', details: { maxSeats: 5, maxLocations: null, previousMaxSeats: null, previousMaxLocations: null } }),
      entry('3', { action: 'platform-user.role-changed', outcome: 'denied', actorPlatformUserId: 'PLU-gone', tenantId: null, targetPlatformUserId: SALES.id, details: { role: 'platform-admin' } }),
      entry('4', { action: 'session.signed-in', outcome: 'failed', actorPlatformUserId: null, tenantId: null }),
      entry('5', { action: 'platform-user.disabled', tenantId: null, targetPlatformUserId: 'PLU-gone' })
    ]));
    await openConsole('/platform/audit', ADMIN, 'Audit log');
    await screen.findAllByText('Iron Works', { selector: 'td' });
    const time = '24 Dec 2026, 10:15:30 am';
    expect(cells().map((row) => row.map((text) => text!.replace(/\s/g, ' ')))).toEqual([
      [time, 'Changed a tenant’s plan', 'Done', ADMIN.email, 'Iron Works', 'Plan code: GROWTH → STARTER'],
      [time, 'Changed a tenant’s limits', 'Done', ADMIN.email, 'Tenant t-gone', 'Max seats: not set → 5'],
      [time, 'Changed a role', 'Refused', 'PLU-gone', SALES.email, 'Role: platform-admin'],
      [time, 'Signed in', 'Failed', 'No account', '–', ''],
      [time, 'Disabled a platform user', 'Done', ADMIN.email, 'PLU-gone', '']
    ]);
    expect(screen.getByText('5 entries. These are all of them')).toBeInTheDocument();
  });

  it('filters by tenant and action, and starts with the tenant its address names', async () => {
    const getAuditLog = vi.spyOn(platformService, 'getAuditLog').mockResolvedValue(page([entry('1')]));
    await openConsole('/platform/audit?tenantId=t-gone', ADMIN, 'Audit log');
    // The heading can be in the page a moment before the log's first request starts.
    await waitFor(() => expect(getAuditLog).toHaveBeenLastCalledWith({ tenantId: 't-gone' }));
    const tenant = screen.getByRole('combobox', { name: 'Tenant' });
    expect(tenant).toHaveValue('t-gone');
    await screen.findByRole('option', { name: 'Iron Works' });
    await userEvent.selectOptions(tenant, 'Iron Works');
    expect(getAuditLog).toHaveBeenLastCalledWith({ tenantId: 't-iron' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'Changed a role');
    expect(getAuditLog).toHaveBeenLastCalledWith({ tenantId: 't-iron', action: 'platform-user.role-changed' });
    getAuditLog.mockResolvedValue(page([]));
    await userEvent.selectOptions(tenant, 'All tenants');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'All actions');
    expect(getAuditLog).toHaveBeenLastCalledWith({ tenantId: undefined, action: undefined });
    expect(await screen.findByText('No entries match.')).toBeInTheDocument();
  });

  it('adds older entries, one page at a time', async () => {
    const slow = deferred<PlatformAuditPage>();
    const getAuditLog = vi.spyOn(platformService, 'getAuditLog')
      .mockResolvedValueOnce(page([entry('2')], '2'))
      .mockRejectedValueOnce(new Error('The audit log could not be loaded'))
      .mockReturnValue(slow.promise);
    await openConsole('/platform/audit', ADMIN, 'Audit log');
    const older = await screen.findByRole('button', { name: 'Show older entries' });
    expect(screen.getByText('1 entry, newest first')).toBeInTheDocument();
    await userEvent.click(older);
    expect(await screen.findByRole('alert')).toHaveTextContent('The audit log could not be loaded');
    await userEvent.click(older);
    await userEvent.click(older);
    expect(getAuditLog).toHaveBeenCalledTimes(3);
    expect(getAuditLog).toHaveBeenLastCalledWith({ tenantId: undefined, before: '2' });
    await act(async () => slow.resolve(page([entry('1')])));
    expect(cells()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Show older entries' })).not.toBeInTheDocument();
  });

  it('still shows the log when names cannot be loaded, and reports a log that cannot be', async () => {
    vi.spyOn(platformService, 'getUsers').mockRejectedValue(new Error('Platform accounts could not be loaded'));
    vi.spyOn(platformService, 'getAuditLog').mockRejectedValueOnce(new Error('Down')).mockResolvedValue(page([entry('1')]));
    await openConsole('/platform/audit', ADMIN, 'Audit log');
    expect(await screen.findByRole('alert')).toHaveTextContent('Down');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('cell', { name: 'Tenant t-iron' })).toBeInTheDocument();
    expect(screen.getByText(/^Names could not be loaded, so the log shows ids/)).toBeInTheDocument();
  });
});

describe('diagnostics', () => {
  const report = (overrides: Partial<PlatformDiagnostics> = {}): PlatformDiagnostics => ({
    generatedAt: '2026-12-26T10:00:00.000Z', applicationVersion: '1.4.0', nodeVersion: 'v22.11.0', runtime: 'production',
    uptimeSeconds: 93_784, database: { storage: 'PostgreSQL', schemaVersion: { applied: 21, latest: 21 } },
    jobs: [
      {
        name: 'membership-lifecycle', isHealthy: true, lastSucceededAt: '2026-12-26T09:59:00.000Z',
        lastRun: { name: 'membership-lifecycle', startedAt: '2026-12-26T09:58:59.000Z', finishedAt: '2026-12-26T09:59:00.000Z', outcome: 'succeeded' }
      },
      {
        name: 'demo-purge', isHealthy: true, lastSucceededAt: '2026-12-26T09:59:00.000Z',
        lastRun: { name: 'demo-purge', startedAt: '2026-12-26T09:58:59.000Z', finishedAt: '2026-12-26T09:59:00.000Z', outcome: 'succeeded' }
      },
      {
        name: 'housekeeping', isHealthy: true, lastSucceededAt: '2026-12-26T09:59:00.000Z',
        lastRun: { name: 'housekeeping', startedAt: '2026-12-26T09:58:59.000Z', finishedAt: '2026-12-26T09:59:00.000Z', outcome: 'succeeded' }
      }
    ],
    tenants: { total: 7, byStatus: { active: 5, suspended: 1, offboarding: 1, deleted: 0 }, demos: 3 },
    ...overrides
  });
  const jobRows = () => within(screen.getByRole('region', { name: 'Scheduled jobs' })).getAllByRole('row').slice(1)
    .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));
  const facts = (name: string) => within(screen.getByRole('region', { name })).getAllByRole('definition').map((fact) => fact.textContent);

  it('shows the service, the jobs, and the tenants, and says when all is well', async () => {
    const load = vi.spyOn(platformService, 'getDiagnostics').mockResolvedValue(report());
    await openConsole('/platform/diagnostics', ADMIN, 'Diagnostics');
    expect(await screen.findByText('Every scheduled job succeeded in the last 10 minutes, and the database is up to date.')).toHaveClass('pc-notice');
    expect(facts('Service')).toEqual(['1.4.0', 'production', 'v22.11.0', '1 day 2 hours', 'PostgreSQL', '21 of 21 applied']);
    expect(jobRows().map((row) => [row[0], row[1], row[3]])).toEqual([
      ['Membership lifecycle', 'Healthy', 'Succeeded'], ['Expired demo removal', 'Healthy', 'Succeeded'], ['Housekeeping', 'Healthy', 'Succeeded']
    ]);
    expect(facts('Tenants')).toEqual(['7', '5', '1', '1', '0', '3']);
    expect(screen.getByText(/^Checked .* \(UTC\)$/)).toHaveAttribute('role', 'status');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('names the jobs that need attention and a database that is behind', async () => {
    const [lifecycle, purge, housekeeping] = report().jobs;
    vi.spyOn(platformService, 'getDiagnostics').mockResolvedValue(report({
      uptimeSeconds: 45,
      database: { storage: 'PostgreSQL', schemaVersion: { applied: 19, latest: 21 } },
      jobs: [
        { ...lifecycle, isHealthy: false, lastRun: { ...lifecycle.lastRun!, outcome: 'failed' } },
        { ...purge, isHealthy: false, lastRun: null, lastSucceededAt: null },
        housekeeping
      ]
    }));
    await openConsole('/platform/diagnostics', ADMIN, 'Diagnostics');
    expect(await screen.findByText(
      'Membership lifecycle, Expired demo removal have not succeeded in the last 10 minutes. The database is missing migrations.'
    )).toHaveClass('pc-warning');
    expect(facts('Service')).toContain('19 of 21 applied Behind');
    expect(facts('Service')).toContain('45 seconds');
    expect(jobRows()[0].slice(1, 4)).toEqual(['Needs attention', expect.any(String), 'Failed']);
    expect(jobRows()[1].slice(1)).toEqual(['Needs attention', 'Never', '–', 'Never']);
  });

  it('says so for one job, and for a database without migrations', async () => {
    const [lifecycle, purge, housekeeping] = report().jobs;
    vi.spyOn(platformService, 'getDiagnostics').mockResolvedValue(report({
      database: { storage: 'In memory', schemaVersion: null }, jobs: [lifecycle, purge, { ...housekeeping, isHealthy: false }]
    }));
    await openConsole('/platform/diagnostics', ADMIN, 'Diagnostics');
    expect(await screen.findByText('Housekeeping has not succeeded in the last 10 minutes.')).toBeInTheDocument();
    expect(facts('Service')).toContain('Not used by this database');
  });

  it('checks again on request, and keeps the last report when that fails', async () => {
    const load = vi.spyOn(platformService, 'getDiagnostics')
      .mockRejectedValueOnce(new Error('Diagnostics could not be generated'))
      .mockResolvedValueOnce(report())
      .mockRejectedValueOnce(new Error('Try later'))
      .mockResolvedValueOnce(report({ applicationVersion: '1.5.0' }));
    await openConsole('/platform/diagnostics', ADMIN, 'Diagnostics');
    expect(await screen.findByRole('alert')).toHaveTextContent('The diagnostics could not be loadedDiagnostics could not be generated');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('region', { name: 'Service' });
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The diagnostics could not be checked again. Try later');
    expect(facts('Service')[0]).toBe('1.4.0');
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(facts('Service')[0]).toBe('1.5.0'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('is for platform administrators only', async () => {
    await openConsole('/platform/diagnostics', SALES, 'You cannot open this page');
    expect(screen.getByText(/“Diagnostics” is not available to your role, Platform sales/)).toBeInTheDocument();
  });
});

describe('durations and shares', () => {
  it.each([
    [0, '0 seconds'], [1, '1 second'], [59, '59 seconds'], [60, '1 minute'], [3599, '59 minutes'], [3600, '1 hour'],
    [3660, '1 hour 1 minute'], [7320, '2 hours 2 minutes'], [86_400, '1 day'], [90_000, '1 day 1 hour'], [1_036_800, '12 days']
  ])('words %i seconds as %s', (seconds, words) => {
    expect(formatDuration(seconds)).toBe(words);
  });

  it('gives a share with at most one decimal, and nothing out of nothing as 0%', () => {
    expect(formatShare(1, 3)).toBe('33.3%');
    expect(formatShare(0, 0)).toBe('0%');
    expect(formatShare(5, 5)).toBe('100%');
  });
});
