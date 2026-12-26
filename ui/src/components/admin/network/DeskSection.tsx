import React, { useState } from 'react';
import { ScanLine } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { AccessVerification } from '../../../types';
import { feeText, type NetworkData } from './shared';

interface DeskSectionProps {
  locations: NetworkData['locations'];
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

/** Checks a member's pass at a location's desk, a partner studio's members included (#75). */
export const DeskSection: React.FC<DeskSectionProps> = ({ locations, onToast }) => {
  const [token, setToken] = useState('');
  const [locationId, setLocationId] = useState('');
  const [result, setResult] = useState<AccessVerification | null>(null);
  const [busy, setBusy] = useState(false);

  const check = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      setResult(await apiService.verifyAccessPass(token.trim(), locationId || undefined));
      setToken('');
    } catch (error) {
      onToast('Not let in', error instanceof Error ? error.message : 'The pass could not be checked.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><ScanLine size={18} /> Check a pass</h3>
      <form onSubmit={check} aria-label="Check a pass" className="form-row" style={{ alignItems: 'end', maxWidth: '760px' }}>
        <label className="form-group"><span className="form-label">Pass code</span>
          <input className="form-input" value={token} onChange={(event) => setToken(event.target.value)} required maxLength={2048} />
        </label>
        {locations.length > 1 && (
          <label className="form-group"><span className="form-label">Desk</span>
            <select className="form-select" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
              {locations.map((location, index) => <option key={location.id} value={index === 0 ? '' : location.id}>{location.name}</option>)}
            </select>
          </label>
        )}
        <div className="form-group"><button className="btn-secondary" type="submit" disabled={busy}><span>Check</span></button></div>
      </form>
      {result && (
        <p role="status">
          Let in: <strong>{result.memberName}</strong>
          {result.roaming && (
            <>
              , visiting from {result.roaming.from}.{' '}
              {result.roaming.feeCents > 0 ? `Charge ${feeText(result.roaming.feeCents)} for this visit.` : 'No charge.'}{' '}
              {result.roaming.freeVisitsLeft !== null && `${result.roaming.freeVisitsLeft} free left this month.`}
            </>
          )}
        </p>
      )}
    </>
  );
};
