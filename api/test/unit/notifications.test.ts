// The studios' messages (#77): the messaging settings, the transports, the words of each message, what is due for a
// member, the scheduled job that queues and sends, invitation emails, the admin's list, and members' choices.
// Nothing leaves the test: email and SMS use the log transport, or their senders are replaced.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { readMessaging } from '../../src/config.js';
import type { NotificationRecord, Repositories } from '../../src/application/persistence.js';
import {
  appUrl, deliverNotifications, dueMessages, LATE_DAYS, MAX_ATTEMPTS, messagesTenant, runNotifications, writtenDate
} from '../../src/application/notifications/service.js';
import { messageText } from '../../src/application/notifications/templates.js';
import { masked, smtpServer, transports } from '../../src/application/notifications/transports.js';
import { log } from '../../src/logger.js';
import type { Member, NotificationTemplate } from '../../src/types.js';
import { ApiClient, signInPlatform } from '../helpers/client.js';
import { activeMember, addDays, enrollmentBody, setPlan, signInAdmin, studioDate, uniqueEmail, type EnrolledMember } from '../helpers/fixtures.js';
import { failWhen, startInProcessServer, type InProcessServer } from '../helpers/in-process.js';
import { PLATFORM_ADMIN } from '../helpers/server.js';

const MESSAGING_ENV = ['EMAIL_TRANSPORT', 'EMAIL_FROM', 'SMTP_URL', 'SMS_TRANSPORT', 'SMS_WEBHOOK_URL', 'SMS_WEBHOOK_TOKEN', 'APP_URL'] as const;

let server: InProcessServer;
let repos: Repositories;
let admin: ApiClient;

const stored = async (member: EnrolledMember): Promise<Member> => (await repos.members.findById(server.ctx, member.memberId))!;
const messages = async (): Promise<NotificationRecord[]> => repos.notifications.list(server.ctx);
const forMember = async (member: EnrolledMember) => (await messages()).filter((message) => message.memberId === member.memberId);

function turnOn(email: boolean, sms: boolean): void {
  if (email) Object.assign(process.env, { EMAIL_TRANSPORT: 'log', EMAIL_FROM: 'Gym Studio <no-reply@example.test>' });
  if (sms) process.env.SMS_TRANSPORT = 'log';
}

async function patchMember(member: EnrolledMember, change: (current: Member) => Member): Promise<void> {
  await repos.members.save(server.ctx, change(await stored(member)));
}

/** A member whose term ends `days` from today, with these choices. */
async function memberEnding(days: number, choices: Partial<Member['contactPreferences']> = {}): Promise<EnrolledMember> {
  const member = await activeMember(server, admin);
  await patchMember(member, (current) => ({
    ...current,
    membership: { ...current.membership, endDate: addDays(studioDate(), days) },
    contactPreferences: { reminders: true, tips: false, sms: false, updatedAt: '2026-12-01T00:00:00.000Z', ...choices }
  }));
  return member;
}

beforeAll(async () => {
  server = await startInProcessServer();
  repos = server.repos;
  admin = await signInAdmin(server);
  await setPlan(server, { maxSeats: 100, maxActiveMembers: 1000 });
});

afterAll(async () => {
  await setPlan(server);
});

beforeEach(() => {
  for (const name of MESSAGING_ENV) delete process.env[name];
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const name of MESSAGING_ENV) delete process.env[name];
});

