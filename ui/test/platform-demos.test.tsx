// The console's Demos screen (#31): create a demo and see its sign-ins once, extend, reset, new sign-ins, delete.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { platformService } from '../src/services/platformService';
import type { DemoAccess, PlatformTenant } from '../src/types';
import { ADMIN, makeDemo, openConsole, SALES, TEMPLATES } from './platform-helpers';

const ACME = makeDemo();
const OLDER = makeDemo({ id: 't-old', slug: 'demo-99999999', name: 'Old Gym (demo)', demo: { ...ACME.demo!, prospect: 'Old Gym', templateId: 'multi-location-chain', createdByEmail: null } });

const access = (tenant: PlatformTenant, password = 'first-password-0001'): DemoAccess => ({
  tenant, url: `/t/${tenant.slug}`,
  credentials: ['admin', 'staff', 'member'].map((role) => ({ role: role as 'admin', email: `${role}@${tenant.slug}.example`, password: `${role}-${password}` }))
});

const row = (prospect: string) => screen.getByRole('link', { name: prospect }).closest('tr') as HTMLElement;
const press = (prospect: string, name: string) => userEvent.click(within(row(prospect)).getByRole('button', { name }));

beforeEach(() => {
  vi.spyOn(platformService, 'getDemos').mockResolvedValue([ACME, OLDER]);
  vi.spyOn(platformService, 'getDemoTemplates').mockResolvedValue(TEMPLATES);
});

describe('the demo list', () => {
  it('is platform sales\' start page, with each demo\'s template, creator, and expiry', async () => {
    await openConsole('/platform', SALES, 'Demos');
    await screen.findByRole('link', { name: 'Acme Fitness' });
    expect(within(row('Acme Fitness')).getAllByRole('cell').map((cell) => cell.textContent).slice(0, 4)).toEqual([
      'Acme Fitness/t/demo-0a1b2c3d', 'Boutique studio, single location', 'sam@vendor.test', '9 Jan 2027'
    ]);
    expect(row('Acme Fitness').querySelector('a')).toHaveAttribute('href', '/platform/tenants/t-acme');
    expect(within(row('Old Gym')).getByText('A removed account')).toBeInTheDocument();
    expect(within(row('Old Gym')).getByText('Multi-location chain')).toBeInTheDocument();
  });

  it('names a template it does not know by its id, and says when there are no demos or they could not load', async () => {
    vi.mocked(platformService.getDemoTemplates).mockRejectedValue(new Error('Templates could not be loaded'));
    vi.mocked(platformService.getDemos).mockRejectedValueOnce(new Error('Demos could not be loaded')).mockResolvedValueOnce([ACME]).mockResolvedValue([]);
    const view = await openConsole('/platform/demos', ADMIN, 'Demos');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('boutique-studio')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create a demo' })).not.toBeInTheDocument();
    view.unmount();
    await openConsole('/platform/demos', ADMIN, 'Demos');
    expect(await screen.findByText('There are no demos yet.')).toBeInTheDocument();
  });
});

