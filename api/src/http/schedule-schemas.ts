// The shape of every class-schedule request (routes/schedule.ts). See schemas.ts for the rules schemas follow.
import { z } from 'zod';
import { MINUTES_PER_DAY, minutesOf, WEEKDAYS } from '../application/schedule.js';
import type { ClassCategory, ClassDetails, ClassIntensity } from '../types.js';
import { date, object, text } from './schemas.js';

const CATEGORIES = ['HIIT', 'Yoga', 'Spin', 'Strength', 'Pilates', 'Boxing'] as const satisfies readonly ClassCategory[];
const INTENSITIES = ['Low', 'Medium', 'High', 'Extreme'] as const satisfies readonly ClassIntensity[];

const whole = (min: number, max: number, message: string) => z.number(message).int(message).min(min, message).max(max, message);
const recordId = (message: string) => text(1, 100, message);
const DAYS_MESSAGE = 'Choose the weekdays the class meets';

export const classSchema = object({
  locationId: recordId('Choose one of the studio\'s locations').optional(),
  name: text(1, 100, 'Enter a class name of up to 100 characters'),
  category: z.enum(CATEGORIES, 'Choose a class category'),
  intensity: z.enum(INTENSITIES, 'Choose an intensity'),
  // Stored in week order, each day once, however they were sent.
  days: z.array(z.enum(WEEKDAYS, DAYS_MESSAGE), DAYS_MESSAGE).min(1, DAYS_MESSAGE)
    .transform((days) => WEEKDAYS.filter((day) => days.includes(day))),
  startTime: z.string('Enter a start time').regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a start time'),
  durationMinutes: whole(5, 480, 'Enter a duration between 5 and 480 minutes'),
  capacity: whole(1, 500, 'Enter a capacity between 1 and 500'),
  instructorId: recordId('Choose an instructor from the roster').nullable().default(null),
  roomId: recordId('Choose one of the location\'s rooms').nullable().default(null)
}).refine(
  ({ startTime, durationMinutes }) => minutesOf(startTime) + durationMinutes <= MINUTES_PER_DAY,
  'The class must end by midnight'
) satisfies z.ZodType<ClassDetails>;

export const classStatusSchema = object({
  status: z.enum(['active', 'cancelled'], 'Status must be active or cancelled')
});

const instructorFields = {
  name: text(2, 100, 'Enter the instructor\'s name'),
  specialties: z.array(z.enum(CATEGORIES, 'Choose specialties from the class categories'), 'Choose specialties from the class categories')
    .transform((specialties) => CATEGORIES.filter((category) => specialties.includes(category)))
};
const active = z.boolean('Say whether it is active');
export const newInstructorSchema = object(instructorFields);
export const instructorSchema = object({ ...instructorFields, active });

const roomName = text(1, 100, 'Enter a room name of up to 100 characters');
export const newRoomSchema = object({ name: roomName, locationId: recordId('Choose one of the studio\'s locations').optional() });
export const roomSchema = object({ name: roomName, active });

const substituteId = recordId('Choose an instructor from the roster').optional();
export const newSubstitutionSchema = object({
  classId: recordId('Choose a class'),
  date: date('Choose a date').refine((value) => value >= new Date().toISOString().slice(0, 10), 'Choose a date that has not passed'),
  substituteId
});
export const substitutionSchema = object({
  status: z.enum(['open', 'assigned', 'cancelled'], 'Status must be open, assigned or cancelled'),
  substituteId
});
