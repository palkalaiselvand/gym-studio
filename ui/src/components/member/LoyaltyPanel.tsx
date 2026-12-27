import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Award, Copy, Gift, RefreshCw, Ticket } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { MemberLoyalty, Perk } from '../../types';
import { LOCALE } from '../../utils/dates';

interface LoyaltyPanelProps {
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

const day = (at: string): string => new Date(at).toLocaleDateString(LOCALE, { dateStyle: 'medium' });

/** A member's points, streak, referral code, and perks to buy with points (#74). */
export const LoyaltyPanel: React.FC<LoyaltyPanelProps> = ({ onToast }) => {
  const [loyalty, setLoyalty] = useState<MemberLoyalty | null>(null);
  const [perks, setPerks] = useState<Perk[]>([]);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  // When the points were read: a coupon that expired since then still shows until the next load.
  const [readAt, setReadAt] = useState('');
  const open = useRef(true);

  const load = useCallback(() => Promise.all([apiService.getMyLoyalty(), apiService.getPerks()])
    .then(([mine, offered]) => {
      if (!open.current) return;
      setLoyalty(mine);
      setPerks(offered);
      setReadAt(new Date().toISOString());
      setLoadError('');
    })
    .catch((error: unknown) => {
      if (open.current) setLoadError(error instanceof Error ? error.message : 'Your points could not be loaded.');
    }), []);

  useEffect(() => {
    open.current = true;
    void load();
    return () => { open.current = false; };
  }, [load]);

  const redeem = async (perk: Perk) => {
    setBusy(true);
    try {
      const coupon = await apiService.redeemPerk(perk.id);
      onToast('Coupon ready', `Show code ${coupon.code} at ${perk.merchantName}.`, 'success');
      await load();
    } catch (error) {
      onToast('No coupon issued', error instanceof Error ? error.message : 'The coupon could not be issued.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const copy = (code: string) => {
    void navigator.clipboard?.writeText(code);
    onToast('Referral code copied', 'Share it with a friend who wants to join.', 'success');
  };

  if (!loyalty) {
    return (
      <div className="glass-panel" style={{ padding: '1.5rem' }}>
        {loadError ? (
          <div className="enrollment-error" role="alert">
            <span>{loadError}</span> <button className="btn-secondary-sm" onClick={() => { void load(); }}><RefreshCw size={14} /> Try again</button>
          </div>
        ) : <p className="enrollment-muted">Loading your points…</p>}
      </div>
    );
  }

  const unused = loyalty.coupons.filter((coupon) => coupon.usedAt === null && coupon.expiresAt > readAt);
  return (
    <div style={{ display: 'grid', gap: '1.25rem' }}>
      <section className="glass-panel" aria-label="Your points" style={{ padding: '1.5rem' }}>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Award size={20} /> Your points</h3>
        <p style={{ fontSize: '2rem', fontWeight: 800, margin: '0.5rem 0' }}>{loyalty.points} points</p>
        <p className="enrollment-muted">
          {loyalty.streakWeeks > 0
            ? `${loyalty.streakWeeks}-week check-in streak${loyalty.streakAtRisk ? '. Check in this week to keep it.' : '.'}`
            : 'Check in this week to start a streak.'}{' '}
          You earn points each day you check in.
        </p>
        <p>
          Your referral code: <strong>{loyalty.referralCode}</strong>{' '}
          <button className="btn-secondary-sm" aria-label="Copy your referral code" onClick={() => copy(loyalty.referralCode)}><Copy size={14} /> Copy</button>
        </p>
        <p className="enrollment-muted">
          When a friend joins with your code and their membership starts, you both get points. {loyalty.referralsConverted} joined, {loyalty.referralsPending} waiting.
        </p>
      </section>

      <section className="glass-panel" aria-label="Perks" style={{ padding: '1.5rem' }}>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Gift size={20} /> Perks</h3>
        {perks.length === 0 ? <p className="enrollment-muted">No perks are on offer right now.</p> : (
          <ul style={{ display: 'grid', gap: '0.6rem', padding: 0, listStyle: 'none' }}>
            {perks.map((perk) => (
              <li key={perk.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <div>
                  <strong>{perk.merchantName}</strong>: {perk.offer}
                  <div className="enrollment-muted">{perk.benefit} · {perk.pointsCost} points · good for {perk.validDays} days</div>
                </div>
                <button className="btn-secondary-sm" disabled={busy || loyalty.points < perk.pointsCost} onClick={() => { void redeem(perk); }}>
                  <Ticket size={14} /> Get coupon
                </button>
              </li>
            ))}
          </ul>
        )}
        <h4 style={{ margin: '1rem 0 0.5rem' }}>Your coupons</h4>
        {unused.length === 0 ? <p className="enrollment-muted">You have no coupons to use.</p> : (
          <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
            {unused.map((coupon) => (
              <li key={coupon.id}><strong>{coupon.code}</strong>: {coupon.merchantName}, {coupon.offer}. Use by {day(coupon.expiresAt)}.</li>
            ))}
          </ul>
        )}
      </section>

      <section className="glass-panel" aria-label="Points history" style={{ padding: '1.5rem' }}>
        <h3>Points history</h3>
        {loyalty.entries.length === 0 ? <p className="enrollment-muted">No points yet.</p> : (
          <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
            {loyalty.entries.map((entry) => (
              <li key={entry.id}>{day(entry.at)}: {entry.points > 0 ? `+${entry.points}` : entry.points}, {entry.note}</li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
