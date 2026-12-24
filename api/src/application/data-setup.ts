// Data setup through the persistence ports: startup preparation, the first-admin bootstrap, seed data,
// and the demo reset. Seeds load through the repositories, so they work on any adapter.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../auth.js';
import { readBootstrapAdmin, readBootstrapPlatformAdmin, readSeedProfile, type SeedProfile } from '../config.js';
import type { Member, StudioDetails } from '../types.js';
import { NO_OVERRIDES } from './plans.js';
import { auditEvent } from './platform.js';
import { rosterFromClasses } from './schedule.js';
import { saveStudio } from './studio.js';
import { getPersistence, unitOfWork, type Repositories } from './persistence.js';
import { DEFAULT_TENANT_ID, DEFAULT_TENANT_NAME, DEFAULT_TENANT_SLUG, systemContext, type TenantContext } from './tenancy.js';

const SEEDS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/seeds');

// SEED_PROFILE picks the seed set in database/seeds/<profile>/; unset means demo. It is read on
// every call, so a reset always uses the profile the API runs with.
export function getSeedProfile(): SeedProfile {
  return readSeedProfile(process.env);
}

function seedPath(file: string): string {
  return path.join(SEEDS_ROOT, getSeedProfile(), file);
}

/**
 * Creates the default tenant, which holds the single studio's data, unless it exists. Another API process
 * starting at the same time may create it first; then its insert fails and the tenant is there.
 */
async function ensureDefaultTenant({ tenants }: Repositories): Promise<void> {
  if (await tenants.findById(DEFAULT_TENANT_ID)) return;
  try {
    await tenants.insert({
      id: DEFAULT_TENANT_ID,
      slug: DEFAULT_TENANT_SLUG,
      name: DEFAULT_TENANT_NAME,
      status: 'active',
      isDemo: false,
      // The features it had under the retired license, which was STARTER unless another one was installed.
      planCode: 'STARTER',
      overrides: NO_OVERRIDES,
      createdAt: new Date().toISOString()
    });
  } catch (error) {
    if (!await tenants.findById(DEFAULT_TENANT_ID)) throw error;
  }
}

/** Creates the configured platform administrator while there is no platform account at all. */
async function bootstrapPlatformAdmin(): Promise<void> {
  const configured = readBootstrapPlatformAdmin(process.env);
  if (!configured) return;
  const passwordHash = await hashPassword(configured.password);
  // In one unit of work: another API process may be starting at the same time.
  const created = await unitOfWork().runPlatform(async ({ platformUsers, platformAudit }) => {
    if ((await platformUsers.list()).length > 0) return false;
    const id = `PLU-${randomUUID()}`;
    await platformUsers.insert({
      id, email: configured.email, passwordHash, role: 'platform-admin', active: true, mustChangePassword: false,
      createdAt: new Date().toISOString()
    });
    await platformAudit.insert(auditEvent({
      action: 'platform-user.created', outcome: 'success', actorPlatformUserId: null, targetPlatformUserId: id, details: { role: 'platform-admin' }
    }));
    return true;
  });
  if (created) console.log(`🔐 Bootstrapped platform administrator ${configured.email}`);
}

/** Prepares the store, creates the default tenant, bootstraps the first admins, and seeds an empty database. Runs at startup. */
export async function initializeData(): Promise<void> {
  // Fail at startup, not at the first reset, when SEED_PROFILE is wrong.
  getSeedProfile();
  const persistence = getPersistence();
  await persistence.init();
  await bootstrapPlatformAdmin();
  await ensureDefaultTenant(persistence.repositories);
  const ctx = systemContext('startup');
  const { users, members } = persistence.repositories;

  const bootstrapAdmin = readBootstrapAdmin(process.env);
  if (bootstrapAdmin) {
    const admins = await users.listByRoles(ctx, ['admin']);
    if (!admins.some((admin) => admin.email === bootstrapAdmin.email)) {
      await users.insert(ctx, {
        id: `USR-${randomUUID()}`,
        email: bootstrapAdmin.email,
        passwordHash: await hashPassword(bootstrapAdmin.password),
        role: 'admin',
        memberId: null,
        studioId: process.env.STUDIO_ID || 'apex-main',
        createdAt: new Date().toISOString(),
        active: true
      });
      console.log(`🔐 Bootstrapped administrator ${bootstrapAdmin.email}`);
    }
  }

  const memberCount = await members.count(ctx);
  if (memberCount === 0) {
    console.log(`📦 Database is empty. Seeding it from database/seeds/${getSeedProfile()}/...`);
    await unitOfWork().run(ctx, (repos) => seedDefaultData(ctx, repos));
  } else {
    console.log(`✅ Loaded existing database: ${memberCount} members found in ${persistence.location}`);
  }
}

