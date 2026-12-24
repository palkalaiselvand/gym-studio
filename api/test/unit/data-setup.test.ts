import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as setup from '../../src/application/data-setup.js';
import { setPersistence, type Persistence, type Repositories } from '../../src/application/persistence.js';
import { DEFAULT_TENANT_ID, systemContext } from '../../src/application/tenancy.js';
import { createMemoryPersistence } from '../../src/infrastructure/persistence/memory/index.js';
import { getStudio } from '../../src/application/studio.js';
import { silenceConsole } from '../helpers/in-process.js';

// Data setup runs through the persistence ports, so this file wires it to the in-memory adapter (the
// application-level tests' adapter, docs/solution-architecture.md §16); the startup path on PostgreSQL is
// covered by every server the other tests start.
let shared: Persistence;
let repos: Repositories;
const ctx = systemContext('test');
const realReadFileSync = fs.readFileSync;

beforeAll(async () => {
  silenceConsole();
  for (const key of ['ADMIN_EMAIL', 'ADMIN_PASSWORD', 'PLATFORM_ADMIN_EMAIL', 'PLATFORM_ADMIN_PASSWORD', 'STUDIO_ID']) delete process.env[key];
  shared = createMemoryPersistence();
  setPersistence(shared);
  repos = shared.repositories;
});

afterEach(() => {
  vi.mocked(fs.existsSync).mockRestore?.();
  vi.mocked(fs.readFileSync).mockRestore?.();
  for (const key of ['ADMIN_EMAIL', 'ADMIN_PASSWORD', 'PLATFORM_ADMIN_EMAIL', 'PLATFORM_ADMIN_PASSWORD', 'STUDIO_ID']) delete process.env[key];
});

function withSeedFiles(files: Record<string, unknown>): void {
  vi.spyOn(fs, 'existsSync').mockImplementation((file) => {
    const name = path.basename(String(file));
    return name in files ? files[name] !== undefined : true;
  });
  vi.spyOn(fs, 'readFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, options?: unknown) => {
    const name = path.basename(String(file));
    if (name in files) return JSON.stringify(files[name]);
    return (realReadFileSync as any)(file, options);
  }) as typeof fs.readFileSync);
}