describe('the messaging settings', () => {
  it('are off by default, and read each transport', () => {
    expect(readMessaging({})).toEqual({ email: null, sms: null, appUrl: null });
    expect(readMessaging({ EMAIL_TRANSPORT: 'log', EMAIL_FROM: 'no-reply@example.test', SMS_TRANSPORT: 'log', APP_URL: 'https://App.example.test/' })).toEqual({
      email: { transport: 'log', from: 'no-reply@example.test' }, sms: { transport: 'log' }, appUrl: 'https://app.example.test'
    });
    expect(readMessaging({
      EMAIL_TRANSPORT: 'smtp', EMAIL_FROM: 'Gym Studio <no-reply@example.test>', SMTP_URL: 'smtps://user:pass@smtp.example.test:465',
      SMS_TRANSPORT: 'webhook', SMS_WEBHOOK_URL: 'https://sms.example.test/send', SMS_WEBHOOK_TOKEN: ' secret '
    })).toEqual({
      email: { transport: 'smtp', url: 'smtps://user:pass@smtp.example.test:465', from: 'Gym Studio <no-reply@example.test>' },
      sms: { transport: 'webhook', url: 'https://sms.example.test/send', token: 'secret' }, appUrl: null
    });
    expect(readMessaging({ SMS_TRANSPORT: 'webhook', SMS_WEBHOOK_URL: 'https://sms.example.test/send' }).sms).toEqual({ transport: 'webhook', url: 'https://sms.example.test/send', token: null });
  });

  it('name each setting that is not valid', () => {
    const fails = (env: Record<string, string>, message: string) => expect(() => readMessaging(env)).toThrow(message);
    fails({ EMAIL_TRANSPORT: 'sendgrid' }, 'EMAIL_TRANSPORT must be smtp, log, or empty (email off)');
    fails({ SMS_TRANSPORT: 'twilio' }, 'SMS_TRANSPORT must be webhook, log, or empty (SMS off)');
    fails({ EMAIL_TRANSPORT: 'log', EMAIL_FROM: 'nobody' }, 'Set EMAIL_FROM to the sender');
    fails({ EMAIL_TRANSPORT: 'smtp', EMAIL_FROM: 'a@b.test', SMTP_URL: 'https://smtp.example.test' }, 'Set SMTP_URL to the mail server');
    fails({ SMS_TRANSPORT: 'webhook', SMS_WEBHOOK_URL: 'http://sms.example.test' }, 'Set SMS_WEBHOOK_URL to the https address of your SMS gateway');
    fails({ APP_URL: 'https://app.example.test/path' }, 'APP_URL must be the address of the app');
  });

  it('give links the app\'s address, or the first UI origin', () => {
    const origins = process.env.UI_ORIGINS;
    try {
      process.env.UI_ORIGINS = 'https://studio.example.test, http://localhost:5173';
      expect(appUrl()).toBe('https://studio.example.test');
      delete process.env.UI_ORIGINS;
      expect(appUrl()).toBe('http://localhost:5173');
      process.env.APP_URL = 'https://app.example.test';
      expect(appUrl()).toBe('https://app.example.test');
    } finally {
      if (origins === undefined) delete process.env.UI_ORIGINS;
      else process.env.UI_ORIGINS = origins;
    }
  });
});

