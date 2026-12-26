import React, { useEffect, useState } from 'react';
import { apiService } from '../../services/apiService';
import type { TenantPlanSummary } from '../../types';

/** "1 of 3 seats used" (#23). Give it the number of active accounts and open invitations, so it counts again when that changes. */
export const SeatUsage: React.FC<{ activeAccounts: number }> = ({ activeAccounts }) => {
  const [plan, setPlan] = useState<TenantPlanSummary | 'failed' | null>(null);

  useEffect(() => {
    let current = true;
    apiService.getPlanSummary()
      .then((loaded) => { if (current) setPlan(loaded); })
      .catch(() => { if (current) setPlan('failed'); });
    return () => { current = false; };
  }, [activeAccounts]);

  if (!plan) return <p className="enrollment-muted" role="status">Counting seats…</p>;
  if (plan === 'failed') return <p className="enrollment-muted" role="status">Seat usage could not be loaded.</p>;
  const { usage: { seats }, limits: { maxSeats } } = plan;
  return (
    <p role="status" style={{ marginBottom: '1rem' }}>
      <strong>{seats} of {maxSeats} seats used.</strong>{' '}
      <span className="enrollment-muted">
        {seats < maxSeats
          ? 'Every active administrator, staff, and franchise owner account, and every open invitation, takes a seat. Members do not.'
          : 'To add, invite, or enable an account, disable another one, withdraw an invitation, or contact your provider to add seats.'}
      </span>
    </p>
  );
};
