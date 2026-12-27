import React, { useEffect, useState } from 'react';
import { Wallet } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { WalletOptions } from '../../types';

/**
 * Adds the membership to Apple Wallet or Google Wallet (#84), where this server can issue such passes. Adding a pass
 * again replaces the earlier one on that wallet.
 */
export const WalletButtons: React.FC = () => {
  const [options, setOptions] = useState<WalletOptions | null>(null);
  const [error, setError] = useState('');
  const [isOpening, setIsOpening] = useState(false);

  useEffect(() => {
    let active = true;
    apiService.getWalletOptions().then((found) => { if (active) setOptions(found); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const addToGoogle = async () => {
    setIsOpening(true);
    setError('');
    try {
      window.open((await apiService.getGoogleWalletLink()).saveUrl, '_blank', 'noopener');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The Google Wallet pass could not be made.');
    } finally {
      setIsOpening(false);
    }
  };

  if (!options || (!options.apple && !options.google)) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', marginTop: '0.75rem' }}>
      {options.apple && (
        <a className="btn-secondary-sm" href={apiService.appleWalletUrl} download="membership.pkpass"><Wallet size={14} /> Add to Apple Wallet</a>
      )}
      {options.google && (
        <button type="button" className="btn-secondary-sm" onClick={() => void addToGoogle()} disabled={isOpening}><Wallet size={14} /> Add to Google Wallet</button>
      )}
      <span className="enrollment-muted">Adding the pass again replaces the one already in your wallet.</span>
      {error && <p className="enrollment-error" role="alert">{error}</p>}
    </div>
  );
};
