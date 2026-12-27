import React, { useEffect, useState } from 'react';
import { CheckCircle2, Globe, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { StudioAddress, StudioDomain } from '../../types';
import { formatDateTime } from '../../utils/dates';

const message = (error: unknown, fallback: string): string => error instanceof Error ? error.message : fallback;

/**
 * Where members reach the studio's app (#78): its address on Gym Studio, its subdomain when the server has them, and
 * domains of the studio's own, each proven with a TXT record before it answers.
 */
export const StudioAddressPanel: React.FC = () => {
  const [address, setAddress] = useState<StudioAddress | null>(null);
  const [loadError, setLoadError] = useState('');
  const [domain, setDomain] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  useEffect(() => {
    let current = true;
    apiService.getStudioAddress().then(
      (loaded) => { if (current) setAddress(loaded); },
      (failure: unknown) => { if (current) setLoadError(message(failure, 'Please try again.')); }
    );
    return () => { current = false; };
  }, []);

  const run = async (work: () => Promise<void>, failed: string) => {
    setIsBusy(true);
    setError('');
    setStatus('');
    try {
      await work();
    } catch (failure) {
      setError(message(failure, failed));
    } finally {
      setIsBusy(false);
    }
  };

  const replace = (updated: StudioDomain) => setAddress((current) => current && ({
    ...current, domains: current.domains.map((row) => row.domain === updated.domain ? updated : row)
  }));

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const added = await apiService.addStudioDomain(domain);
      setAddress((current) => current && ({ ...current, domains: [...current.domains, added] }));
      setDomain('');
      setStatus(`Added ${added.domain}. Create its DNS records, then check it.`);
    }, 'The domain could not be added.');
  };

  const verify = (row: StudioDomain) => void run(async () => {
    const checked = await apiService.verifyStudioDomain(row.domain);
    replace(checked);
    setStatus(checked.status === 'verified' ? `${checked.domain} is verified. Members can use it once its certificate is issued on the first visit.` : `${checked.domain} is not verified yet.`);
  }, 'The domain could not be checked.');

  const remove = (row: StudioDomain) => void run(async () => {
    await apiService.removeStudioDomain(row.domain);
    setAddress((current) => current && ({ ...current, domains: current.domains.filter((other) => other.domain !== row.domain) }));
    setStatus(`Removed ${row.domain}.`);
  }, 'The domain could not be removed.');

  const appAddress = address && `${window.location.origin}${address.path}`;

  return (
    <div style={{ borderTop: '1px solid var(--border-subtle)', marginTop: '1.5rem', paddingTop: '1.5rem', maxWidth: '720px' }}>
      <h3 style={{ marginBottom: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}><Globe size={18} aria-hidden="true" /> Your studio’s web address</h3>
      {loadError ? <p className="enrollment-error">The addresses could not be loaded. {loadError}</p>
        : !address ? <p className="enrollment-muted">Loading addresses…</p>
          : (
            <>
              <p>Members can always use <strong>{appAddress}</strong>{address.subdomain && <> or <strong>{address.subdomain}</strong></>}.</p>
              {!address.customDomainTarget ? (
                <p className="enrollment-muted">A domain of your own, such as members.yourstudio.in, is not available on this server yet. Ask the Gym Studio team.</p>
              ) : (
                <>
                  <p className="enrollment-muted">
                    To use a domain of your own, add it here, then create two DNS records where you bought the domain: a CNAME record
                    from the domain to <strong>{address.customDomainTarget}</strong>, and the TXT record shown below. DNS changes can take up to a day.
                  </p>
                  {address.domains.length > 0 && (
                    <ul style={{ listStyle: 'none', padding: 0 }}>
                      {address.domains.map((row) => (
                        <li key={row.domain} className="glass-panel" style={{ padding: '0.75rem', marginBottom: '0.5rem' }}>
                          <p style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', margin: 0 }}>
                            <strong>{row.domain}</strong>
                            {row.status === 'verified'
                              ? <span><CheckCircle2 size={14} aria-hidden="true" /> Verified {formatDateTime(row.verifiedAt!)}</span>
                              : <span>Waiting for its DNS records</span>}
                          </p>
                          {row.status === 'pending' && (
                            <>
                              <p className="enrollment-muted" style={{ margin: '0.4rem 0' }}>TXT record name: <code>{row.verificationName}</code><br />Value: <code>{row.verificationValue}</code></p>
                              {row.lastError && <p className="enrollment-muted">Last check {formatDateTime(row.lastCheckedAt!)}: {row.lastError}</p>}
                            </>
                          )}
                          <div style={{ display: 'flex', gap: '0.5rem' }}>
                            {row.status === 'pending' && (
                              <button type="button" className="btn-secondary-sm" onClick={() => verify(row)} disabled={isBusy}><RefreshCw size={14} /> Check {row.domain}</button>
                            )}
                            <button type="button" className="btn-secondary-sm" onClick={() => remove(row)} disabled={isBusy}><Trash2 size={14} /> Remove {row.domain}</button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <form onSubmit={add} className="form-row" aria-label="Add a domain">
                    <label className="form-group">
                      <span className="form-label">Domain</span>
                      <input className="form-input" value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="e.g. members.yourstudio.in" required maxLength={253} />
                    </label>
                    <button className="btn-secondary-sm" type="submit" disabled={isBusy}><Plus size={14} /> Add domain</button>
                  </form>
                </>
              )}
              {error && <p className="enrollment-error" role="alert">{error}</p>}
              <p role="status">{status}</p>
            </>
          )}
    </div>
  );
};
