// The studios' messages (#77): planning the reminders and first-month tips each member agreed to, and delivering the
// queue through the transports. Each message goes once: its dedupe key is unique. Nothing is queued for a channel
// this server has not set up, for a demo, or for a studio that is not active.
import { randomUUID } from 'node:crypto';
import { studioToday } from '../clock.js';
import { repositories, unitOfWork, type NotificationRecord, type Repositories, type TenantRecord } from '../persistence.js';
import { systemContext, type TenantContext } from '../tenancy.js';
import { addCalendarDays } from '../../membership.js';
import { log, withLogContext } from '../../logger.js';
import type { ContactPreferences, IssuedInvite, Member, NotificationTemplate } from '../../types.js';
import { messageText, type MessageFacts } from './templates.js';
import { studioOrigin } from '../domains.js';
import { messaging, transports } from './transports.js';

/** What a member who has never chosen hears: reminders about their own membership, nothing else. */
export const DEFAULT_PREFERENCES: Omit<ContactPreferences, 'updatedAt'> = { reminders: true, tips: false, sms: false };
/** A message that fails this many times is given up. */
export const MAX_ATTEMPTS = 5;
/** The wait before a failed message is tried again grows by this much each time. */
export const RETRY_MINUTES = 15;
/** A message whose day has passed by more than this is not sent late, such as when email is first set up. */
export const LATE_DAYS = 2;
/** How many messages the admin's list shows. */
export const LISTED = 100;

const WELCOME: readonly [NotificationTemplate, number][] = [['welcome-day-1', 0], ['welcome-day-7', 6], ['welcome-day-30', 29]];

