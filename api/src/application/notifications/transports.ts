// Where the studios' messages go out (#77): email by SMTP, text messages by the SMS gateway's webhook, or a log line
// each when trying it out. Each channel is off until the deployment sets it up (EMAIL_TRANSPORT, SMS_TRANSPORT).
// Only this module sends; tests replace `transports.send` with vi.spyOn.
import { createTransport, type Transporter } from 'nodemailer';
import { readMessaging, type MessagingConfig } from '../../config.js';
import { log } from '../../logger.js';

export interface OutgoingMessage {
  channel: 'email' | 'sms';
  to: string;
  subject: string | null;
  body: string;
  /** Names the kind of message in log lines, which never hold the text or the whole address. */
  template: string;
}

const TIMEOUT_MS = 10_000;

/** Shows enough of an address to recognise it in a log: the first letter and the domain, or the last four digits. */
export const masked = (channel: 'email' | 'sms', to: string): string =>
  channel === 'email' ? `${to.slice(0, 1)}…@${to.split('@')[1] ?? ''}` : `…${to.replace(/\D/g, '').slice(-4)}`;

/** Makes the SMTP connection; tests replace `connect` with vi.spyOn. */
export const smtpServer = {
  connect: (url: string): Pick<Transporter, 'sendMail'> =>
    createTransport({ url, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS })
};

let mailer: { url: string; transporter: Pick<Transporter, 'sendMail'> } | null = null;

function smtp(url: string): Pick<Transporter, 'sendMail'> {
  if (mailer?.url !== url) mailer = { url, transporter: smtpServer.connect(url) };
  return mailer.transporter;
}

/** The settings, read each time so that a change takes effect without a restart in tests; loadConfig checked them. */
export const messaging = (): MessagingConfig => readMessaging(process.env);

export const transports = {
  /** Whether each channel is set up. */
  available(): { email: boolean; sms: boolean } {
    const config = messaging();
    return { email: config.email !== null, sms: config.sms !== null };
  },

  /** Sends the message. Throws, with a reason fit to store, when the channel is off or the server refuses it. */
  async send(message: OutgoingMessage): Promise<void> {
    const config = messaging();
    if (message.channel === 'email') {
      if (!config.email) throw new Error('Email is not set up on this server');
      if (config.email.transport === 'log') {
        log.info('Email not sent (log transport)', { template: message.template, to: masked('email', message.to) });
        return;
      }
      await smtp(config.email.url).sendMail({ from: config.email.from, to: message.to, subject: message.subject ?? '', text: message.body });
      return;
    }
    if (!config.sms) throw new Error('Text messages are not set up on this server');
    if (config.sms.transport === 'log') {
      log.info('Text message not sent (log transport)', { template: message.template, to: masked('sms', message.to) });
      return;
    }
    let response: Response;
    try {
      response = await fetch(config.sms.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(config.sms.token ? { Authorization: `Bearer ${config.sms.token}` } : {}) },
        body: JSON.stringify({ to: message.to, text: message.body }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
    } catch (error) {
      throw new Error(`The SMS gateway could not be reached: ${(error as Error).name}`);
    }
    if (!response.ok) throw new Error(`The SMS gateway answered ${response.status}`);
  }
};
