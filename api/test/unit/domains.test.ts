// A studio's addresses (#78): the settings, the rules for a domain of the studio's own, adding and verifying one
// through its TXT record, the lookups the app and the proxy in front use, and links in emails.
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readDomains } from '../../src/config.js';
import { dnsRecords, domainProblem, MAX_STUDIO_DOMAINS, normalizeHost, verificationName } from '../../src/application/domains.js';
import { DuplicateKeyError, type Repositories, type TenantRecord } from '../../src/application/persistence.js';
import { transports } from '../../src/application/notifications/transports.js';
import type { StudioDomain } from '../../src/types.js';
import { ApiClient } from '../helpers/client.js';
import { createStaff, setPlan, signInAdmin } from '../helpers/fixtures.js';
import { failWhen, silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { tenantRecord } from '../helpers/tenants.js';

const ENV = ['PLATFORM_DOMAIN', 'CUSTOM_DOMAIN_TARGET', 'EMAIL_TRANSPORT', 'EMAIL_FROM'] as const;
const PLATFORM = 'gym.example.test';
const TARGET = 'studios.gym.example.test';
const OTHER_TENANT = '00000000-0000-4000-8000-0000000000d7';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let studio: TenantRecord;

/** A domain no other test uses. */
const fresh = () => `members-${randomBytes(4).toString('hex')}.lotus.example`;
const turnOn = () => Object.assign(process.env, { PLATFORM_DOMAIN: PLATFORM, CUSTOM_DOMAIN_TARGET: TARGET });
const own = async () => repos.domains.listForTenant(studio.id);

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  await setPlan(server, { maxSeats: 100 });
  studio = (await repos.tenants.findById(server.ctx.tenantId))!;
});

afterAll(async () => {
  await setPlan(server);
});

beforeEach(async () => {
  for (const name of ENV) delete process.env[name];
  for (const record of await own()) await repos.domains.delete(record.domain);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const name of ENV) delete process.env[name];
});

describe('the settings', () => {
  it('are off by default, and read the platform domain and the target in lower case', () => {
    expect(readDomains({})).toEqual({ platformDomain: null, customDomainTarget: null });
    expect(readDomains({ PLATFORM_DOMAIN: ' Gym.Example.Test ', CUSTOM_DOMAIN_TARGET: 'STUDIOS.gym.example.test' }))
      .toEqual({ platformDomain: PLATFORM, customDomainTarget: TARGET });
  });

  it('name each setting that is not a domain name', () => {
    expect(() => readDomains({ PLATFORM_DOMAIN: 'https://gym.example.test' })).toThrow('PLATFORM_DOMAIN must be a domain name');
    expect(() => readDomains({ CUSTOM_DOMAIN_TARGET: '10.0.0.1' })).toThrow('CUSTOM_DOMAIN_TARGET must be a host name');
  });
});

describe('a domain of the studio\'s own', () => {
  it('is written in lower case without a port or a final dot', () => {
    expect(normalizeHost(' Members.Lotus.Example.:8443 ')).toBe('members.lotus.example');
    expect(normalizeHost('members.lotus.example.')).toBe('members.lotus.example');
  });

  it('must be a domain name that is not the platform\'s', () => {
    const config = { platformDomain: PLATFORM, customDomainTarget: TARGET };
    const origins = process.env.UI_ORIGINS;
    try {
      process.env.UI_ORIGINS = 'https://app.example.test, not an address';
      vi.stubEnv('APP_URL', 'https://links.example.test');
      expect(domainProblem('members.lotus.example', config)).toBeNull();
      expect(domainProblem('xn--yoga-6qa.example', config)).toBeNull();
      expect(domainProblem('localhost', config)).toBe('Enter a domain name, such as members.yourstudio.in');
      expect(domainProblem('192.168.1.10', config)).toBe('Enter a domain name, such as members.yourstudio.in');
      expect(domainProblem('-bad.example', config)).toBe('Enter a domain name, such as members.yourstudio.in');
      expect(domainProblem('lotus.gym.example.test', config)).toBe(`Use a domain of your own: every studio already has an address under ${PLATFORM}`);
      expect(domainProblem(PLATFORM, config)).toMatch(/^Use a domain of your own/);
      expect(domainProblem(TARGET, { platformDomain: null, customDomainTarget: TARGET })).toBe('That is the address of Gym Studio itself, not a domain of your own');
      expect(domainProblem('app.example.test', config)).toMatch(/address of Gym Studio itself/);
      expect(domainProblem('links.example.test', config)).toMatch(/address of Gym Studio itself/);
      delete process.env.UI_ORIGINS;
      expect(domainProblem('app.example.test', { platformDomain: null, customDomainTarget: null })).toBeNull();
    } finally {
      if (origins === undefined) delete process.env.UI_ORIGINS;
      else process.env.UI_ORIGINS = origins;
    }
  });
});

