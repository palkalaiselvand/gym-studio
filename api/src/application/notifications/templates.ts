// The words of each message (#77). Plain text: email clients and SMS gateways show it as written. A text message is
// short, because each 160 characters is charged as one.
import type { NotificationTemplate } from '../../types.js';

export interface MessageFacts {
  studio: string;
  /** The person's first name, or an empty string. */
  firstName?: string;
  tier?: string;
  /** A date already written for people, such as "29 Dec 2026". */
  date?: string;
  role?: string;
  url?: string;
}

export interface MessageText {
  subject: string;
  email: string;
  sms: string;
}

const hello = (facts: MessageFacts): string => facts.firstName ? `Hi ${facts.firstName},` : 'Hi,';

export function messageText(template: NotificationTemplate, facts: MessageFacts): MessageText {
  const { studio } = facts;
  switch (template) {
    case 'staff-invite':
      return {
        subject: `You're invited to join ${studio} on Gym Studio`,
        email: `Hi,\n\n${studio} has invited you to join their team on Gym Studio as ${facts.role}. Open this link to choose your password and sign in:\n\n${facts.url}\n\nThe link works until ${facts.date}. If you weren't expecting this, you can ignore this email.`,
        sms: `${studio} has invited you to Gym Studio. Check your email for the link.`
      };
    case 'welcome-day-1':
      return {
        subject: `Welcome to ${studio}`,
        email: `${hello(facts)}\n\nWelcome to ${studio}! Your ${facts.tier} membership is set up. Your access pass is in the app: open it at the front desk to check in.\n\nIf you have a question, just ask the team at the desk.\n\n${studio}`,
        sms: `Welcome to ${studio}! Your access pass is in the app. See you soon.`
      };
    case 'welcome-day-7':
      return {
        subject: `Your first week at ${studio}`,
        email: `${hello(facts)}\n\nYou've had your ${studio} membership for a week. If you haven't yet, book a class or an orientation with a trainer in the app: it's the quickest way to settle into a routine.\n\n${studio}`,
        sms: `One week in at ${studio}! Book a class or an orientation in the app.`
      };
    case 'welcome-day-30':
      return {
        subject: `One month at ${studio}`,
        email: `${hello(facts)}\n\nIt's been a month since you joined ${studio}. Your check-ins and streak are in the app, and you can refer a friend from there too.\n\nThanks for training with us.\n\n${studio}`,
        sms: `One month at ${studio}! See your streak and refer a friend in the app.`
      };
    case 'freeze-ending':
      return {
        subject: `Your pause at ${studio} ends on ${facts.date}`,
        email: `${hello(facts)}\n\nYour membership pause at ${studio} ends on ${facts.date}, and your membership picks up again after that. See you then!\n\n${studio}`,
        sms: `${studio}: your pause ends on ${facts.date}. See you then!`
      };
    case 'renewal-due':
      return {
        subject: `Your ${studio} membership ends on ${facts.date}`,
        email: `${hello(facts)}\n\nYour ${facts.tier} membership at ${studio} ends on ${facts.date}. To keep coming, renew in the app or at the front desk before then.\n\n${studio}`,
        sms: `${studio}: your membership ends on ${facts.date}. Renew in the app or at the desk.`
      };
  }
}
