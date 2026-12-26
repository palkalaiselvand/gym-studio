import React, { useEffect, useState } from 'react';
import { CheckCircle2, Circle, ListChecks } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { SetupProgress, SetupStep } from '../../types';

interface Step {
  id: SetupStep;
  title: string;
  detail: string;
  action?: string;
}

const STEPS: Step[] = [
  { id: 'branding', title: 'Set your brand', detail: 'Your studio’s name, logo, and colours. Prices show in rupees.', action: 'Open branding' },
  { id: 'plans', title: 'Set your membership plans', detail: 'The plans and rupee prices new members see when they join, and your GSTIN if you charge GST.', action: 'Open plans & pricing' },
  { id: 'waiver', title: 'Write your waiver', detail: 'The waiver every new member accepts on the join page. Start from the sample text.', action: 'Open the waiver' },
  { id: 'staff', title: 'Invite your team', detail: 'Each person chooses their own password from their invitation link.', action: 'Open team access' }
];

interface SetupChecklistProps {
  onOpen: (step: SetupStep) => void;
}

/**
 * The first-run checklist (#26) for a studio's administrators. They mark each step done themselves, and can put the
 * list away; it stays away once every step is done.
 */
export const SetupChecklist: React.FC<SetupChecklistProps> = ({ onOpen }) => {
  const [progress, setProgress] = useState<SetupProgress | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    apiService.getSetupProgress()
      .then((loaded) => { if (current) setProgress(loaded); })
      // The checklist is a help, not a part of the dashboard: when it cannot be loaded it is left out.
      .catch(() => undefined);
    return () => { current = false; };
  }, []);

  if (!progress || progress.dismissed || progress.done.length === STEPS.length) return null;

  const save = async (next: SetupProgress) => {
    const previous = progress;
    setProgress(next);
    setError('');
    try {
      setProgress(await apiService.saveSetupProgress(next));
    } catch (saveError) {
      setProgress(previous);
      setError(saveError instanceof Error ? saveError.message : 'The checklist could not be saved.');
    }
  };

  const toggle = (step: SetupStep) => {
    const done = progress.done.includes(step) ? progress.done.filter((id) => id !== step) : [...progress.done, step];
    void save({ ...progress, done });
  };

  return (
    <section className="glass-panel" aria-labelledby="setup-checklist-title" style={{ padding: '1.25rem 1.5rem', marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
        <h2 id="setup-checklist-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <ListChecks size={20} /> Get your studio ready
        </h2>
        <p className="enrollment-muted" role="status">{progress.done.length} of {STEPS.length} done</p>
      </div>
      {error && <div className="enrollment-error" role="alert">{error}</div>}
      <ul style={{ listStyle: 'none', padding: 0, margin: '0.75rem 0' }}>
        {STEPS.map(({ id, title, detail, action }) => {
          const isDone = progress.done.includes(id);
          return (
            <li key={id} style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem', padding: '0.5rem 0' }}>
              <button
                type="button" className="btn-secondary-sm" aria-pressed={isDone}
                aria-label={isDone ? `Mark “${title}” as not done` : `Mark “${title}” as done`}
                onClick={() => toggle(id)}
              >
                {isDone ? <CheckCircle2 size={16} /> : <Circle size={16} />}
              </button>
              <div style={{ flex: 1 }}>
                <strong style={isDone ? { textDecoration: 'line-through' } : undefined}>{title}</strong>
                <p className="enrollment-muted">{detail}</p>
              </div>
              {action && <button type="button" className="btn-secondary-sm" onClick={() => onOpen(id)}>{action}</button>}
            </li>
          );
        })}
      </ul>
      <button type="button" className="btn-secondary-sm" onClick={() => { void save({ ...progress, dismissed: true }); }}>Hide this checklist</button>
    </section>
  );
};