describe('the transports', () => {
  it('write a log line with the address masked when set to log, and say when a channel is off', async () => {
    const info = vi.spyOn(log, 'info');
    const message = { to: 'priya@example.test', subject: 'Hi', body: 'Secret text', template: 'renewal-due' };
    await expect(transports.send({ channel: 'email', ...message })).rejects.toThrow('Email is not set up on this server');
    await expect(transports.send({ channel: 'sms', ...message, to: '+91 98765 43210' })).rejects.toThrow('Text messages are not set up on this server');
    turnOn(true, true);
    expect(transports.available()).toEqual({ email: true, sms: true });
    await transports.send({ channel: 'email', ...message });
    await transports.send({ channel: 'sms', ...message, to: '+91 98765 43210' });
    expect(info).toHaveBeenCalledWith('Email not sent (log transport)', { template: 'renewal-due', to: 'p…@example.test' });
    expect(info).toHaveBeenCalledWith('Text message not sent (log transport)', { template: 'renewal-due', to: '…3210' });
    expect(JSON.stringify(info.mock.calls)).not.toContain('Secret text');
    expect(masked('email', 'nodomain')).toBe('n…@');
  });

  it('post text messages to the SMS gateway, with its token when set, and report what went wrong', async () => {
    Object.assign(process.env, { SMS_TRANSPORT: 'webhook', SMS_WEBHOOK_URL: 'https://sms.example.test/send', SMS_WEBHOOK_TOKEN: 'gateway-token' });
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 500 }))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const text = { channel: 'sms' as const, to: '+919876543210', subject: null, body: 'Hello', template: 'renewal-due' };
    await transports.send(text);
    expect(fetchMock.mock.calls[0][0]).toBe('https://sms.example.test/send');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', body: JSON.stringify({ to: '+919876543210', text: 'Hello' }) });
    expect(fetchMock.mock.calls[0][1]!.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer gateway-token' });
    await expect(transports.send(text)).rejects.toThrow('The SMS gateway answered 500');
    await expect(transports.send(text)).rejects.toThrow('The SMS gateway could not be reached: TypeError');
    delete process.env.SMS_WEBHOOK_TOKEN;
    await transports.send(text);
    expect(fetchMock.mock.calls[3][1]!.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('send email through the SMTP server, reusing its connection until the address changes', async () => {
    Object.assign(process.env, { EMAIL_TRANSPORT: 'smtp', EMAIL_FROM: 'Gym Studio <no-reply@example.test>', SMTP_URL: 'smtp://127.0.0.1:9' });
    const sent = vi.fn().mockResolvedValue({});
    const connect = vi.spyOn(smtpServer, 'connect').mockReturnValue({ sendMail: sent } as never);
    const mail = { channel: 'email' as const, to: 'priya@example.test', subject: 'Hello', body: 'Body', template: 'renewal-due' };
    await transports.send(mail);
    await transports.send({ ...mail, subject: null });
    expect(sent).toHaveBeenNthCalledWith(1, { from: 'Gym Studio <no-reply@example.test>', to: 'priya@example.test', subject: 'Hello', text: 'Body' });
    expect(sent).toHaveBeenNthCalledWith(2, expect.objectContaining({ subject: '' }));
    process.env.SMTP_URL = 'smtp://127.0.0.1:10';
    await transports.send(mail);
    expect(connect.mock.calls).toEqual([['smtp://127.0.0.1:9'], ['smtp://127.0.0.1:10']]);
    connect.mockRestore();
    // Making the connection's sender opens no connection yet.
    expect(typeof smtpServer.connect('smtp://127.0.0.1:9').sendMail).toBe('function');
  });
});

describe('the words of each message', () => {
  it('name the studio, greet by first name when known, and keep text messages short', () => {
    const templates: NotificationTemplate[] = ['staff-invite', 'welcome-day-1', 'welcome-day-7', 'welcome-day-30', 'freeze-ending', 'renewal-due'];
    for (const template of templates) {
      const text = messageText(template, { studio: 'Iron Works', firstName: 'Priya', tier: 'Gold', date: '29 Dec 2026', role: 'staff', url: 'https://x.test/i' });
      expect(text.subject).toContain('Iron Works');
      expect(text.sms.length).toBeLessThanOrEqual(160);
      expect(`${text.email}${text.sms}`).toContain('Iron Works');
    }
    expect(messageText('welcome-day-1', { studio: 'Iron Works', firstName: 'Priya' }).email).toMatch(/^Hi Priya,/);
    expect(messageText('welcome-day-1', { studio: 'Iron Works' }).email).toMatch(/^Hi,/);
    expect(messageText('staff-invite', { studio: 'Iron Works', role: 'staff', url: 'https://x.test/i', date: '3 Jan 2027' }).email)
      .toContain('https://x.test/i\n\nThe link works until 3 Jan 2027.');
    expect(writtenDate('2026-12-29')).toBe('29 Dec 2026');
  });
});

describe('what is due for a member', () => {
  const base = (membership: Partial<Member['membership']> = {}, choices?: Member['contactPreferences'], joinDate = '2027-01-01'): Member => ({
    id: 'MEM-1', name: '  Priya   Sharma ', email: 'p@example.test', phone: '+91 98765 43210', avatar: '', joinDate, emergencyContact: { name: '', phone: '', relation: '' },
    attendanceStreak: 0, totalCheckIns: 0, recentVisits: [], ...(choices ? { contactPreferences: choices } : {}),
    membership: {
      id: 'MS-1', tier: 'Gold', status: 'active', startDate: joinDate, endDate: '2027-06-01', pricePerMonth: 1999, paymentStatus: 'paid',
      autoRenew: false, perks: [], ...membership
    }
  });
  const member = base;
  const tips = { reminders: true, tips: true, sms: false, updatedAt: 'x' };
  const templates = (due: ReturnType<typeof dueMessages>) => due.map(({ template, day }) => `${template}@${day}`);

  it('sends tips on days 1, 7 and 30 to a member who opted in, up to two days late, and never to one who did not', () => {
    expect(templates(dueMessages(member({}, tips), '2027-01-01'))).toEqual(['welcome-day-1@2027-01-01']);
    expect(templates(dueMessages(member({}, tips), addDays('2027-01-01', LATE_DAYS)))).toEqual(['welcome-day-1@2027-01-01']);
    expect(templates(dueMessages(member({}, tips), addDays('2027-01-01', LATE_DAYS + 1)))).toEqual([]);
    expect(templates(dueMessages(member({}, tips), '2027-01-07'))).toEqual(['welcome-day-7@2027-01-07']);
    expect(templates(dueMessages(member({}, tips), '2027-01-30'))).toEqual(['welcome-day-30@2027-01-30']);
    expect(dueMessages(member({}, tips), '2027-01-01')[0].facts).toEqual({ firstName: 'Priya', tier: 'Gold' });
    expect(dueMessages(member(), '2027-01-01')).toEqual([]);
    expect(dueMessages(member({ status: 'pending' }, tips), '2027-01-01')).toEqual([]);
    expect(dueMessages(member({ status: 'cancelled' }, tips), '2027-01-01')).toEqual([]);
  });

  it('reminds of a pause ending two days ahead, and of the term ending a week ahead, unless the member turned reminders off', () => {
    const member = (membership: Partial<Member['membership']> = {}, choices?: Member['contactPreferences']) => base({ endDate: '2027-02-01', ...membership }, choices);
    const freeze = { freeze: { startDate: '2027-01-10', endDate: '2027-01-20', reason: 'travel' } } as Partial<Member['membership']>;
    expect(templates(dueMessages(member(freeze), '2027-01-18'))).toEqual(['freeze-ending@2027-01-20']);
    expect(dueMessages(member(freeze), '2027-01-17')).toEqual([]);
    expect(dueMessages(member(freeze), '2027-01-21')).toEqual([]);
    expect(templates(dueMessages(member(), '2027-01-25'))).toEqual(['renewal-due@2027-02-01']);
    expect(dueMessages(member(), '2027-01-25')[0].facts).toEqual({ firstName: 'Priya', tier: 'Gold', date: '1 Feb 2027' });
    expect(templates(dueMessages(member(), '2027-02-01'))).toEqual(['renewal-due@2027-02-01']);
    expect(dueMessages(member(), '2027-01-24')).toEqual([]);
    expect(dueMessages(member(), '2027-02-02')).toEqual([]);
    expect(dueMessages(member({ autoRenew: true }), '2027-01-25')).toEqual([]);
    expect(dueMessages(member({ status: 'frozen' }), '2027-01-25')).toEqual([]);
    expect(dueMessages(member({ cancellation: { status: 'requested' } }), '2027-01-25')).toEqual([]);
    expect(dueMessages(member({}, { ...tips, reminders: false }), '2027-01-25')).toEqual([]);
    const nameless = { ...member(), name: '' };
    expect(dueMessages(nameless, '2027-01-25')[0].facts.firstName).toBe('');
  });
});

describe('the scheduled job', () => {
  it('queues nothing while neither channel is set up', async () => {
    const member = await memberEnding(3);
    await runNotifications();
    expect(await forMember(member)).toEqual([]);
  });

  it('queues each due message once per channel the member agreed to, and sends it', async () => {
    turnOn(true, true);
    const member = await memberEnding(3, { sms: true });
    const quiet = await memberEnding(3);
    const send = vi.spyOn(transports, 'send');
    await runNotifications();
    await runNotifications();
    const sent = await forMember(member);
    expect(sent.map(({ channel, template, status }) => `${channel}:${template}:${status}`).sort()).toEqual(['email:renewal-due:sent', 'sms:renewal-due:sent']);
    const email = sent.find(({ channel }) => channel === 'email')!;
    expect(email).toMatchObject({ to: (await stored(member)).email, subject: expect.stringContaining('ends on'), attempts: 1, sentAt: expect.any(String), error: null });
    expect(sent.find(({ channel }) => channel === 'sms')).toMatchObject({ to: (await stored(member)).phone, subject: null });
    expect((await forMember(quiet)).map(({ channel }) => channel)).toEqual(['email']);
    expect(send.mock.calls.filter(([message]) => message.to === email.to)).toHaveLength(1);
  });

  it('leaves out members without an address, demos, and studios that are not active', async () => {
    process.env.SMS_TRANSPORT = 'log';
    const noPhone = await memberEnding(3, { sms: true });
    await patchMember(noPhone, (current) => ({ ...current, phone: '' }));
    await runNotifications();
    expect(await forMember(noPhone)).toEqual([]);

    turnOn(true, false);
    const noEmail = await memberEnding(3);
    await patchMember(noEmail, (current) => ({ ...current, email: '' }));
    await runNotifications();
    expect(await forMember(noEmail)).toEqual([]);

    const member = await memberEnding(3);
    await repos.tenants.update(server.ctx.tenantId, { status: 'suspended' });
    try {
      await runNotifications();
    } finally {
      await repos.tenants.update(server.ctx.tenantId, { status: 'active' });
    }
    expect(await forMember(member)).toEqual([]);
    const tenant = (await repos.tenants.findById(server.ctx.tenantId))!;
    expect(messagesTenant(tenant)).toBe(true);
    expect(messagesTenant({ ...tenant, isDemo: true })).toBe(false);
  });

  it('tries a failed message again later, gives up after the last try, and skips one whose channel was turned off', async () => {
    turnOn(true, false);
    const member = await memberEnding(4);
    const send = vi.spyOn(transports, 'send').mockRejectedValue(new Error('Mail server said no'));
    const start = Date.now();
    await runNotifications(new Date(start));
    let [message] = await forMember(member);
    expect(message).toMatchObject({ status: 'queued', attempts: 1, error: 'Mail server said no' });
    expect(Date.parse(message.sendAfter)).toBe(start + 15 * 60_000);
    await deliverNotifications(server.ctx, new Date(start + 60_000));
    expect((await forMember(member))[0].attempts).toBe(1);
    for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt += 1) await deliverNotifications(server.ctx, new Date(start + attempt * 24 * 3_600_000));
    [message] = await forMember(member);
    expect(message).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
    expect(send.mock.calls.filter(([sent]) => sent.to === message.to)).toHaveLength(MAX_ATTEMPTS);

    const second = await memberEnding(5);
    send.mockRestore();
    await repos.notifications.insert(server.ctx, {
      id: 'MSG-SKIP', channel: 'sms', to: '+919876543210', template: 'renewal-due', subject: null, body: 'x', status: 'queued', attempts: 0,
      memberId: second.memberId, createdAt: new Date().toISOString(), sendAfter: new Date(0).toISOString(), sentAt: null, error: null, dedupeKey: 'skip:sms'
    });
    await repos.notifications.insert(server.ctx, {
      id: 'MSG-SKIP-EMAIL', channel: 'email', to: 'x@example.test', template: 'renewal-due', subject: 'x', body: 'x', status: 'queued', attempts: 0,
      memberId: second.memberId, createdAt: new Date().toISOString(), sendAfter: new Date(0).toISOString(), sentAt: null, error: null, dedupeKey: 'skip:email'
    });
    delete process.env.EMAIL_TRANSPORT;
    process.env.SMS_TRANSPORT = 'log';
    await deliverNotifications(server.ctx, new Date());
    delete process.env.SMS_TRANSPORT;
    turnOn(true, false);
    expect((await repos.notifications.findById(server.ctx, 'MSG-SKIP'))!.status).toBe('sent');
    expect(await repos.notifications.findById(server.ctx, 'MSG-SKIP-EMAIL')).toMatchObject({ status: 'skipped', error: 'Email turned off before it went' });
    await repos.notifications.save(server.ctx, { ...(await repos.notifications.findById(server.ctx, 'MSG-SKIP'))!, status: 'queued' });
    delete process.env.EMAIL_TRANSPORT;
    process.env.EMAIL_TRANSPORT = 'log';
    await deliverNotifications(server.ctx, new Date());
    expect(await repos.notifications.findById(server.ctx, 'MSG-SKIP')).toMatchObject({ status: 'skipped', error: 'Text messages turned off before it went' });
  });

  it('logs a studio whose messages fail, and goes on', async () => {
    turnOn(true, false);
    failWhen(repos.members, 'list');
    const error = vi.spyOn(log, 'error');
    await runNotifications();
    expect(error).toHaveBeenCalledWith('Failed to send a studio\'s messages', expect.any(Error));
  });
});

