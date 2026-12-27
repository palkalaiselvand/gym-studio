import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { NetworkLedger } from '../../../types';
import { feeText } from './shared';
import { LOCALE } from '../../../utils/dates';

const thisMonth = (): string => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 7);
};
const when = (at: string): string => new Date(at).toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });

/** A month's visits between locations and partner studios, and what they add up to (#75). */
export const LedgerSection: React.FC<{ refreshed: number }> = ({ refreshed }) => {
  const [month, setMonth] = useState(thisMonth);
  const [ledger, setLedger] = useState<NetworkLedger | null>(null);
  const [error, setError] = useState('');
  const open = useRef(true);

  const load = useCallback(() => apiService.getNetworkLedger(month)
    .then((found) => { if (open.current) { setLedger(found); setError(''); } })
    .catch((failure: unknown) => { if (open.current) setError(failure instanceof Error ? failure.message : 'The visits could not be loaded.'); }), [month]);

  useEffect(() => {
    open.current = true;
    void load();
    return () => { open.current = false; };
  }, [load, refreshed]);

  return (
    <>
      <h3 style={{ marginTop: '1.5rem' }}>Visits and statement</h3>
      <label className="form-group" style={{ maxWidth: '220px' }}><span className="form-label">Month</span>
        <input className="form-input" type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
      </label>
      {error && (
        <div className="enrollment-error" role="alert">
          <span>{error}</span> <button className="btn-secondary-sm" onClick={() => { void load(); }}><RefreshCw size={14} /> Try again</button>
        </div>
      )}
      {ledger && (ledger.visits.length === 0 ? <p className="enrollment-muted">No visits away from home that month.</p> : (
        <>
          <div className="table-container">
            <table className="members-table" aria-label="Statement">
              <thead><tr><th>From</th><th>To</th><th>Visits</th><th>Fees</th></tr></thead>
              <tbody>
                {ledger.statement.map((line) => (
                  <tr key={`${line.from}>${line.to}`}><td>{line.from}</td><td>{line.to}</td><td>{line.visits}</td><td>{feeText(line.feeCents)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="enrollment-muted">Fees are recorded here; collecting and paying them out comes later.</p>
          <div className="table-container">
            <table className="members-table" aria-label="Visits">
              <thead><tr><th>When</th><th>Who</th><th>From</th><th>To</th><th>Fee</th></tr></thead>
              <tbody>
                {ledger.visits.map((visit) => (
                  <tr key={visit.id}>
                    <td>{when(visit.at)}</td>
                    <td>{visit.memberName ?? visit.memberRef ?? 'A removed member'}</td>
                    <td>{visit.kind === 'partner-in' ? visit.partnerName : visit.homeLocationName}</td>
                    <td>{visit.kind === 'partner-out' ? visit.partnerName : visit.visitedLocationName}</td>
                    <td>{feeText(visit.feeCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ))}
    </>
  );
};