/** A calendar date as people read it in India, such as "29 Dec 2026". */
export const writtenDate = (day: string): string =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00.000Z`));

const firstName = (member: Member): string => member.name.trim().split(/\s+/)[0];

export interface PlannedMessage {
  template: NotificationTemplate;
  /** The day the message is about, which also keeps it from going twice. */
  day: string;
  facts: Omit<MessageFacts, 'studio'>;
}

/** The messages that are due for the member today, by what they agreed to hear. */
export function dueMessages(member: Member, today: string): PlannedMessage[] {
  const choices = member.contactPreferences ?? DEFAULT_PREFERENCES;
  const { membership } = member;
  const name = firstName(member);
  const inWindow = (day: string) => today >= day && today <= addCalendarDays(day, LATE_DAYS);
  const due: PlannedMessage[] = [];
  if (choices.tips && membership.status !== 'cancelled' && membership.status !== 'pending') {
    for (const [template, offset] of WELCOME) {
      const day = addCalendarDays(member.joinDate, offset);
      if (inWindow(day)) due.push({ template, day, facts: { firstName: name, tier: membership.tier } });
    }
  }
  if (choices.reminders) {
    const freezeEnd = membership.freeze?.endDate;
    if (freezeEnd && today >= addCalendarDays(freezeEnd, -2) && today <= freezeEnd) {
      due.push({ template: 'freeze-ending', day: freezeEnd, facts: { firstName: name, date: writtenDate(freezeEnd) } });
    }
    const { endDate } = membership;
    if (membership.status === 'active' && !membership.autoRenew && membership.cancellation?.status !== 'requested' &&
      today >= addCalendarDays(endDate, -7) && today <= endDate) {
      due.push({ template: 'renewal-due', day: endDate, facts: { firstName: name, tier: membership.tier, date: writtenDate(endDate) } });
    }
  }
  return due;
}

/** Whether the tenant's members may get messages at all: a demo's are sample people, and a suspended studio is quiet. */
export const messagesTenant = (tenant: TenantRecord): boolean => tenant.status === 'active' && !tenant.isDemo;

/** Queues today's due messages for the tenant's members, on each channel this server has set up and the member agreed to. */
export async function planNotifications(ctx: TenantContext, repos: Repositories, tenant: TenantRecord, now: Date): Promise<number> {
  const open = transports.available();
  if (!open.email && !open.sms) return 0;
  const today = await studioToday(ctx, repos, now);
  const known = new Set((await repos.notifications.list(ctx)).map((message) => message.dedupeKey));
  let queued = 0;
  for (const member of await repos.members.list(ctx)) {
    const choices = member.contactPreferences ?? DEFAULT_PREFERENCES;
    for (const planned of dueMessages(member, today)) {
      const text = messageText(planned.template, { studio: tenant.name, ...planned.facts });
      const channels: ('email' | 'sms')[] = [
        ...(open.email && member.email ? ['email' as const] : []),
        ...(open.sms && choices.sms && member.phone ? ['sms' as const] : [])
      ];
      for (const channel of channels) {
        const dedupeKey = `${planned.template}:${member.id}:${planned.day}:${channel}`;
        if (known.has(dedupeKey)) continue;
        known.add(dedupeKey);
        await repos.notifications.insert(ctx, {
          id: `MSG-${randomUUID()}`, channel, to: channel === 'email' ? member.email : member.phone, template: planned.template,
          subject: channel === 'email' ? text.subject : null, body: channel === 'email' ? text.email : text.sms, status: 'queued',
          attempts: 0, memberId: member.id, createdAt: now.toISOString(), sendAfter: now.toISOString(), sentAt: null, error: null, dedupeKey
        });
        queued += 1;
      }
    }
  }
  return queued;
}

/** Sends the tenant's queued messages that are due, one at a time. A failure waits longer each time, then gives up. */
export async function deliverNotifications(ctx: TenantContext, now: Date): Promise<void> {
  const repos = repositories();
  const due = (await repos.notifications.list(ctx))
    .filter((message) => message.status === 'queued' && message.sendAfter <= now.toISOString())
    .sort((a, b) => a.sendAfter.localeCompare(b.sendAfter));
  const open = transports.available();
  for (const message of due) {
    if (!open[message.channel]) {
      await repos.notifications.save(ctx, { ...message, status: 'skipped', error: `${message.channel === 'email' ? 'Email' : 'Text messages'} turned off before it went` });
      continue;
    }
    try {
      await transports.send({ channel: message.channel, to: message.to, subject: message.subject, body: message.body, template: message.template });
      await repos.notifications.save(ctx, { ...message, status: 'sent', attempts: message.attempts + 1, sentAt: new Date().toISOString(), error: null });
    } catch (error) {
      const attempts = message.attempts + 1;
      const retryAt = new Date(now.getTime() + attempts * RETRY_MINUTES * 60_000).toISOString();
      await repos.notifications.save(ctx, {
        ...message, attempts, error: (error as Error).message.slice(0, 200),
        ...(attempts >= MAX_ATTEMPTS ? { status: 'failed' as const } : { sendAfter: retryAt })
      });
    }
  }
}

/** The scheduled job: for each active studio, queue what is due and send the queue. One studio's failure stops no other. */
export async function runNotifications(now = new Date()): Promise<void> {
  for (const tenant of await repositories().tenants.list()) {
    if (!messagesTenant(tenant)) continue;
    const ctx = systemContext('notifications', tenant.id);
    await withLogContext({ tenant_id: tenant.id }, async () => {
      try {
        await unitOfWork().run(ctx, (repos) => planNotifications(ctx, repos, tenant, now));
        await deliverNotifications(ctx, now);
      } catch (error) {
        log.error('Failed to send a studio\'s messages', error);
      }
    });
  }
}

/** The address of the app, for links in messages: APP_URL, or the first of UI_ORIGINS. */
export function appUrl(): string {
  return messaging().appUrl ?? new URL((process.env.UI_ORIGINS?.trim() || 'http://localhost:5173').split(',')[0].trim()).origin;
}

/**
 * Emails an invitation's link to the invited address, at once, and records that it went. The link is never stored
 * with the message, so the record says only that one was sent. Answers whether the email went; without email set up,
 * or when the mail server refuses it, the admin still has the link to pass on.
 */
export async function emailInvite(ctx: TenantContext, invite: IssuedInvite, studio: string): Promise<boolean> {
  if (!transports.available().email) return false;
  // The studio's own address when it has one (#78); the link's path works at any of the app's addresses.
  const slug = invite.url.split('/')[2];
  const origin = (await studioOrigin(ctx.tenantId, slug)) ?? appUrl();
  const text = messageText('staff-invite', { studio, role: invite.role, url: `${origin}${invite.url}`, date: writtenDate(invite.expiresAt.slice(0, 10)) });
  const at = new Date().toISOString();
  const record: NotificationRecord = {
    id: `MSG-${randomUUID()}`, channel: 'email', to: invite.email, template: 'staff-invite', subject: text.subject,
    body: '[The invitation link is not kept with the message]', status: 'sent', attempts: 1, memberId: null, createdAt: at,
    sendAfter: at, sentAt: at, error: null, dedupeKey: `staff-invite:${invite.id}`
  };
  let sent = true;
  try {
    await transports.send({ channel: 'email', to: invite.email, subject: text.subject, body: text.email, template: 'staff-invite' });
  } catch (error) {
    sent = false;
    log.warn('An invitation email was not sent', { reason: (error as Error).message });
    Object.assign(record, { status: 'failed', sentAt: null, error: (error as Error).message.slice(0, 200) });
  }
  await repositories().notifications.insert(ctx, record);
  return sent;
}