describe('invitation emails', () => {
  it('email the link to the invited address when email is set up, without keeping the link, and say when it did not go', async () => {
    const off = await admin.post('/api/auth/invites', { email: uniqueEmail('staff'), role: 'staff' });
    expect(off.status, off.text).toBe(201);
    expect(off.body.data.emailed).toBe(false);

    turnOn(true, false);
    process.env.APP_URL = 'https://app.example.test';
    const send = vi.spyOn(transports, 'send');
    const email = uniqueEmail('staff');
    const on = await admin.post('/api/auth/invites', { email, role: 'staff' });
    expect(on.body.data.emailed).toBe(true);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'email', to: email, template: 'staff-invite', body: expect.stringContaining(`https://app.example.test${on.body.data.url}`)
    }));
    const record = (await messages()).find((message) => message.to === email)!;
    expect(record).toMatchObject({ template: 'staff-invite', status: 'sent', memberId: null });
    expect(record.body).not.toContain(on.body.data.url);

    send.mockRejectedValueOnce(new Error('Mailbox full'));
    const warn = vi.spyOn(log, 'warn');
    const refusedEmail = uniqueEmail('staff');
    const refused = await admin.post('/api/auth/invites', { email: refusedEmail, role: 'staff' });
    expect(refused.body.data.emailed).toBe(false);
    expect(warn).toHaveBeenCalledWith('An invitation email was not sent', { reason: 'Mailbox full' });
    expect((await messages()).find((message) => message.to === refusedEmail)).toMatchObject({ status: 'failed', error: 'Mailbox full', sentAt: null });
  });

  it('email a new studio\'s owner their invitation', async () => {
    turnOn(true, false);
    const platform = await signInPlatform(server.baseUrl, PLATFORM_ADMIN);
    const errors = vi.spyOn(log, 'error');
    const response = await platform.post('/api/platform/tenants', {
      name: 'Messages Studio', slug: `messages-${Date.now()}`, planCode: 'GROWTH', ownerEmail: uniqueEmail('owner'),
      location: { name: 'Main', address: '1 Road', timezone: 'Asia/Kolkata', countryCode: 'IN' }
    });
    expect(response.status, `${response.text} ${errors.mock.calls.map((call) => String(call[1])).join('; ')}`).toBe(201);
    expect(response.body.data.invite.emailed).toBe(true);
  });
});

