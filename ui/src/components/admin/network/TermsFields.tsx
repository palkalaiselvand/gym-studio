import React from 'react';
import type { MembershipTier, RoamingTerms } from '../../../types';
import { TIERS } from './shared';

interface TermsFieldsProps {
  terms: RoamingTerms;
  onChange: (terms: RoamingTerms) => void;
}

/** The free visits, fee, and tiers of a rule or an agreement. */
export const TermsFields: React.FC<TermsFieldsProps> = ({ terms, onChange }) => {
  const toggle = (tier: MembershipTier, on: boolean) =>
    onChange({ ...terms, tiers: on ? TIERS.filter((one) => one === tier || terms.tiers.includes(one)) : terms.tiers.filter((one) => one !== tier) });
  return (
    <>
      <div className="form-row">
        <label className="form-group"><span className="form-label">Free visits a month (empty for no limit)</span>
          <input className="form-input" type="number" min={0} max={100} value={terms.monthlyFreeVisits ?? ''}
            onChange={(event) => onChange({ ...terms, monthlyFreeVisits: event.target.value === '' ? null : Number(event.target.value) })} />
        </label>
        <label className="form-group"><span className="form-label">Fee per visit after them, in cents (empty for none)</span>
          <input className="form-input" type="number" min={0} max={100000} value={terms.overQuotaFeeCents ?? ''}
            onChange={(event) => onChange({ ...terms, overQuotaFeeCents: event.target.value === '' ? null : Number(event.target.value) })} />
        </label>
      </div>
      <fieldset className="form-group" style={{ border: 'none', padding: 0 }}>
        <legend className="form-label">Tiers that may visit (none ticked for every tier)</legend>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          {TIERS.map((tier) => (
            <label key={tier} style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
              <input type="checkbox" checked={terms.tiers.includes(tier)} onChange={(event) => toggle(tier, event.target.checked)} /> {tier}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
};
