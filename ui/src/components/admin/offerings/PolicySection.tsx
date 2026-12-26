import React, { useState } from 'react';
import { apiService } from '../../../services/apiService';
import type { OfferingPolicy } from '../../../types';
import type { Run } from './shared';

interface PolicySectionProps {
  policy: OfferingPolicy;
  /** Admins change the policy; others read it. */
  canSetPolicy: boolean;
  isSaving: boolean;
  run: Run;
}

const FIELDS: ReadonlyArray<[keyof OfferingPolicy, string, number, number]> = [
  ['cancelCutoffHours', 'Cancel at least (hours before)', 0, 72],
  ['noShowLimit', 'Strikes before a block', 1, 20],
  ['windowDays', 'Counted over (days)', 1, 365],
  ['blockDays', 'Block lasts (days)', 1, 90]
];

/** The no-show and late-cancellation policy (#72). */
export const PolicySection: React.FC<PolicySectionProps> = ({ policy, canSetPolicy, isSaving, run }) => {
  const [form, setForm] = useState(policy);

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    void run('The no-show policy was saved.', () => apiService.saveOfferingPolicy(form));
  };

  return (
    <>
      <h3 style={{ marginTop: '1.5rem' }}>No-show policy</h3>
      <p className="enrollment-muted">
        Cancelling less than {policy.cancelCutoffHours} hours ahead, or not coming, is a strike, and a training session keeps its credit used.
        After {policy.noShowLimit} strikes in {policy.windowDays} days, a member cannot book recovery for {policy.blockDays} days.
      </p>
      {canSetPolicy && (
        <form onSubmit={save} aria-label="No-show policy" className="form-row" style={{ alignItems: 'end', maxWidth: '760px' }}>
          {FIELDS.map(([key, label, min, max]) => (
            <label key={key} className="form-group"><span className="form-label">{label}</span>
              <input className="form-input" type="number" min={min} max={max} value={form[key]} onChange={(event) => setForm({ ...form, [key]: Number(event.target.value) })} required />
            </label>
          ))}
          <div className="form-group"><button className="btn-secondary" type="submit" disabled={isSaving}>Save policy</button></div>
        </form>
      )}
    </>
  );
};
