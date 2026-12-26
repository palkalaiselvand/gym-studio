// The studio record (GET/PUT /api/studio, the admin export) is stored in two parts since milestone 6.3: the
// tenant-level profile (tenant settings) and the tenant's main location, which holds the address, contact
// details, and hours (LOCATION_FIELDS). Callers keep reading and writing StudioDetails as one record.
import { randomUUID } from 'node:crypto';
import type { StudioDetails } from '../types.js';
import { LOCATION_FIELDS, type LocationField, type LocationRecord, type Repositories, type StudioProfile } from './persistence.js';
import { isActive } from './schedule.js';
import type { TenantContext } from './tenancy.js';

/** The name the main location gets when this module creates it. Admins can rename it (routes/locations.ts). */
export const MAIN_LOCATION_NAME = 'Main location';
/** What a location gets unless its creator names another zone. */
export const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

const isLocationField = (key: string): boolean => (LOCATION_FIELDS as readonly string[]).includes(key);

/** The location fields `source` has. */
function locationFields(source: object): Partial<Pick<StudioDetails, LocationField>> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => isLocationField(key)));
}

/**
 * The fields that belong in the profile. The seed file also carries the maintenance tickets, which name who reported
 * them; the studio record is public, so they are left out here, both when saving and when reading older profiles.
 */
function profileOf(studio: Partial<StudioDetails>): StudioProfile {
  return Object.fromEntries(
    Object.entries(studio).filter(([key]) => !isLocationField(key) && key !== 'maintenanceTickets')
  ) as StudioProfile;
}

/** The tenant's studio record, or null when it has no profile. */
export async function getStudio(ctx: TenantContext, repos: Repositories): Promise<StudioDetails | null> {
  const profile = await repos.settings.getStudioProfile(ctx);
  if (!profile) return null;
  const [main] = await repos.locations.list(ctx);
  return { ...profileOf(profile), ...locationFields(main ?? {}) } as StudioDetails;
}

/**
 * The studio record as the API answers with it: its classes are the active ones of the class list. A profile saved
 * by an earlier version can hold a copy of the classes, which this replaces.
 */
export async function getStudioWithClasses(ctx: TenantContext, repos: Repositories): Promise<StudioDetails | null> {
  const [studio, classes] = await Promise.all([getStudio(ctx, repos), repos.classes.list(ctx)]);
  return studio && { ...studio, classes: classes.filter(isActive) };
}

/**
 * Stores `studio` as the tenant's studio record, replacing the profile and setting the main location's fields
 * (the main location is created when the tenant has none). Returns the main location's id. Run it in a unit of
 * work, so the two parts change together.
 */
export async function saveStudio(ctx: TenantContext, studio: Partial<StudioDetails>, repos: Repositories): Promise<string> {
  const [main] = await repos.locations.list(ctx);
  let mainId: string;
  if (main) {
    mainId = main.id;
    await repos.locations.save(ctx, { ...main, ...locationFields(studio) });
  } else {
    mainId = `LOC-${randomUUID()}`;
    const location = {
      id: mainId, name: MAIN_LOCATION_NAME, timezone: DEFAULT_TIME_ZONE, createdAt: new Date().toISOString(), ...locationFields(studio)
    };
    await repos.locations.insert(ctx, location as LocationRecord);
  }
  await repos.settings.saveStudioProfile(ctx, profileOf(studio));
  return mainId;
}
