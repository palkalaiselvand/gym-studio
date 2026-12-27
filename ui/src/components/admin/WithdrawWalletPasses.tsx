import React, { useState } from 'react';
import { apiService } from '../../services/apiService';

/** Withdraws a member's wallet passes, as when a phone is lost (#84). The member can add a new pass at once. */
export const WithdrawWalletPasses: React.FC<{ memberId: string }> = ({ memberId }) => {
  const [result, setResult] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const withdraw = async () => {
    setIsBusy(true);
    try {
      const { withdrawn } = await apiService.withdrawWalletPasses(memberId);
      setResult(withdrawn === 0 ? 'They had no wallet pass.' : `Withdrew ${withdrawn} wallet ${withdrawn === 1 ? 'pass' : 'passes'}. They can add a new one from their page.`);
    } catch (error) {
      setResult(error instanceof Error ? error.message : 'The wallet passes could not be withdrawn.');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <span style={{ marginRight: 'auto', display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
      <button type="button" className="btn-secondary-sm" onClick={() => void withdraw()} disabled={isBusy}>Withdraw wallet passes</button>
      <span role="status">{result}</span>
    </span>
  );
};
