import React, { useState } from 'react';
import { Bell } from 'lucide-react';
import type { ContactPreferences, Member } from '../../types';

interface ContactPreferencesCardProps {
  member: Member;
  onSave: (choices: Omit<ContactPreferences, 'updatedAt'>) => Promise<void>;
}

/** What a member who has never chosen hears: reminders about their own membership, nothing else (as the API). */
const DEFAULTS = { reminders: true, tips: false, sms: false };

/** The member's choice of messages from the studio (#77): reminders, first-month tips, and text messages. */
export const ContactPreferencesCard: React.FC<ContactPreferencesCardProps> = ({ member, onSave }) => {
  const stored = member.contactPreferences ?? DEFAULTS;
  const [choices, setChoices] = useState({ reminders: stored.reminders, tips: stored.tips, sms: stored.sms });
  const [isSaving, setIsSaving] = useState(false);
  const changed = choices.reminders !== stored.reminders || choices.tips !== stored.tips || choices.sms !== stored.sms;
  const toggle = (key: keyof typeof choices) => setChoices((current) => ({ ...current, [key]: !current[key] }));

  const save = async () => {
    setIsSaving(true);
    try {
      await onSave(choices);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section aria-labelledby="messages-title" style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid var(--border-subtle)' }}>
      <h4 id="messages-title" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.5rem' }}>
        <Bell size={16} aria-hidden="true" /> Messages from the studio
      </h4>
      <label className="form-checkbox-label">
        <input type="checkbox" checked={choices.reminders} onChange={() => toggle('reminders')} />
        <span>Remind me before my pause or membership ends</span>
      </label>
      <label className="form-checkbox-label">
        <input type="checkbox" checked={choices.tips} onChange={() => toggle('tips')} />
        <span>Send me tips in my first month</span>
      </label>
      <label className="form-checkbox-label">
        <input type="checkbox" checked={choices.sms} onChange={() => toggle('sms')} />
        <span>Text me as well as emailing</span>
      </label>
      <button className="btn-secondary" type="button" onClick={() => void save()} disabled={!changed || isSaving} style={{ marginTop: '0.5rem' }}>
        {isSaving ? 'Saving…' : 'Save message choices'}
      </button>
    </section>
  );
};
