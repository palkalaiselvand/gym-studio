import React, { useEffect, useState } from 'react';
import { apiService } from '../../services/apiService';
import type { NotificationTemplate, StudioMessages } from '../../types';
import { formatDateTime } from '../../utils/dates';

const TEMPLATES: Record<NotificationTemplate, string> = {
  'staff-invite': 'Staff invitation',
  'welcome-day-1': 'Welcome, day 1',
  'welcome-day-7': 'Welcome, day 7',
  'welcome-day-30': 'Welcome, day 30',
  'freeze-ending': 'Pause ending',
  'renewal-due': 'Membership ending'
};

const STATUS = { queued: 'Waiting to go', sent: 'Sent', failed: 'Failed', skipped: 'Not sent' } as const;

const message = (error: unknown): string => error instanceof Error ? error.message : 'Please try again.';

/**
 * The studio's messages (#77): whether email and text messages are set up on this server, and the latest messages
 * with their state. The text of each message is not shown.
 */
export const StudioMessagesPanel: React.FC = () => {
  const [data, setData] = useState<StudioMessages | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    apiService.getStudioMessages().then(
      (loaded) => { if (current) setData(loaded); },
      (failure: unknown) => { if (current) setError(message(failure)); }
    );
    return () => { current = false; };
  }, []);

  return (
    <section aria-labelledby="studio-messages-title" style={{ marginTop: '2rem' }}>
      <h3 id="studio-messages-title">Messages to members and staff</h3>
      {error ? <p role="alert">The messages could not be loaded. {error}</p>
        : !data ? <p className="enrollment-muted">Loading messages…</p>
          : (
            <>
              <p className="enrollment-muted">
                Email is {data.email ? 'on' : 'off'} and text messages are {data.sms ? 'on' : 'off'} on this server.
                {!data.email && !data.sms && ' Ask the Gym Studio team to set up an email or SMS provider to send reminders, first-month tips, and invitations.'}
                {' '}Members choose what they hear on their own page.
              </p>
              {data.messages.length === 0 ? <p className="enrollment-muted">No messages yet.</p> : (
                <table className="data-table">
                  <thead><tr><th>Message</th><th>To</th><th>State</th><th>When</th></tr></thead>
                  <tbody>
                    {data.messages.map((item) => (
                      <tr key={item.id}>
                        <td>{TEMPLATES[item.template]} ({item.channel === 'email' ? 'email' : 'text'})</td>
                        <td>{item.to}</td>
                        <td title={item.error ?? undefined}>{STATUS[item.status]}{item.error && item.status !== 'sent' ? `: ${item.error}` : ''}</td>
                        <td>{formatDateTime(item.sentAt ?? item.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
    </section>
  );
};