describe('the admin\'s list of messages', () => {
  it('shows what is set up and the latest messages, newest first, without their text', async () => {
    turnOn(true, false);
    const member = await memberEnding(2);
    await runNotifications();
    const list = await admin.get('/api/notifications');
    expect(list.status).toBe(200);
    expect(list.body.data).toMatchObject({ email: true, sms: false });
    const newest = list.body.data.messages.find((message: { memberId: string }) => message.memberId === member.memberId);
    expect(newest).toMatchObject({ template: 'renewal-due' });
    const times = list.body.data.messages.map(({ createdAt }: { createdAt: string }) => createdAt);
    expect(times).toEqual([...times].sort().reverse());
    expect(newest).not.toHaveProperty('body');
    expect(newest).not.toHaveProperty('dedupeKey');
    expect(list.body.data.messages.length).toBeLessThanOrEqual(100);
    expect((await member.client.get('/api/notifications')).status).toBe(403);
    failWhen(repos.notifications, 'list');
    expect((await admin.get('/api/notifications')).status).toBe(500);
  });
});

describe('a member\'s choices', () => {
  it('start from what they chose when joining, and only the member changes them', async () => {
    const client = new ApiClient(server.baseUrl);
    const joined = await client.post('/api/public/t/studio/enrollments', enrollmentBody({ contactPreferences: { tips: true, sms: true } }));
    expect(joined.status, joined.text).toBe(201);
    const memberId = joined.body.data.memberId;
    expect((await repos.members.findById(server.ctx, memberId))!.contactPreferences).toMatchObject({ reminders: true, tips: true, sms: true });

    const plain = await activeMember(server, admin);
    expect((await stored(plain)).contactPreferences).toMatchObject({ reminders: true, tips: false, sms: false });
    const saved = await plain.client.put(`/api/members/${plain.memberId}`, { contactPreferences: { reminders: false, tips: true, sms: false } });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.data.contactPreferences).toEqual({ reminders: false, tips: true, sms: false, updatedAt: expect.any(String) });
    expect((await plain.client.put(`/api/members/${plain.memberId}`, { contactPreferences: { reminders: 'yes', tips: true, sms: false } })).body.error).toBe('Reminders must be true or false');
    expect((await plain.client.put(`/api/members/${plain.memberId}`, { phone: '+91 98765 11111' })).body.data.contactPreferences.reminders).toBe(false);
    await admin.put(`/api/members/${plain.memberId}`, { contactPreferences: { reminders: true, tips: true, sms: true } });
    expect((await stored(plain)).contactPreferences!.reminders).toBe(false);
    expect((await new ApiClient(server.baseUrl).post('/api/public/t/studio/enrollments', enrollmentBody({ contactPreferences: { tips: 'yes', sms: false } }))).body.error).toBe('Tips must be true or false');
  });
});
