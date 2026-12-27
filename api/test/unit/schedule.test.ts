// Class management states the API cannot create: classes stored before the roster and rooms existed, requests whose
// date has passed, a room another process took meanwhile, and a studio without a location.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RoomConflictError, type Repositories } from '../../src/application/persistence.js';
import { overlaps } from '../../src/application/schedule.js';
import type { StudioClass } from '../../src/types.js';
import type { ApiClient } from '../helpers/client.js';
import { addDays, signInAdmin, studioDate } from '../helpers/fixtures.js';
import { silenceConsole, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;
let locationId: string;

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  [{ id: locationId }] = await repos.locations.list(server.ctx);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const stored = (id: string, overrides: Partial<StudioClass> = {}): StudioClass => ({
  id, locationId, name: id, category: 'Yoga', trainer: 'Sam Okafor', time: 'Mornings', days: ['Mon'], duration: '50 mins', capacity: 10, spotsLeft: 4,
  room: 'Old Hall', intensity: 'Low', ...overrides
});
const details = (overrides: object = {}) => ({
  name: 'Edited', category: 'Yoga', intensity: 'Low', days: ['Mon'], startTime: '15:00', durationMinutes: 50, capacity: 12, ...overrides
});

describe('a class stored before the roster and the rooms', () => {
  it('keeps its instructor and room text, and its spots taken, when staff give it a time', async () => {
    await repos.classes.insertMany(server.ctx, [stored('CLS-OLD')]);
    const response = await admin.put('/api/schedule/classes/CLS-OLD', details());
    expect(response.status, response.text).toBe(200);
    expect(response.body.data).toMatchObject({ trainer: 'Sam Okafor', room: 'Old Hall', time: '03:00 PM - 03:50 PM', capacity: 12, spotsLeft: 6 });
  });

  it('can be edited while its instructor has two classes at once, as long as its time and instructor stay', async () => {
    const instructor = (await admin.post('/api/schedule/instructors', { name: 'Two Places', specialties: [] })).body.data;
    const at = { instructorId: instructor.id, startTime: '13:00', durationMinutes: 50 };
    await repos.classes.insertMany(server.ctx, [stored('CLS-TWO-A', at), stored('CLS-TWO-B', at)]);
    const same = { startTime: '13:00', instructorId: instructor.id };
    expect((await admin.put('/api/schedule/classes/CLS-TWO-A', details(same))).status).toBe(200);
    expect((await admin.put('/api/schedule/classes/CLS-TWO-A', details({ ...same, durationMinutes: 55 }))).status).toBe(409);
  });

  it('overlaps nothing while its time is unknown', () => {
    const timed = stored('CLS-X', { startTime: '07:00', durationMinutes: 50 });
    expect(overlaps(stored('CLS-Y'), timed)).toBe(false);
    expect(overlaps(timed, stored('CLS-Y'))).toBe(false);
    expect(overlaps(timed, { ...timed, id: 'CLS-Y' })).toBe(true);
  });
});

describe('a substitute request whose date has passed', () => {
  it('stays as it was', async () => {
    const [{ id: classId, instructorId }] = (await repos.classes.list(server.ctx)).filter((cls) => cls.id === 'CLS-1');
    const date = addDays(studioDate(), -1);
    await repos.classSubstitutions.insert(server.ctx, {
      id: 'SUB-PAST', classId, date, instructorId: instructorId!, substituteId: null, status: 'open', createdAt: `${date}T08:00:00.000Z`, history: []
    });
    const response = await admin.patch('/api/schedule/substitutions/SUB-PAST', { status: 'cancelled' });
    expect([response.status, response.body.error]).toEqual([409, 'The date of this request has passed']);
  });
});

describe('a room taken by another process after the check', () => {
  it('answers 409 when the database refuses the class', async () => {
    vi.spyOn(repos.classes, 'insertMany').mockRejectedValueOnce(new RoomConflictError('exclusion constraint'));
    const response = await admin.post('/api/schedule/classes', details({ days: ['Sun'] }));
    expect([response.status, response.body.error]).toEqual([409, 'Another class uses the room at that time']);
  });

  it('reports any other failure as the server\'s, naming what failed', async () => {
    silenceConsole();
    vi.spyOn(repos.classes, 'insertMany').mockRejectedValueOnce(new Error('connection lost'));
    const response = await admin.post('/api/schedule/classes', details({ days: ['Sun'] }));
    expect([response.status, response.body.error]).toEqual([500, 'The class could not be created']);
  });
});

describe('a studio without a location', () => {
  it('can add no class or room', async () => {
    vi.spyOn(repos.locations, 'list').mockResolvedValue([]);
    for (const [route, body] of [['/classes', details()], ['/rooms', { name: 'Room' }]] as const) {
      const response = await admin.post(`/api/schedule${route}`, body);
      expect([response.status, response.body.error]).toEqual([400, 'Choose one of the studio\'s locations']);
    }
  });
});
