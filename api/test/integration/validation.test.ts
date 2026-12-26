// What the API refuses at the route edge: unreadable requests, ids, queries, and bodies of the wrong shape.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '../helpers/client.js';
import { activeMember, addDays, createStaff, enrollmentBody, signInAdmin, studioDate, todayUtc, type EnrolledMember } from '../helpers/fixtures.js';
import { startServer, type TestServer } from '../helpers/server.js';

let server: TestServer;
let admin: ApiClient;
let staff: ApiClient;
let member: EnrolledMember;
let memberPath: string;

beforeAll(async () => {
  server = await startServer();
  admin = await signInAdmin(server);
  staff = (await createStaff(server, admin)).client;
  member = await activeMember(server, admin);
  memberPath = `/api/members/${member.memberId}`;
});

afterAll(async () => {
  await server?.stop();
});

const refused = (error: string) => ({ success: false, error });

describe('unreadable requests', () => {
  const send = async (body: BodyInit, headers: Record<string, string> = {}) => {
    const response = await fetch(`${server.baseUrl}/api/public/t/studio/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body
    });
    return { status: response.status, body: await response.json() };
  };
  const UNREADABLE = refused('The request could not be read. Send valid JSON text');

  it('answers malformed JSON, and text that cannot be stored, with 400 in the envelope', async () => {
    expect(await send('{"email": ')).toEqual({ status: 400, body: UNREADABLE });
    expect(await send('{"email": "a\\u0000@suite.test"}')).toEqual({ status: 400, body: UNREADABLE });
    expect(await send('{"a\\u0000": 1}')).toEqual({ status: 400, body: UNREADABLE });
    expect(await send('{"email": "\\ud800"}')).toEqual({ status: 400, body: UNREADABLE });
    // A whole surrogate pair (an emoji) is ordinary text.
    expect((await send('{"email": "\\ud83d\\ude00", "password": "x"}')).status).toBe(401);
  });

  it('answers a body that is too large, or in an unknown encoding, with the envelope', async () => {
    expect(await send(JSON.stringify({ email: 'x'.repeat(300_000) }))).toEqual({ status: 413, body: refused('The request is too large') });
    expect(await send('{}', { 'Content-Encoding': 'made-up' })).toEqual({ status: 415, body: refused('The request uses an unsupported encoding') });
  });

  it('answers a body that is a list with 400', async () => {
    expect(await send('[]')).toEqual({ status: 400, body: refused('Send the request as a JSON object') });
  });

  it('answers an address that cannot be decoded with 400, and one no studio can have with 404', async () => {
    const anonymous = new ApiClient(server.baseUrl);
    expect((await anonymous.get('/api/public/t/%ZZ/branding')).body).toEqual(UNREADABLE);
    const unknown = await anonymous.get('/api/public/t/a%00b/branding');
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual(refused('Studio not found'));
  });

  it('gives every response its own request id, ignoring one the visitor sends', async () => {
    const ask = async () => (await fetch(`${server.baseUrl}/api/health`, { headers: { 'X-Request-Id': 'mine' } })).headers.get('x-request-id');
    const [first, second] = [await ask(), await ask()];
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
  });
});

describe('ids and queries', () => {
  it('answers an id no record can have with 400', async () => {
    for (const id of ['a%00b', 'a%20b', 'x'.repeat(101)]) {
      const response = await admin.get(`/api/members/${id}`);
      expect(response.status, id).toBe(400);
      expect(response.body).toEqual(refused('The id in the address is not valid'));
    }
  });

  it.each([
    ['/api/members?tier=Bronze', 'Filter by a membership tier, or ALL'],
    ['/api/members?status=lost', 'Filter by a membership status, or ALL'],
    ['/api/members?payment=free', 'Filter by a payment status, or ALL'],
    ['/api/members?tier=Gold&tier=VIP', 'Filter by a membership tier, or ALL'],
    [`/api/members?search=${'x'.repeat(201)}`, 'Search with up to 200 characters'],
    ['/api/public/t/studio/classes?category=HIIT&category=Yoga', 'Filter by one class category']
  ])('answers %s with 400', async (path, message) => {
    const response = await admin.get(path);
    expect(response.status).toBe(400);
    expect(response.body).toEqual(refused(message));
  });

  it('filters classes by category, refusing a category the database cannot look up', async () => {
    expect((await admin.get('/api/public/t/studio/classes?category=Boxing')).status).toBe(200);
    expect((await admin.get('/api/public/t/studio/classes?category=a%00b')).status).toBe(400);
  });
});

describe('staff edits of a member', () => {
  it('change only the fields of the member editor', async () => {
    const before = (await admin.get(memberPath)).body.data;
    const response = await staff.put(memberPath, {
      id: 'MEM-OTHER', name: ' Edited Name ', phone: ' 555-777-8888 ', avatar: 'https://evil.example/x.png', joinDate: '2001-01-01',
      attendanceStreak: 999, totalCheckIns: 999, recentVisits: [{ id: 'v' }], duplicateReview: { status: 'reviewed' },
      healthScreening: { flagged: false, physicianClearanceRequired: false }, isAdmin: true,
      emergencyContact: { name: 'Pat', admin: true },
      membership: {
        id: 'MS-OTHER', notes: 'Edited', perks: ['Sauna'], startDate: before.membership.startDate, autoRenew: true,
        cancellation: { status: 'requested' }, freeze: { startDate: studioDate() }, lastOfflinePaymentConfirmation: { confirmedBy: 'me' }, extra: 1
      }
    });
    expect(response.status, response.text).toBe(200);
    expect(response.body.data).toEqual({
      ...before,
      name: 'Edited Name',
      phone: '555-777-8888',
      emergencyContact: { ...before.emergencyContact, name: 'Pat' },
      membership: { ...before.membership, notes: 'Edited', perks: ['Sauna'] }
    });
  });

  it('accept the payload the member editor sends', async () => {
    const { id, name, email, phone, emergencyContact, membership } = (await admin.get(memberPath)).body.data;
    const response = await staff.put(memberPath, { id, name, email, phone, emergencyContact, membership });
    expect(response.status, response.text).toBe(200);
  });

  it.each([
    [[], 'Send the request as a JSON object'],
    [{ name: 42 }, 'Enter a name between 2 and 100 characters'],
    [{ name: ' x ' }, 'Enter a name between 2 and 100 characters'],
    [{ email: 42 }, 'Enter a valid email address'],
    [{ phone: '123' }, 'Enter a valid phone number'],
    [{ emergencyContact: 'Pat' }, 'Enter the emergency contact as a name, phone, and relation'],
    [{ emergencyContact: { phone: 5551234 } }, 'The emergency contact phone must be up to 30 characters'],
    [{ membership: 'Gold' }, 'Send the membership as an object'],
    [{ membership: { tier: 'Bronze' } }, 'Choose a valid membership tier'],
    [{ membership: { status: 'lost' } }, 'Choose a valid membership status'],
    [{ membership: { startDate: '2026-02-30' } }, 'The membership start date must be a valid calendar date'],
    [{ membership: { endDate: 'tomorrow' } }, 'The membership end date must be a valid calendar date'],
    [{ membership: { startDate: '2999-01-01' } }, 'The membership must start on or before its end date'],
    [{ membership: { pricePerMonth: -1 } }, 'The monthly price must be a number, 0 or more'],
    [{ membership: { pricePerMonth: '89' } }, 'The monthly price must be a number, 0 or more'],
    [{ membership: { paymentStatus: 'free' } }, 'Choose a valid payment status'],
    [{ membership: { perks: [42] } }, 'Each perk must be 1 to 200 characters'],
    [{ membership: { notes: 'x'.repeat(2001) } }, 'Notes must be 2000 characters or fewer'],
    [{ membership: { freezeHistory: [{ startDate: '2026-01-01', reason: 'medical' }] } }, 'Each past pause needs a start date, an end date, and a reason']
  ])('refuse %j', async (body, message) => {
    const response = await staff.put(memberPath, body);
    expect(response.status).toBe(400);
    expect(response.body).toEqual(refused(message));
  });
});

describe('member edits of their own record', () => {
  it('are checked too, and still name the fields a member may change first', async () => {
    const phone = await member.client.put(memberPath, { phone: '1' });
    expect(phone.status).toBe(400);
    expect(phone.body).toEqual(refused('Enter a valid phone number'));
    const contact = await member.client.put(memberPath, { emergencyContact: { name: 'x'.repeat(101) } });
    expect(contact.status).toBe(400);
    expect((await member.client.put(memberPath, { phone: '1', name: 'Self Rename' })).status).toBe(403);
  });
});

describe('other bodies', () => {
  const report = { issueType: 'Cable', description: 'Frayed' };

  it.each([
    ['/api/facility/tickets', { ...report, assetId: { $ne: '' } }, 'assetId, issueType, and description are required'],
    ['/api/facility/tickets', { ...report, assetId: 'AST-1001', description: 'x'.repeat(2001) }, 'The description must be up to 2000 characters'],
    ['/api/facility/tickets', { ...report, assetId: 'AST-1001', photoUrls: ['javascript:alert(1)'] }, 'Photos must be a list of up to 10 web addresses'],
    ['/api/facility/tickets', { ...report, assetId: 'AST-1001', eta: 5 }, 'The expected time must be up to 100 characters'],
    ['/api/facility/assets/AST-1001/report', { ...report, reporterName: {} }, 'The reporter name must be up to 100 characters'],
    ['/api/facility/assets/AST-1001/report', { issueType: 'Cable' }, 'issueType and description are required']
  ])('refuses a report sent to %s with %j', async (path, body, message) => {
    const response = await staff.post(path, body);
    expect(response.status).toBe(400);
    expect(response.body).toEqual(refused(message));
  });

  it('refuses a check-in activity that is not text', async () => {
    const response = await staff.post(`${memberPath}/check-in`, { activity: { name: 'Pool' } });
    expect(response.status).toBe(400);
    expect(response.body).toEqual(refused('The activity must be up to 100 characters'));
  });

  it('refuses a freeze that ends before it starts', async () => {
    const response = await member.client.post(`${memberPath}/freeze`, { startDate: addDays(studioDate(), 30), endDate: addDays(studioDate(), 10), reason: 'travel' });
    expect(response.status).toBe(400);
    expect(response.body).toEqual(refused('Enter valid freeze start and resume dates'));
  });

  it('refuses a freeze that names an end that is not text', async () => {
    const response = await member.client.post(`${memberPath}/freeze`, { endDate: 20270101, reason: 'travel' });
    expect(response.status).toBe(400);
    expect(response.body).toEqual(refused('Freeze dates must be valid calendar dates'));
  });

  it('refuses an orientation today at a time that has passed', async () => {
    // Orientation times are checked against the server's clock (UTC in tests), not the studio's date.
    const past = await member.client.post('/api/orientations', { preferredDate: addDays(todayUtc(), -1), preferredTime: '23:59' });
    expect(past.status).toBe(400);
    expect(past.body).toEqual(refused('Choose a future preferred date and time'));
  });

  it('refuses a guardian name that is not text', async () => {
    const response = await new ApiClient(server.baseUrl).post('/api/public/t/studio/enrollments', enrollmentBody({ guardianName: 42 }));
    expect(response.status).toBe(400);
    expect(response.body).toEqual(refused('A parent or guardian must provide their name and typed co-signature'));
  });
});

describe('studio edits', () => {
  it('keep only studio fields, and name the field that is wrong', async () => {
    const saved = await admin.put('/api/studio', { tagline: 'Checked', injected: true, facilityAssets: [] });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.data.tagline).toBe('Checked');
    expect(saved.body.data).not.toHaveProperty('injected');

    for (const [body, field] of [
      [{ hours: { weekdays: '6-22', saturday: '8-20', sunday: 7 } }, /^hours\.sunday: /],
      [{ website: 'javascript:alert(1)' }, /^website: must be a web address/],
      [{ rules: 'none' }, /^rules: /],
      [[], /^Send the request as a JSON object$/]
    ] as const) {
      const response = await admin.put('/api/studio', body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body).toEqual({ success: false, error: expect.stringMatching(field) });
    }
  });

  it('accept the whole record as it was read', async () => {
    const current = (await admin.get('/api/public/t/studio/studio')).body.data;
    const saved = await admin.put('/api/studio', current);
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.data).toEqual(current);
  });
});