export async function seedDefaultData(ctx: TenantContext, repos: Repositories): Promise<void> {
  const membersSeedPath = seedPath('members.json');
  const studioSeedPath = seedPath('studio.json');

  if (fs.existsSync(membersSeedPath)) {
    const membersList: Member[] = JSON.parse(fs.readFileSync(membersSeedPath, 'utf-8'));
    await repos.members.deleteAll(ctx);
    await repos.members.insertMany(ctx, membersList);
    console.log(`🌱 Seeded ${membersList.length} members.`);
  }

  if (fs.existsSync(studioSeedPath)) {
    const { classes, ...studioData }: StudioDetails = JSON.parse(fs.readFileSync(studioSeedPath, 'utf-8'));

    // Records that name a location go before the locations, and come back after the main location.
    await repos.classSubstitutions.deleteAll(ctx);
    await repos.classes.deleteAll(ctx);
    await repos.rooms.deleteAll(ctx);
    await repos.instructors.deleteAll(ctx);
    await repos.maintenanceTickets.deleteAll(ctx);
    await repos.facilityAssets.deleteAll(ctx);
    await repos.locations.deleteAll(ctx);
    const locationId = await saveStudio(ctx, studioData, repos);
    const atMainLocation = <T extends object>(records: T[]): T[] => records.map((record) => ({ ...record, locationId }));

    if (studioData.facilityAssets && studioData.facilityAssets.length > 0) {
      await repos.facilityAssets.insertMany(ctx, atMainLocation(studioData.facilityAssets));
      console.log(`🌱 Seeded ${studioData.facilityAssets.length} facility assets.`);
    }

    if (studioData.maintenanceTickets && studioData.maintenanceTickets.length > 0) {
      await repos.maintenanceTickets.insertMany(ctx, atMainLocation(studioData.maintenanceTickets));
      console.log(`🌱 Seeded ${studioData.maintenanceTickets.length} maintenance tickets.`);
    }

    if (classes && classes.length > 0) {
      const roster = rosterFromClasses(classes, locationId);
      await repos.rooms.insertMany(ctx, roster.rooms);
      await repos.instructors.insertMany(ctx, roster.instructors);
      await repos.classes.insertMany(ctx, roster.classes);
      console.log(`🌱 Seeded ${classes.length} classes, with their rooms and instructors.`);
    }

    console.log(`🌱 Seeded studio details.`);
  }
}

/** How many members a reset would leave. */
export function getSeedMemberCount(): number {
  const membersSeedPath = seedPath('members.json');
  const members: unknown = fs.existsSync(membersSeedPath)
    ? JSON.parse(fs.readFileSync(membersSeedPath, 'utf-8'))
    : [];
  if (!Array.isArray(members)) {
    throw new Error('The default member seed must be a JSON array.');
  }
  return members.length;
}

/** Restores the seed data and removes member accounts and member activity, keeping staff and branding. */
export async function resetDemoData(ctx: TenantContext): Promise<void> {
  await unitOfWork().run(ctx, async (repos) => {
    await seedDefaultData(ctx, repos);
    await repos.enrollments.deleteAll(ctx);
    await repos.classBookings.deleteAll(ctx);
    await repos.classWaitlist.deleteAll(ctx);
    await repos.accessPasses.deleteAll(ctx);
    await repos.orientationRequests.deleteAll(ctx);
    await repos.settings.deleteAccessPassKey(ctx);
    const memberUsers = await repos.users.listByRoles(ctx, ['member']);
    for (const user of memberUsers) {
      await repos.sessions.deleteForUser(ctx, user.id);
      await repos.users.delete(ctx, user.id);
    }
  });
}
