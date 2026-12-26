import React, { useState } from 'react';
import { Handshake } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { NetworkAgreementStatus, RoamingTerms } from '../../../types';
import { TermsFields } from './TermsFields';
import { OPEN_TERMS, termsText, type SectionProps } from './shared';

const STATUS: Record<NetworkAgreementStatus, string> = {
  'awaiting-partner': 'Waiting for them to agree',
  'awaiting-us': 'Waiting for you to agree',
  active: 'In use',
  ended: 'Ended'
};
const END_LABEL: Record<Exclude<NetworkAgreementStatus, 'ended'>, string> = { 'awaiting-partner': 'Withdraw', 'awaiting-us': 'Decline', active: 'End' };

/** Agreements with other studios on the platform (#75): each studio sets what it gives the other's members. */
export const AgreementsSection: React.FC<SectionProps> = ({ data, isAdmin, isSaving, run }) => {
  const [slug, setSlug] = useState('');
  const [terms, setTerms] = useState<RoamingTerms>(OPEN_TERMS);
  const shown = data.agreements;

  const propose = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await run('The proposal was sent. It starts once the other studio agrees.', () => apiService.proposeAgreement(slug, terms))) setSlug('');
  };

  const act = (done: string, change: () => Promise<unknown>) => { void run(done, change); };

  return (
    <>
      <h3 style={{ marginTop: '1.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Handshake size={18} /> Partner studios</h3>
      <p className="enrollment-muted">
        With an agreement, each studio's members can visit the other. A visit tells the other studio only whether the member may enter and how many free visits are left, never your member list.
      </p>
      {shown.length === 0 ? <p className="enrollment-muted">You have no partner studios yet.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Studio</th><th>Status</th><th>You give their members</th><th>They give yours</th>{isAdmin && <th>Actions</th>}</tr></thead>
            <tbody>
              {shown.map((agreement) => (
                <tr key={agreement.id}>
                  <td>{agreement.partnerName}</td>
                  <td>{STATUS[agreement.status]}</td>
                  <td>{agreement.ourTerms ? termsText(agreement.ourTerms) : 'Not set yet'}</td>
                  <td>{agreement.partnerTerms ? termsText(agreement.partnerTerms) : 'Not set yet'}</td>
                  {isAdmin && (
                    <td>
                      {agreement.status !== 'ended' && (
                        <div className="table-actions">
                          {agreement.status === 'awaiting-us' ? (
                            <button className="btn-secondary-sm" disabled={isSaving} aria-label={`Agree with ${agreement.partnerName}`}
                              onClick={() => act(`The agreement with ${agreement.partnerName} is in use.`, () => apiService.acceptAgreement(agreement.id, terms))}>
                              Agree with the terms below
                            </button>
                          ) : (
                            <button className="btn-secondary-sm" disabled={isSaving} aria-label={`Give ${agreement.partnerName} the terms below`}
                              onClick={() => act(`${agreement.partnerName}'s members now have the new terms.`, () => apiService.setAgreementTerms(agreement.id, terms))}>
                              Give the terms below
                            </button>
                          )}
                          <button className="btn-secondary-sm" disabled={isSaving} aria-label={`${END_LABEL[agreement.status]} the agreement with ${agreement.partnerName}`}
                            onClick={() => act(`The agreement with ${agreement.partnerName} has ended.`, () => apiService.endAgreement(agreement.id))}>
                            {END_LABEL[agreement.status]}
                          </button>
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {isAdmin && (
        <form onSubmit={propose} aria-label="Propose an agreement" className="login-form" style={{ maxWidth: '760px', margin: '0.75rem 0 1rem' }}>
          <h4>What you give a partner's members</h4>
          <TermsFields terms={terms} onChange={setTerms} />
          <div className="form-row" style={{ alignItems: 'end' }}>
            <label className="form-group"><span className="form-label">Studio's web address name, as in /t/name</span>
              <input className="form-input" value={slug} onChange={(event) => setSlug(event.target.value)} required maxLength={63} />
            </label>
            <div className="form-group"><button className="btn-secondary" type="submit" disabled={isSaving}><span>Propose with these terms</span></button></div>
          </div>
        </form>
      )}
    </>
  );
};
