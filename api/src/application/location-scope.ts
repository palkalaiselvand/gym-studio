// Which of the tenant's locations a signed-in account works at (#76, Pillar 8 §9 decision 10).
//
// An admin works at every location, and so does a member: members are the tenant's, not a location's. A staff or
// franchise-owner account works at every location until an admin assigns it some. Records of other locations are
// left out of what a scoped account reads, and a change to one is answered as if the record did not exist, so the
// account learns nothing about the other locations.
import { HttpError } from '../http/errors.js';
import type { AuthenticatedUser } from '../types.js';
import type { Repositories, UserAccount } from './persistence.js';
import type { TenantContext } from './tenancy.js';

/** The location ids an account may see, or null for all of them. */
export type LocationScope = ReadonlySet<string> | null;

export function scopeOf(user: Pick<AuthenticatedUser, 'role' | 'locationIds'>): LocationScope {
  if (user.role === 'admin' || user.role === 'member' || user.locationIds === null) return null;
  return new Set(user.locationIds);
}

/** Whether a record of `locationId` is within the scope. A record that names no location is the main location's. */
export function inScope(scope: LocationScope, locationId: string | undefined, mainLocationId: string): boolean {
  return scope === null || scope.has(locationId ?? mainLocationId);
}

/** The records within the scope. */
export function withinScope<T extends { locationId?: string }>(scope: LocationScope, records: T[], mainLocationId: string): T[] {
  return scope === null ? records : records.filter((record) => inScope(scope, record.locationId, mainLocationId));
}

/** The account's assignment as the API shows it: null for all locations. */
export const assignedLocations = (user: Pick<UserAccount, 'locationIds'>): string[] | null => user.locationIds ?? null;

/**
 * Checks an assignment an admin sent: null for all locations, or one or more of the tenant's locations. Answers with
 * the ids in the tenant's order, each once, or null.
 */
export async function checkedAssignment(ctx: TenantContext, repos: Repositories, ids: string[] | null): Promise<string[] | null> {
  if (ids === null) return null;
  const locations = await repos.locations.list(ctx);
  const known = new Set(locations.map((location) => location.id));
  if (ids.length === 0 || ids.some((id) => !known.has(id))) {
    throw new HttpError(400, 'Choose one or more of the studio\'s locations, or all of them');
  }
  const chosen = new Set(ids);
  return locations.filter((location) => chosen.has(location.id)).map((location) => location.id);
}


/** What an account may see, with the tenant's main location to place records that name none. */
export interface LocationView {
  scope: LocationScope;
  allows(locationId: string | undefined): boolean;
  visible<T extends { locationId?: string }>(records: T[]): T[];
}

export async function locationView(
  ctx: TenantContext, repos: Pick<Repositories, 'locations'>, user: Pick<AuthenticatedUser, 'role' | 'locationIds'>
): Promise<LocationView> {
  const scope = scopeOf(user);
  // A tenant always has its main location.
  const mainId = scope === null ? '' : (await repos.locations.list(ctx))[0].id;
  return {
    scope,
    allows: (locationId) => inScope(scope, locationId, mainId),
    visible: (records) => withinScope(scope, records, mainId)
  };
}

/**
 * The account's location with this id, or, when none is named, the first of its locations: the main one for an
 * account that has all. Another location is refused as if it did not exist.
 */
export async function chosenLocation(
  ctx: TenantContext, repos: Pick<Repositories, 'locations'>, view: LocationView, id: string | undefined
): Promise<string> {
  const locations = (await repos.locations.list(ctx)).filter((candidate) => view.allows(candidate.id));
  const location = id === undefined ? locations[0] : locations.find((candidate) => candidate.id === id);
  if (!location) throw new HttpError(400, 'Choose one of the studio\'s locations');
  return location.id;
}