describe('initializeData', () => {
  it('creates the default tenant, seeds an empty database, and skips the admin bootstrap when no admin is configured', async () => {
    await setup.initializeData();
    expect(await repos.tenants.list()).toEqual([
      {
        id: DEFAULT_TENANT_ID, slug: 'studio', name: 'Default studio', status: 'active', isDemo: false, planCode: 'STARTER',
        overrides: { maxSeats: null, maxLocations: null, maxActiveMembers: null }, createdAt: expect.any(String)
      }
    ]);
    expect(await repos.members.count(ctx)).toBe(7);
    expect(await repos.classes.count(ctx)).toBe(5);
    expect(await repos.users.count(ctx)).toBe(0);
    expect(await repos.platformUsers.list()).toEqual([]);
  });

  it.each([
    ['only ADMIN_EMAIL is set', { ADMIN_EMAIL: 'admin@suite.test' }, 'Set both ADMIN_EMAIL and ADMIN_PASSWORD'],
    ['only ADMIN_PASSWORD is set', { ADMIN_PASSWORD: 'suite-admin-password-1' }, 'Set both ADMIN_EMAIL and ADMIN_PASSWORD'],
    ['ADMIN_PASSWORD is too short', { ADMIN_EMAIL: 'admin@suite.test', ADMIN_PASSWORD: 'short' }, 'ADMIN_PASSWORD must contain at least 12 characters'],
    ['only PLATFORM_ADMIN_EMAIL is set', { PLATFORM_ADMIN_EMAIL: 'owner@vendor.test' }, 'Set both PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD']
  ])('refuses to start when %s', async (_label, env, error) => {
    Object.assign(process.env, env);
    await expect(setup.initializeData()).rejects.toThrow(error);
  });

  it('bootstraps the admin once, with STUDIO_ID, and keeps existing data on restart', async () => {
    Object.assign(process.env, { ADMIN_EMAIL: ' Admin@Suite.Test ', ADMIN_PASSWORD: 'suite-admin-password-1', STUDIO_ID: 'suite-studio' });
    await setup.initializeData();
    const admins = await repos.users.listByRoles(ctx, ['admin']);
    expect(admins).toHaveLength(1);
    expect(admins[0]).toMatchObject({ email: 'admin@suite.test', studioId: 'suite-studio', active: true });

    await repos.members.delete(ctx, 'MEM-1001');
    Object.assign(process.env, { ADMIN_EMAIL: 'admin@suite.test', ADMIN_PASSWORD: 'suite-admin-password-1' });
    await setup.initializeData();
    expect(await repos.users.listByRoles(ctx, ['admin'])).toHaveLength(1);
    expect(await repos.members.count(ctx)).toBe(6);
  });

  it('bootstraps the platform admin only while there is no platform account, and records it', async () => {
    Object.assign(process.env, { PLATFORM_ADMIN_EMAIL: ' Owner@Vendor.Test ', PLATFORM_ADMIN_PASSWORD: 'suite-platform-password-1' });
    await setup.initializeData();
    const [first, ...others] = await repos.platformUsers.list();
    expect(others).toEqual([]);
    expect(first).toMatchObject({ email: 'owner@vendor.test', role: 'platform-admin', active: true, mustChangePassword: false });
    expect(await repos.platformAudit.list({ limit: 10 })).toEqual([expect.objectContaining({
      action: 'platform-user.created', outcome: 'success', actorPlatformUserId: null, targetPlatformUserId: first.id
    })]);

    process.env.PLATFORM_ADMIN_EMAIL = 'second@vendor.test';
    await setup.initializeData();
    expect(await repos.platformUsers.list()).toEqual([first]);
  });

  it('refuses to bootstrap the admin over an existing non-admin account with that email', async () => {
    await repos.users.insert(ctx, {
      id: 'U-TAKEN', email: 'taken@suite.test', passwordHash: 'x', role: 'staff',
      memberId: null, studioId: 'apex-main', createdAt: new Date().toISOString(), active: true
    });
    Object.assign(process.env, { ADMIN_EMAIL: 'taken@suite.test', ADMIN_PASSWORD: 'suite-admin-password-1' });
    await expect(setup.initializeData()).rejects.toThrow(/unique constraint/);
    await repos.users.delete(ctx, 'U-TAKEN');
  });
});

describe('the default tenant on a new store', () => {
  async function withNewStore(test: (store: Repositories) => Promise<void>): Promise<void> {
    const persistence = createMemoryPersistence();
    setPersistence(persistence);
    try {
      await test(persistence.repositories);
    } finally {
      setPersistence(shared);
    }
  }

  it('is accepted when another API process created it first', () => withNewStore(async (store) => {
    const insert = store.tenants.insert.bind(store.tenants);
    vi.spyOn(store.tenants, 'insert').mockImplementationOnce(async (tenant) => {
      await insert(tenant);
      throw new Error('duplicate key value violates unique constraint');
    });
    await setup.initializeData();
    expect(await store.tenants.list()).toHaveLength(1);
    expect(await store.members.count(ctx)).toBe(7);
  }));

  it('stops startup when it cannot be created', () => withNewStore(async (store) => {
    vi.spyOn(store.tenants, 'insert').mockRejectedValueOnce(new Error('database unavailable'));
    await expect(setup.initializeData()).rejects.toThrow('database unavailable');
    expect(await store.tenants.list()).toEqual([]);
  }));
});

