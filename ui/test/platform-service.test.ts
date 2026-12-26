// The console's service (#20) against a stubbed fetch: its addresses, its own CSRF token, and its failures.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from '../src/services/apiService';
import { platformService } from '../src/services/platformService';
import { fail, mockFetch, ok, requests } from './helpers';
import { ADMIN } from './platform-helpers';

const session = (csrfToken: string) => ok({ user: ADMIN, csrfToken });
const csrfOf = (init: unknown) => new Headers((init as RequestInit).headers).get('X-CSRF-Token');

beforeEach(async () => {
  // Every test starts signed out.
  platformService.onSessionEnd(null);
  mockFetch({ 'POST /platform/auth/logout': ok(undefined) });
  await platformService.signOut();
  apiService.setCsrfToken(null);
});

describe('platformService', () => {
  it('signs in, sends its own CSRF token with changes only, and stops after signing out', async () => {
    apiService.setCsrfToken('tenant-token');
    const mock = mockFetch({
      'POST /platform/auth/login': session('platform-token'),
      'GET /platform/plans': ok([]),
      'POST /platform/users/u%2F1/enable': ok(ADMIN),
      'POST /platform/auth/logout': ok(undefined),
      'POST /auth/logout': ok(undefined)
    });
    expect(await platformService.signIn('a@b.co', 'pw')).toEqual(ADMIN);
    await platformService.getPlans();
    await platformService.enableUser('u/1');
    await platformService.signOut();
    await expect(platformService.enableUser('u/1')).resolves.toEqual(ADMIN);
    await apiService.logout();

    expect(mock.mock.calls.map(([, init]) => csrfOf(init))).toEqual([null, null, 'platform-token', 'platform-token', null, 'tenant-token']);
    expect(mock.mock.calls.every(([, init]) => (init as RequestInit).credentials === 'include')).toBe(true);
    expect(JSON.parse((mock.mock.calls[0][1] as RequestInit).body as string)).toEqual({ email: 'a@b.co', password: 'pw' });
  });

  it('restores a session, and takes the new token of a changed password', async () => {
    const mock = mockFetch({
      'GET /platform/auth/me': session('first'),
      'POST /platform/auth/password': session('second'),
      'PUT /platform/plans/STARTER': ok({})
    });
    expect(await platformService.getCurrentUser()).toEqual(ADMIN);
    await platformService.changePassword('old', 'new');
    await platformService.savePlan('STARTER', { includedSeats: 1, maxLocations: 1, maxActiveMembers: 1, features: [] });
    expect(mock.mock.calls.map(([, init]) => csrfOf(init))).toEqual([null, 'first', 'second']);
  });

  it('answers null when nobody is signed in, and passes on other failures', async () => {
    mockFetch({ 'GET /platform/auth/me': fail('Authentication required', 401) });
    expect(await platformService.getCurrentUser()).toBeNull();
    mockFetch({ 'GET /platform/auth/me': fail('Database down', 500) });
    await expect(platformService.getCurrentUser()).rejects.toThrow('Database down');
  });

  it('sends each request to its address', async () => {
    const mock = mockFetch({
      'GET /platform/tenants': ok([]), 'GET /platform/tenants/t1': ok({}), 'PUT /platform/tenants/t1/plan': ok({}), 'PUT /platform/tenants/t1/limits': ok({}),
      'GET /platform/users': ok([]), 'POST /platform/users': ok({}), 'POST /platform/users/u1/disable': ok({}),
      'PUT /platform/users/u1/role': ok({}), 'POST /platform/users/u1/reset-password': ok({}), 'GET /platform/audit': ok({}),
      'GET /platform/diagnostics': ok({}), 'GET /platform/tenants/t1/metrics': ok({})
    });
    await platformService.getTenants();
    await platformService.getTenant('t1');
    await platformService.changeTenantPlan('t1', 'GROWTH');
    await platformService.changeTenantLimits('t1', { maxSeats: 5, maxLocations: null, maxActiveMembers: null });
    await platformService.getUsers();
    await platformService.createUser('s@x.co', 'platform-sales');
    await platformService.disableUser('u1');
    await platformService.changeUserRole('u1', 'platform-admin');
    await platformService.resetUserPassword('u1');
    await platformService.getAuditLog({ tenantId: undefined, action: 'plan.updated', limit: 10, before: 'e1' });
    expect(requests(mock)).toHaveLength(10);
    expect(String(mock.mock.calls[9][0])).toMatch(/\/audit\?action=plan\.updated&limit=10&before=e1$/);
    expect(JSON.parse((mock.mock.calls[3][1] as RequestInit).body as string)).toEqual({ maxSeats: 5, maxLocations: null, maxActiveMembers: null });
    await platformService.getDiagnostics();
    await platformService.getTenantMetrics('t1');
    expect(requests(mock).slice(10)).toEqual(['GET /platform/diagnostics', 'GET /platform/tenants/t1/metrics']);
  });

  it('sends each demo request to its address', async () => {
    const mock = mockFetch({
      'GET /platform/demos/templates': ok([]), 'GET /platform/demos': ok([]), 'POST /platform/demos': ok({}),
      'POST /platform/demos/t1/extend': ok({}), 'POST /platform/demos/t1/reset': ok({}), 'POST /platform/demos/t1/credentials': ok({}),
      'DELETE /platform/demos/t1': ok(null)
    });
    await platformService.getDemoTemplates();
    await platformService.getDemos();
    await platformService.createDemo({ templateId: 'boutique-studio', prospect: 'Acme' });
    await platformService.extendDemo('t1');
    await platformService.resetDemo('t1');
    await platformService.regenerateDemoCredentials('t1');
    await platformService.deleteDemo('t1');
    expect(requests(mock)).toEqual([
      'GET /platform/demos/templates', 'GET /platform/demos', 'POST /platform/demos', 'POST /platform/demos/t1/extend',
      'POST /platform/demos/t1/reset', 'POST /platform/demos/t1/credentials', 'DELETE /platform/demos/t1'
    ]);
    expect(JSON.parse((mock.mock.calls[2][1] as RequestInit).body as string)).toEqual({ templateId: 'boutique-studio', prospect: 'Acme' });
  });

  it('reports an ended session once, but not a wrong password', async () => {
    const ended = vi.fn();
    platformService.onSessionEnd(ended);
    mockFetch({
      'POST /platform/auth/login': session('t'),
      'GET /platform/plans': fail('Session expired; sign in again', 401)
    });
    await platformService.signIn('a@b.co', 'pw');
    await expect(platformService.getPlans()).rejects.toThrow('Session expired; sign in again');
    await expect(platformService.getPlans()).rejects.toThrow('Session expired; sign in again');
    expect(ended).toHaveBeenCalledTimes(1);

    await platformService.signIn('a@b.co', 'pw');
    mockFetch({ 'POST /platform/auth/login': fail('Invalid email or password', 401) });
    await expect(platformService.signIn('a@b.co', 'no')).rejects.toThrow('Invalid email or password');

    // Nobody listens any more, such as after the console closed.
    platformService.onSessionEnd(null);
    mockFetch({ 'POST /platform/auth/login': session('t'), 'GET /platform/plans': fail('Session expired; sign in again', 401) });
    await platformService.signIn('a@b.co', 'pw');
    await expect(platformService.getPlans()).rejects.toThrow('Session expired; sign in again');
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('words network failures, slow answers, and answers that are not from the API', async () => {
    mockFetch({ 'GET /platform/plans': { networkError: true }, 'GET /platform/users': { status: 502 } });
    await expect(platformService.getPlans()).rejects.toThrow('The platform could not be reached.');
    await expect(platformService.getUsers()).rejects.toThrow('The request failed (502).');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('slow', 'TimeoutError')));
    await expect(platformService.getPlans()).rejects.toThrow('The platform did not answer in time.');
  });
});
