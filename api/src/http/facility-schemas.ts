// The shape of the facility requests added for #73 (routes/facility.ts). See schemas.ts for the rules schemas follow.
import { z } from 'zod';
import type { FacilityAssetCategory, FacilityAssetStatus } from '../types.js';
import { date, object, text } from './schemas.js';

const CATEGORIES = ['Cardio', 'Strength', 'Recovery', 'Infrastructure', 'Access Control'] as const satisfies readonly FacilityAssetCategory[];
const STATUSES = ['Operational', 'Degraded', 'Out of Service', 'Under Maintenance', 'Decommissioned'] as const satisfies readonly FacilityAssetStatus[];
const whole = (min: number, max: number, message: string) => z.number(message).int(message).min(min, message).max(max, message);
const recordId = (message: string) => text(1, 100, message);
const PHOTOS_MESSAGE = 'Photos must be a list of up to 10 web addresses';
const photoUrls = z.array(text(1, 2048, PHOTOS_MESSAGE).regex(/^https?:\/\//i, PHOTOS_MESSAGE), PHOTOS_MESSAGE).max(10, PHOTOS_MESSAGE);
const notes = text(0, 1000, 'Notes must be up to 1,000 characters');

export const assetSchema = object({
  locationId: recordId('Choose one of the studio\'s locations').optional(),
  tagCode: text(1, 40, 'Enter a tag of up to 40 characters'),
  category: z.enum(CATEGORIES, 'Choose an asset category'),
  make: text(1, 100, 'Enter the make'),
  model: text(1, 100, 'Enter the model'),
  serialNumber: text(0, 100, 'The serial number must be up to 100 characters'),
  commissionDate: date('Enter the date it went into service'),
  warrantyExpiration: date('Enter the date its warranty ends'),
  locationZone: text(1, 100, 'Enter the zone it stands in'),
  locationFloor: text(0, 40, 'The floor must be up to 40 characters'),
  hasIoT: z.boolean('Say whether it reports its own use').default(false),
  status: z.enum(STATUSES, 'Choose a status').optional()
});

const CHECKLIST_MESSAGE = 'Enter 1 to 30 checklist steps of up to 200 characters, each once';
const checklist = z.array(text(1, 200, CHECKLIST_MESSAGE), CHECKLIST_MESSAGE).min(1, CHECKLIST_MESSAGE).max(30, CHECKLIST_MESSAGE)
  .refine((steps) => new Set(steps).size === steps.length, CHECKLIST_MESSAGE);

export const scheduleSchema = object({
  assetId: recordId('Choose an asset'),
  title: text(1, 120, 'Enter a title of up to 120 characters'),
  intervalDays: whole(1, 730, 'Enter how often, from every day to every 730 days'),
  checklist,
  nextDueOn: date('Enter the date it is next due'),
  active: z.boolean('Active must be true or false').optional()
});

export const completionSchema = object({
  checkedItems: z.array(text(1, 200, 'Tick the checklist steps you did'), 'Tick the checklist steps you did').max(30, 'Tick the checklist steps you did'),
  notes: notes.default(''),
  photoUrls: photoUrls.default([])
});

export const hygieneAreaSchema = object({
  locationId: recordId('Choose one of the studio\'s locations').optional(),
  name: text(1, 100, 'Enter an area name of up to 100 characters'),
  intervalMinutes: whole(15, 1440, 'Enter how often, from every 15 minutes to once a day'),
  active: z.boolean('Active must be true or false').optional()
});

export const hygieneLogSchema = object({
  areaId: recordId('Choose an area'),
  notes: notes.default('')
});
