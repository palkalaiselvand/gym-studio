// Versioned demo templates (#29, #36): what a demo tenant is loaded with. A template is a manifest in
// database/seeds/templates/{id}.json naming the seed set its members and studio come from, and the locations to
// spread its classes, equipment, and tickets over. Every date in the seed set moves by the days between the
// template's anchor date and the day it is loaded, so a demo never looks stale.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BRANDING } from '../branding.js';
import type { DemoTemplateId, DemoTemplateSummary, FacilityAsset, MaintenanceTicket, Member } from '../types.js';
import { seededPerk, type StudioSeed } from './loyalty.js';
import type { LocationRecord, Repositories, StudioProfile } from './persistence.js';
import { rosterFromClasses } from './schedule.js';
import type { TenantContext } from './tenancy.js';

const SEEDS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../database/seeds');
const DAY_MS = 24 * 60 * 60 * 1000;

export const DEMO_TEMPLATE_IDS = ['boutique-studio', 'multi-location-chain'] as const satisfies readonly DemoTemplateId[];

interface TemplateManifest {
  id: DemoTemplateId;
  version: number;
  name: string;
  description: string;
  /** The seed set in database/seeds/{source}/ that holds members.json and studio.json. */
  source: string;
  /** The day the seed set's dates describe as today. */
  anchorDate: string;
  /** Replaces the seed studio's name. */
  studioName?: string;
  locations: Array<{ name: string; timezone: string; address?: string }>;
}

export interface DemoTemplate extends TemplateManifest {
  members: Member[];
  studio: StudioSeed;
}

const readJson = <T>(...parts: string[]): T => JSON.parse(fs.readFileSync(path.join(SEEDS_ROOT, ...parts), 'utf-8')) as T;

export function readTemplate(id: DemoTemplateId): DemoTemplate {
  const manifest = readJson<TemplateManifest>('templates', `${id}.json`);
  return { ...manifest, members: readJson(manifest.source, 'members.json'), studio: readJson(manifest.source, 'studio.json') };
}

export function templateSummaries(): DemoTemplateSummary[] {
  return DEMO_TEMPLATE_IDS.map((id) => {
    const { version, name, description, locations } = readTemplate(id);
    return { id, version, name, description, locations: locations.length };
  });
}

const DATE = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z)?$/;

/** A copy of `value` with every date and UTC timestamp moved by `days`. */
export function shiftDates<T>(value: T, days: number): T {
  if (typeof value === 'string') {
    const match = DATE.exec(value);
    if (!match) return value;
    const moved = new Date(Date.parse(match[2] ? value : `${value}T00:00:00.000Z`) + days * DAY_MS).toISOString();
    return (match[2] ? moved : moved.slice(0, 10)) as T;
  }
  if (Array.isArray(value)) return value.map((item) => shiftDates(item, days)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shiftDates(item, days)])) as T;
  }
  return value;
}

/** Whole days from the template's anchor date to `now`'s date (UTC). */
export function daysSinceAnchor(anchorDate: string, now: Date): number {
  return Math.round((Date.parse(now.toISOString().slice(0, 10)) - Date.parse(anchorDate)) / DAY_MS);
}

/**
 * Loads the template into the tenant, which must hold none of its records yet. Run it in a unit of work scoped to
 * the tenant, so a demo is loaded whole or not at all. Returns the ids of its members.
 */
export async function loadTemplate(ctx: TenantContext, repos: Repositories, template: DemoTemplate, now = new Date()): Promise<string[]> {
  const days = daysSinceAnchor(template.anchorDate, now);
  const members = shiftDates(template.members, days);
  const { classes, facilityAssets = [], maintenanceTickets = [], perks = [], ...seed } = shiftDates(template.studio, days);
  const studioName = template.studioName ?? seed.name;

  const { address, cityStateZip, phone, email, hours } = seed;
  const locations: LocationRecord[] = template.locations.map((location, index) => ({
    // One millisecond apart, so the locations list in the template's order, the first being the main one.
    id: `LOC-${randomUUID()}`, name: location.name, timezone: location.timezone, createdAt: new Date(now.getTime() + index).toISOString(),
    ...(index === 0
      ? { address, cityStateZip, phone, email, hours }
      : { address: location.address!, cityStateZip, phone, email, hours })
  }));
  for (const location of locations) await repos.locations.insert(ctx, location);
  const at = (index: number) => locations[index % locations.length].id;

  const profile: StudioProfile = { ...seed, name: studioName, classes: [] } as unknown as StudioProfile;
  await repos.settings.saveStudioProfile(ctx, profile);
  await repos.settings.saveBranding(ctx, { ...DEFAULT_BRANDING, name: studioName, tagline: seed.tagline });
  await repos.members.insertMany(ctx, members);

  // Classes, equipment, and tickets take turns across the locations; a ticket stays with its equipment.
  for (const [index, location] of locations.entries()) {
    const roster = rosterFromClasses(classes.filter((_, position) => position % locations.length === index), location.id);
    await repos.rooms.insertMany(ctx, roster.rooms);
    await repos.instructors.insertMany(ctx, roster.instructors);
    await repos.classes.insertMany(ctx, roster.classes);
  }
  const assets: FacilityAsset[] = facilityAssets.map((asset, index) => ({ ...asset, locationId: at(index) }));
  await repos.facilityAssets.insertMany(ctx, assets);
  const tickets: MaintenanceTicket[] = maintenanceTickets.map((ticket) => ({
    ...ticket, locationId: assets.find((asset) => asset.id === ticket.assetId)!.locationId
  }));
  await repos.maintenanceTickets.insertMany(ctx, tickets);
  for (const perk of perks) await repos.perks.insert(ctx, seededPerk(perk, now.toISOString()));
  return members.map((member) => member.id);
}
