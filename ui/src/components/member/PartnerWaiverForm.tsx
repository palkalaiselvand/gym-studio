import React, { useEffect, useState } from 'react';
import { apiService } from '../../services/apiService';
import type { PartnerWaiver } from '../../types';

interface PartnerWaiverFormProps {
  agreementId: string;
  onAccepted: () => void;
  onClose: () => void;
}

const message = (error: unknown): string => error instanceof Error ? error.message : 'Please try again.';

/** A partner studio's waiver, which the member reads and signs with their name before a first visit there. */
export const PartnerWaiverForm: React.FC<PartnerWaiverFormProps> = ({ agreementId, onAccepted, onClose }) => {
  const [waiver, setWaiver] = useState<PartnerWaiver | null>(null);
  const [error, setError] = useState('');
  const [signerName, setSignerName] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let active = true;
    apiService.getPartnerWaiver(agreementId).then(
      (found) => { if (active) setWaiver(found); },
      (failure: unknown) => { if (active) setError(message(failure)); }
    );
    return () => { active = false; };
  }, [agreementId]);

  const accept = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    setError('');
    try {
      await apiService.acceptPartnerWaiver(agreementId, { signerName, version: waiver!.version });
      onAccepted();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="glass-panel" style={{ padding: '1rem', marginTop: '0.5rem' }}>
      {!waiver ? <p role={error ? 'alert' : 'status'}>{error ? `The waiver could not be loaded. ${error}` : 'Loading the waiver…'}</p> : (
        <form onSubmit={(event) => void accept(event)} aria-label={`${waiver.partnerName}'s waiver`}>
          <h4>{waiver.partnerName}&apos;s waiver</h4>
          <div style={{ maxHeight: '12rem', overflowY: 'auto', whiteSpace: 'pre-wrap', border: '1px solid var(--border-subtle)', padding: '0.5rem', marginBottom: '0.75rem' }}>{waiver.text}</div>
          <label className="form-group">
            <span className="form-label">Type your full name to accept it</span>
            <input className="form-input" value={signerName} onChange={(event) => setSignerName(event.target.value)} required maxLength={100} />
          </label>
          {error && <p className="enrollment-error" role="alert">{error}</p>}
          <button className="btn-primary" type="submit" disabled={isSaving}>Accept waiver</button>
        </form>
      )}
      <button className="btn-secondary-sm" type="button" onClick={onClose} style={{ marginTop: '0.5rem' }}>Not now</button>
    </div>
  );
};