describe('creating a demo', () => {
  it('sends the prospect and template, adds the demo first, and shows its sign-ins once', async () => {
    const created = makeDemo({ id: 't-new', slug: 'demo-12345678', name: 'Summit (demo)', demo: { ...ACME.demo!, prospect: 'Summit', templateId: 'multi-location-chain' } });
    const create = vi.spyOn(platformService, 'createDemo').mockRejectedValueOnce(new Error('You have 5 demos, the most one account may keep. Delete one first.')).mockResolvedValue(access(created));
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await openConsole('/platform/demos', SALES, 'Demos');
    await userEvent.click(await screen.findByRole('button', { name: 'Create a demo' }));
    const dialog = screen.getByRole('dialog', { name: 'Create a demo' });
    expect(within(dialog).getByText('One studio with a week of classes.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Who it is for'), 'Summit');
    await userEvent.selectOptions(within(dialog).getByLabelText('Template'), 'multi-location-chain');
    expect(within(dialog).getByText('Three clubs under one brand.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create demo' }));
    expect(await within(dialog).findByText('You have 5 demos, the most one account may keep. Delete one first.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create demo' }));
    expect(create).toHaveBeenLastCalledWith({ templateId: 'multi-location-chain', prospect: 'Summit' });

    const shown = await screen.findByRole('dialog', { name: 'Sign-ins for Summit (demo)' });
    expect(within(shown).getByText(`${window.location.origin}/t/demo-12345678`)).toBeInTheDocument();
    expect(within(shown).getByText('member-first-password-0001')).toBeInTheDocument();
    expect(within(shown).getByText('The passwords are shown only now. If they are lost, make new ones.')).toBeInTheDocument();
    await userEvent.click(within(shown).getByRole('button', { name: 'Copy all' }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/t/demo-12345678\nadmin: admin@demo-12345678.example / admin-first-password-0001\nstaff: staff@demo-12345678.example / staff-first-password-0001\nmember: member@demo-12345678.example / member-first-password-0001`);
    expect(await within(shown).findByText('Copied.')).toBeInTheDocument();
    await userEvent.click(within(shown).getByRole('button', { name: 'Copy all' }));
    expect(await within(shown).findByText('The browser did not allow copying. Select the text and copy it yourself.')).toBeInTheDocument();
    await userEvent.click(within(shown).getByRole('button', { name: 'I have saved them' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('The sign-ins for Summit (demo) were shown.')).toBeInTheDocument();
    const prospects = screen.getAllByRole('row').slice(1).map((line) => within(line).getAllByRole('link')[0].textContent);
    expect(prospects).toEqual(['Summit', 'Acme Fitness', 'Old Gym']);
  });

  it('can be cancelled', async () => {
    const create = vi.spyOn(platformService, 'createDemo');
    await openConsole('/platform/demos', SALES, 'Demos');
    await userEvent.click(await screen.findByRole('button', { name: 'Create a demo' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('changing a demo', () => {
  it('extends it, and says when that fails', async () => {
    const later = { ...ACME, demo: { ...ACME.demo!, expiresAt: '2027-01-20T10:00:00.000Z' } };
    const extend = vi.spyOn(platformService, 'extendDemo').mockResolvedValueOnce({ tenant: later }).mockRejectedValueOnce(new Error('The demo could not be extended'));
    await openConsole('/platform/demos', SALES, 'Demos');
    await screen.findByRole('link', { name: 'Acme Fitness' });
    await press('Acme Fitness', 'Extend');
    expect(extend).toHaveBeenCalledWith('t-acme');
    expect(await within(row('Acme Fitness')).findByText('20 Jan 2027')).toBeInTheDocument();
    expect(screen.getByText('Acme Fitness (demo) now expires in 14 days.')).toBeInTheDocument();
    await press('Acme Fitness', 'Extend');
    expect(await screen.findByText('The demo could not be extended')).toBeInTheDocument();
  });

  it('resets it only after confirmation', async () => {
    const reset = vi.spyOn(platformService, 'resetDemo').mockResolvedValue({ tenant: ACME });
    await openConsole('/platform/demos', SALES, 'Demos');
    await screen.findByRole('link', { name: 'Acme Fitness' });
    await press('Acme Fitness', 'Reset');
    const dialog = screen.getByRole('dialog', { name: 'Reset Acme Fitness (demo)?' });
    expect(within(dialog).getByText(/Its sign-ins keep their passwords, and everyone is signed out/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(reset).not.toHaveBeenCalled();
    await press('Acme Fitness', 'Reset');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reset' }));
    expect(await screen.findByText('Acme Fitness (demo) is back to its template.')).toBeInTheDocument();
    expect(reset).toHaveBeenCalledWith('t-acme');
  });

  it('makes new sign-ins after confirmation and shows them', async () => {
    vi.spyOn(platformService, 'regenerateDemoCredentials').mockResolvedValue(access(ACME, 'second-password-002'));
    await openConsole('/platform/demos', SALES, 'Demos');
    await screen.findByRole('link', { name: 'Acme Fitness' });
    await press('Acme Fitness', 'New sign-ins');
    expect(screen.getByText('The old passwords stop working, and anyone signed in with them is signed out.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Make new sign-ins' }));
    const shown = await screen.findByRole('dialog', { name: 'Sign-ins for Acme Fitness (demo)' });
    expect(within(shown).getByText('admin-second-password-002')).toBeInTheDocument();
  });

  it('deletes it after confirmation, and keeps it when the delete fails', async () => {
    const remove = vi.spyOn(platformService, 'deleteDemo').mockRejectedValueOnce(new Error('The demo could not be deleted')).mockResolvedValue(undefined);
    await openConsole('/platform/demos', SALES, 'Demos');
    await screen.findByRole('link', { name: 'Old Gym' });
    await press('Old Gym', 'Delete');
    expect(screen.getByText('The demo and all its sample data are removed at once. This cannot be undone.')).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('The demo could not be deleted')).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Old Gym' })).not.toBeInTheDocument());
    expect(screen.getByText('Old Gym (demo) was deleted.')).toBeInTheDocument();
    expect(remove).toHaveBeenCalledWith('t-old');
    expect(screen.getByRole('link', { name: 'Acme Fitness' })).toBeInTheDocument();
  });
});