describe('seedDefaultData', () => {
  it('does nothing for seed files that are missing', async () => {
    const before = await repos.members.count(ctx);
    withSeedFiles({ 'members.json': undefined, 'studio.json': undefined });
    await setup.seedDefaultData(ctx, repos);
    expect(await repos.members.count(ctx)).toBe(before);
  });

  it('seeds a studio without assets, tickets, or classes', async () => {
    withSeedFiles({ 'studio.json': { name: 'Bare Studio' } });
    await setup.seedDefaultData(ctx, repos);
    expect(await getStudio(ctx, repos)).toMatchObject({ name: 'Bare Studio' });
    expect(await repos.facilityAssets.count(ctx)).toBe(0);
    expect(await repos.maintenanceTickets.count(ctx)).toBe(0);
    expect(await repos.classes.count(ctx)).toBe(0);
  });

  it('puts the seeded studio\'s address and hours on a main location, which the seeded records name', async () => {
    await setup.seedDefaultData(ctx, repos);
    const locations = await repos.locations.list(ctx);
    expect(locations).toEqual([expect.objectContaining({ id: expect.stringMatching(/^LOC-/), name: 'Main location', hours: expect.any(Object) })]);
    const [main] = locations;
    const studio = await getStudio(ctx, repos);
    expect(studio).toMatchObject({ address: main.address, phone: main.phone, hours: main.hours });
    expect(await repos.settings.getStudioProfile(ctx)).not.toHaveProperty('hours');
    for (const records of [await repos.classes.list(ctx), await repos.facilityAssets.list(ctx), await repos.maintenanceTickets.list(ctx)]) {
      expect(records.length).toBeGreaterThan(0);
      expect(new Set(records.map((record) => record.locationId))).toEqual(new Set([main.id]));
    }
    // A reseed replaces the main location.
    await setup.seedDefaultData(ctx, repos);
    expect((await repos.locations.list(ctx)).map((location) => location.id)).not.toContain(main.id);
  });

  it('reads a studio profile that has no main location', async () => {
    await repos.classes.deleteAll(ctx);
    await repos.rooms.deleteAll(ctx);
    await repos.maintenanceTickets.deleteAll(ctx);
    await repos.facilityAssets.deleteAll(ctx);
    await repos.locations.deleteAll(ctx);
    await repos.settings.saveStudioProfile(ctx, { name: 'Profile only' } as never);
    expect(await getStudio(ctx, repos)).toEqual({ name: 'Profile only' });
  });

  it('seeds a studio whose asset, ticket, and class lists are empty', async () => {
    withSeedFiles({ 'studio.json': { name: 'Empty Studio', facilityAssets: [], maintenanceTickets: [], classes: [] } });
    await setup.seedDefaultData(ctx, repos);
    expect(await getStudio(ctx, repos)).toMatchObject({ name: 'Empty Studio' });
    expect(await repos.classes.count(ctx)).toBe(0);
  });
});

describe('getSeedMemberCount', () => {
  it('counts the seed members', () => {
    expect(setup.getSeedMemberCount()).toBe(7);
  });

  it('counts zero when the seed file is missing', () => {
    withSeedFiles({ 'members.json': undefined });
    expect(setup.getSeedMemberCount()).toBe(0);
  });

  it('rejects a member seed that is not an array', () => {
    withSeedFiles({ 'members.json': { not: 'an array' } });
    expect(() => setup.getSeedMemberCount()).toThrow('The default member seed must be a JSON array.');
  });
});