describe('the studio\'s addresses (admins)', () => {
  it('show the path only while nothing else is set up, and refuse a domain then', async () => {
    const response = await admin.get('/api/studio/domains');
    expect(response.status, response.text).toBe(200);
    expect(response.body.data).toEqual({ path: `/t/${studio.slug}`, subdomain: null, customDomainTarget: null, domains: [] });
    const refused = await admin.post('/api/studio/domains', { domain: fresh() });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('Studio domains are not set up on this server yet. Ask the Gym Studio team.');
  });

  it('add a domain that waits for its TXT record, and refuse what cannot be added', async () => {
    turnOn();
    const domain = fresh();
    const added = await admin.post('/api/studio/domains', { domain: ` ${domain.toUpperCase()}. ` });
    expect(added.status, added.text).toBe(201);
    const shown: StudioDomain = added.body.data;
    expect(shown).toMatchObject({ domain, status: 'pending', verificationName: `_gym-studio.${domain}`, verifiedAt: null, lastCheckedAt: null, lastError: null });
    expect(shown.verificationValue).toMatch(/^gym-studio-verify=[A-Za-z0-9_-]{24}$/);
    expect((await admin.get('/api/studio/domains')).body.data).toEqual({
      path: `/t/${studio.slug}`, subdomain: `https://${studio.slug}.${PLATFORM}`, customDomainTarget: TARGET, domains: [shown]
    });

    const refusal = async (body: unknown, status: number, error: string) => {
      const response = await admin.post('/api/studio/domains', body);
      expect(response.status, response.text).toBe(status);
      expect(response.body.error).toBe(error);
    };
    await refusal({}, 400, 'Enter a domain name, such as members.yourstudio.in');
    await refusal({ domain: '  ' }, 400, 'Enter a domain name, such as members.yourstudio.in');
    await refusal({ domain: `${'a'.repeat(250)}.com` }, 400, 'A domain name has at most 253 characters');
    await refusal({ domain: 'not a domain' }, 400, 'Enter a domain name, such as members.yourstudio.in');
    await refusal({ domain: `lotus.${PLATFORM}` }, 400, `Use a domain of your own: every studio already has an address under ${PLATFORM}`);
    await refusal({ domain }, 409, 'This studio has already added that domain');

    const taken = fresh();
    await repos.tenants.insert(tenantRecord(OTHER_TENANT, 'domains-other'));
    try {
      await repos.domains.insert({ domain: taken, tenantId: OTHER_TENANT, token: 't', status: 'verified', createdAt: '2026-12-27T00:00:00.000Z', verifiedAt: null, lastCheckedAt: null, lastError: null });
      await refusal({ domain: taken }, 409, 'Another studio already uses that domain');
    } finally {
      await repos.tenants.delete(OTHER_TENANT);
    }
    expect(await repos.domains.findByDomain(taken)).toBeNull();

    for (let count = 1; count < MAX_STUDIO_DOMAINS; count += 1) expect((await admin.post('/api/studio/domains', { domain: fresh() })).status).toBe(201);
    await refusal({ domain: fresh() }, 409, `A studio can have up to ${MAX_STUDIO_DOMAINS} domains of its own. Remove one first.`);
  });

  it('refuse a domain for a demo studio, and say so when two requests add the same domain', async () => {
    turnOn();
    const asDemo = vi.spyOn(repos.tenants, 'findById').mockResolvedValue({ ...studio, demo: { templateId: 'boutique-studio', templateVersion: 1, prospect: 'P', createdBy: 'U', expiresAt: '2099-01-01T00:00:00.000Z' } } as TenantRecord);
    const demo = await admin.post('/api/studio/domains', { domain: fresh() });
    expect(demo.status, demo.text).toBe(409);
    expect(demo.body.error).toBe('A demo studio cannot use a domain of its own');
    asDemo.mockRestore();

    failWhen(repos.domains, 'insert', () => true, new DuplicateKeyError('domain taken'));
    const raced = await admin.post('/api/studio/domains', { domain: fresh() });
    expect(raced.status).toBe(409);
    expect(raced.body.error).toBe('Another studio already uses that domain');
    vi.restoreAllMocks();
    silenceConsole();
    failWhen(repos.domains, 'insert');
    expect((await admin.post('/api/studio/domains', { domain: fresh() })).status).toBe(500);
  });

  it('verify a domain once its TXT record matches, and say what is wrong until then', async () => {
    turnOn();
    const domain = fresh();
    const { verificationValue } = (await admin.post('/api/studio/domains', { domain })).body.data as StudioDomain;
    const check = async () => {
      const response = await admin.post(`/api/studio/domains/${domain}/verify`, {});
      expect(response.status, response.text).toBe(200);
      return response.body.data as StudioDomain;
    };
    const txt = vi.spyOn(dnsRecords, 'txt');
    const failing = (code?: string) => Object.assign(new Error('dns'), code ? { code } : {});

    txt.mockRejectedValueOnce(failing('ENOTFOUND'));
    expect(await check()).toMatchObject({ status: 'pending', lastError: `No TXT record was found at _gym-studio.${domain} yet`, lastCheckedAt: expect.any(String) });
    expect(txt).toHaveBeenCalledWith(verificationName(domain));
    txt.mockResolvedValueOnce([]);
    expect((await check()).lastError).toBe(`No TXT record was found at _gym-studio.${domain} yet`);
    txt.mockResolvedValueOnce([['google-site-verification=abc']]);
    expect((await check()).lastError).toBe(`The TXT record at _gym-studio.${domain} does not match. Set its value to ${verificationValue}`);
    txt.mockRejectedValueOnce(failing('ESERVFAIL'));
    expect((await check()).lastError).toBe('The domain\'s DNS could not be checked (ESERVFAIL). Try again in a few minutes.');
    txt.mockRejectedValueOnce(failing());
    expect((await check()).lastError).toBe('The domain\'s DNS could not be checked (no answer). Try again in a few minutes.');

    // Long TXT values arrive in parts.
    txt.mockResolvedValueOnce([['other'], [verificationValue.slice(0, 10), `${verificationValue.slice(10)} `]]);
    const verified = await check();
    expect(verified).toMatchObject({ status: 'verified', lastError: null, verifiedAt: expect.any(String) });
    txt.mockClear();
    expect(await check()).toEqual(verified);
    expect(txt).not.toHaveBeenCalled();
  });

  it('remove a domain, and answer 404 for a domain the studio does not have', async () => {
    turnOn();
    const domain = fresh();
    await admin.post('/api/studio/domains', { domain });
    expect((await admin.delete(`/api/studio/domains/${domain.toUpperCase()}`)).status).toBe(200);
    expect(await own()).toEqual([]);
    const missing = await admin.delete(`/api/studio/domains/${domain}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('This studio has no such domain');
    expect((await admin.post(`/api/studio/domains/${domain}/verify`, {})).status).toBe(404);
  });

  it('are for admins only, and report what fails', async () => {
    const staff = await createStaff(server, admin);
    expect((await staff.client.get('/api/studio/domains')).status).toBe(403);
    turnOn();
    const domain = fresh();
    await admin.post('/api/studio/domains', { domain });
    silenceConsole();
    failWhen(repos.domains, 'listForTenant');
    expect((await admin.get('/api/studio/domains')).status).toBe(500);
    vi.restoreAllMocks();
    silenceConsole();
    failWhen(repos.domains, 'save');
    vi.spyOn(dnsRecords, 'txt').mockResolvedValue([]);
    expect((await admin.post(`/api/studio/domains/${domain}/verify`, {})).status).toBe(500);
    failWhen(repos.domains, 'delete');
    expect((await admin.delete(`/api/studio/domains/${domain}`)).status).toBe(500);
  });
});

describe('the public lookups', () => {
  const visitor = () => new ApiClient(server.baseUrl);
  const hostStudio = async (host: string) => (await visitor().get(`/api/public/hosts/${encodeURIComponent(host)}`));
  const tls = async (query: string) => (await visitor().get(`/api/public/tls-check${query}`)).status;

  it('name the studio of a subdomain or a verified domain, and nothing for any other host', async () => {
    const pending = fresh();
    const verified = fresh();
    await repos.domains.insert({ domain: pending, tenantId: studio.id, token: 'a', status: 'pending', createdAt: '2026-12-27T00:00:00.000Z', verifiedAt: null, lastCheckedAt: null, lastError: null });
    await repos.domains.insert({ domain: verified, tenantId: studio.id, token: 'b', status: 'verified', createdAt: '2026-12-27T00:00:01.000Z', verifiedAt: '2026-12-27T00:00:02.000Z', lastCheckedAt: null, lastError: null });

    expect((await hostStudio(`${studio.slug}.${PLATFORM}`)).status).toBe(404);
    turnOn();
    const found = await hostStudio(`${studio.slug.toUpperCase()}.${PLATFORM}:443`);
    expect(found.status, found.text).toBe(200);
    expect(found.body.data).toEqual({ slug: studio.slug });
    expect((await hostStudio(verified)).body.data).toEqual({ slug: studio.slug });
    for (const host of [pending, `www.${PLATFORM}`, `a.${studio.slug}.${PLATFORM}`, `no-such-studio.${PLATFORM}`, 'bad_host', 'unknown.example']) {
      const response = await hostStudio(host);
      expect(response.status, host).toBe(404);
      expect(response.body.error).toBe('No studio uses this address');
    }
    vi.spyOn(repos.tenants, 'findById').mockResolvedValueOnce({ ...studio, status: 'deleted' });
    expect((await hostStudio(verified)).status).toBe(404);

    expect(await tls(`?domain=${verified}`)).toBe(200);
    expect(await tls(`?domain=${studio.slug}.${PLATFORM}`)).toBe(200);
    expect(await tls(`?domain=${pending}`)).toBe(404);
    expect(await tls('')).toBe(404);
    expect(await tls(`?domain=${verified}&domain=${verified}`)).toBe(404);
  });

  it('are limited like other public requests, and report what fails', async () => {
    turnOn();
    silenceConsole();
    failWhen(repos.tenants, 'findBySlug');
    expect((await hostStudio(`${studio.slug}.${PLATFORM}`)).status).toBe(500);
    expect(await tls(`?domain=${studio.slug}.${PLATFORM}`)).toBe(500);
    vi.restoreAllMocks();
    vi.stubEnv('PUBLIC_REQUESTS_PER_MINUTE', '1');
    const client = visitor();
    await client.get('/api/public/hosts/unknown.example');
    expect((await client.get('/api/public/hosts/unknown.example')).status).toBe(429);
  });
});

describe('links in emails', () => {
  it('use the studio\'s verified domain, else its subdomain', async () => {
    Object.assign(process.env, { EMAIL_TRANSPORT: 'log', EMAIL_FROM: 'Gym Studio <no-reply@example.test>', PLATFORM_DOMAIN: PLATFORM });
    const send = vi.spyOn(transports, 'send').mockResolvedValue();
    const invite = async () => {
      const email = `coach-${randomBytes(3).toString('hex')}@example.test`;
      expect((await admin.post('/api/auth/invites', { email, role: 'staff' })).status).toBe(201);
      return send.mock.calls.find(([message]) => message.to === email)![0].body;
    };
    expect(await invite()).toContain(`https://${studio.slug}.${PLATFORM}/t/${studio.slug}/invite/`);
    const domain = fresh();
    await repos.domains.insert({ domain, tenantId: studio.id, token: 'c', status: 'verified', createdAt: '2026-12-27T00:00:00.000Z', verifiedAt: '2026-12-27T00:00:00.000Z', lastCheckedAt: null, lastError: null });
    expect(await invite()).toContain(`https://${domain}/t/${studio.slug}/invite/`);
  });
});