describe('resetDemoData', () => {
  it('restores seed data and removes member accounts and member activity, keeping staff and branding', async () => {
    const now = new Date().toISOString();
    const account = { passwordHash: 'x', studioId: 'apex-main', createdAt: now, active: true };
    // The records below name member M1 and the seeded classes CLS-1 and CLS-2.
    await setup.seedDefaultData(ctx, repos);
    await repos.members.insert(ctx, { id: 'M1' } as never);
    await repos.enrollments.insert(ctx, { id: 'E1', memberId: 'M1', studioId: 'apex-main', channel: 'WEB', planId: 'Gold', status: 'PENDING_PAYMENT', identityReview: {}, payment: {}, createdAt: now });
    await repos.classBookings.insert(ctx, { id: 'B1', bookingKey: 'M1:CLS-1', classId: 'CLS-1', memberId: 'M1', cancellationStarted: false, createdAt: now });
    await repos.classWaitlist.insert(ctx, { id: 'W1', waitlistKey: 'M1:CLS-2', classId: 'CLS-2', memberId: 'M1', status: 'waiting', position: 1, createdAt: now });
    await repos.accessPasses.issue(ctx, { memberId: 'M1', tokenHash: 'h', expiresAt: now });
    await repos.orientationRequests.insert(ctx, { id: 'O1', memberId: 'M1' } as never);
    await repos.settings.insertAccessPassKey(ctx, 'ab');
    await repos.settings.saveBranding(ctx, { name: 'Kept' } as never);
    await repos.users.insert(ctx, { ...account, id: 'U-MEMBER', email: 'm1@suite.test', role: 'member', memberId: 'M1' });
    await repos.users.insert(ctx, { ...account, id: 'U-STAFF', email: 's1@suite.test', role: 'staff', memberId: null });
    await repos.sessions.insert(ctx, { tokenHash: 'h1', csrfToken: 'c', userId: 'U-MEMBER', expiresAt: now });

    await setup.resetDemoData(ctx);

    expect(await repos.members.count(ctx)).toBe(7);
    expect(await repos.classes.count(ctx)).toBe(5);
    for (const repo of [repos.enrollments, repos.classBookings, repos.classWaitlist, repos.accessPasses]) {
      expect(await repo.count(ctx)).toBe(0);
    }
    expect(await repos.orientationRequests.list(ctx)).toEqual([]);
    expect(await repos.settings.getAccessPassKey(ctx)).toBeNull();
    expect(await repos.settings.getBranding(ctx)).toEqual({ name: 'Kept' });
    expect(await repos.users.findById(ctx, 'U-MEMBER')).toBeNull();
    expect(await repos.users.findById(ctx, 'U-STAFF')).not.toBeNull();
    expect(await repos.sessions.findByTokenHash(ctx, 'h1')).toBeNull();
  });

  it('restores the seeded facility assets and tickets, and removes the ones added since', async () => {
    const [ticket] = await repos.maintenanceTickets.list(ctx);
    await repos.maintenanceTickets.insert(ctx, { ...ticket, id: 'TKT-ADDED' });
    await setup.resetDemoData(ctx);
    expect(await repos.maintenanceTickets.findById(ctx, 'TKT-ADDED')).toBeNull();
    expect(await repos.facilityAssets.count(ctx)).toBe(3);
    expect(await repos.maintenanceTickets.count(ctx)).toBe(2);
  });
});

describe('seed profiles', () => {
  afterEach(() => {
    delete process.env.SEED_PROFILE;
  });

  it('uses the demo profile when SEED_PROFILE is unset or blank', () => {
    expect(setup.getSeedProfile()).toBe('demo');
    process.env.SEED_PROFILE = '  ';
    expect(setup.getSeedProfile()).toBe('demo');
  });

  it('accepts dev and demo, ignoring surrounding spaces', () => {
    process.env.SEED_PROFILE = ' dev ';
    expect(setup.getSeedProfile()).toBe('dev');
    process.env.SEED_PROFILE = 'demo';
    expect(setup.getSeedProfile()).toBe('demo');
  });

  it.each(['prod', '../demo', 'DEV'])('rejects SEED_PROFILE=%s', (profile) => {
    process.env.SEED_PROFILE = profile;
    expect(() => setup.getSeedProfile()).toThrow('SEED_PROFILE must be one of: dev, demo');
  });

  it('refuses to start with an unknown SEED_PROFILE', async () => {
    process.env.SEED_PROFILE = 'prod';
    await expect(setup.initializeData()).rejects.toThrow('SEED_PROFILE must be one of: dev, demo');
  });

  it('seeds and counts from database/seeds/dev/ with the dev profile', async () => {
    process.env.SEED_PROFILE = 'dev';
    expect(setup.getSeedMemberCount()).toBe(7);
    await setup.seedDefaultData(ctx, repos);
    expect(await getStudio(ctx, repos)).toMatchObject({ name: 'DEV LOCAL STUDIO' });
    expect(await repos.members.findById(ctx, 'MEM-2001')).toMatchObject({ email: 'alex@dev.test' });
    expect(await repos.classes.count(ctx)).toBe(3);

    // A reset reseeds from the profile the API runs with.
    await repos.members.deleteAll(ctx);
    await setup.resetDemoData(ctx);
    expect(await repos.members.count(ctx)).toBe(7);
    expect(await repos.members.findById(ctx, 'MEM-1001')).toBeNull();
  });
});
