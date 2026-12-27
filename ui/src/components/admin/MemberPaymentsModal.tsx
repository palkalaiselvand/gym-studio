import React, { useEffect, useState } from 'react';
import { Receipt, X } from 'lucide-react';
import { useBranding } from '../../branding/branding';
import { apiService } from '../../services/apiService';
import type { Member, MemberPayment } from '../../types';
import { formatDateTime } from '../../utils/dates';

interface MemberPaymentsModalProps {
  member: Member;
  /** Admins refund; staff only look. */
  canRefund: boolean;
  onClose: () => void;
  onMemberChanged: (member: Member) => void;
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

const message = (error: unknown, fallback: string): string => error instanceof Error ? error.message : fallback;

/** What can still be refunded: the payment less every refund that has not failed. */
const refundable = (payment: MemberPayment): number =>
  payment.amount - (payment.refunds ?? []).filter((refund) => refund.status !== 'failed').reduce((total, refund) => total + refund.amount, 0);

const STATUS = { created: 'Not paid', paid: 'Paid', failed: 'Failed' } as const;
const REFUND_STATUS = { pending: 'on its way', processed: 'returned', failed: 'failed' } as const;

/**
 * A member's online payments through the studio's Razorpay account, newest first, with their refunds. Admins refund all
 * or part of a paid one; a full refund can also take back the months it paid for.
 */
export const MemberPaymentsModal: React.FC<MemberPaymentsModalProps> = ({ member, canRefund, onClose, onMemberChanged, onToast }) => {
  const { money } = useBranding();
  const [payments, setPayments] = useState<MemberPayment[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [refunding, setRefunding] = useState<MemberPayment | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [takeBack, setTakeBack] = useState(false);
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let current = true;
    apiService.getMemberPayments(member.id).then(
      (loaded) => { if (current) setPayments(loaded); },
      (failure: unknown) => { if (current) setLoadError(message(failure, 'Please try again.')); }
    );
    return () => { current = false; };
  }, [member.id]);

  const startRefund = (payment: MemberPayment) => {
    setRefunding(payment);
    setAmount(String(refundable(payment)));
    setReason('');
    setTakeBack(false);
    setError('');
  };

  const isFull = refunding !== null && Number(amount) === refunding.amount;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const payment = refunding!;
    setIsSaving(true);
    setError('');
    try {
      const result = await apiService.refundPayment(payment.id, { amount: Number(amount), reason, ...(isFull && takeBack ? { takeBackMonths: true } : {}) });
      setPayments((current) => current!.map((item) => item.id === payment.id ? result.payment : item));
      if (result.member) onMemberChanged(result.member);
      setRefunding(null);
      onToast('Refund started', `Razorpay is returning ${money(Number(amount))} to ${member.name}. Normal refunds take 5 to 7 working days.`, 'success');
    } catch (failure) {
      setError(message(failure, 'The refund could not be made.'));
    }
    setIsSaving(false);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-dialog" role="dialog" aria-labelledby="member-payments-title" style={{ maxWidth: '640px' }} onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <Receipt size={20} color="var(--accent-primary)" aria-hidden="true" />
            <h3 id="member-payments-title" style={{ fontSize: '1.15rem' }}>Online payments: {member.name}</h3>
          </div>
          <button className="btn-icon" type="button" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          {loadError ? <p role="alert">The payments could not be loaded. {loadError}</p>
            : !payments ? <p className="enrollment-muted">Loading payments…</p>
              : payments.length === 0 ? <p className="enrollment-muted">No online payments yet. Payments collected at the desk are not listed here.</p>
                : (
                  <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.75rem' }}>
                    {payments.map((payment) => (
                      <li key={payment.id} style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)', padding: '0.75rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <span>
                            <strong>{money(payment.amount)}</strong>
                            {' '}for {payment.months === 1 ? '1 month' : `${payment.months} months`}
                            {payment.providerSubscriptionId ? ' (automatic renewal)' : payment.purpose === 'activation' ? ' (first month)' : ''}
                          </span>
                          <span className="enrollment-muted">{STATUS[payment.status]} · {formatDateTime(payment.paidAt ?? payment.createdAt)}</span>
                        </div>
                        {(payment.refunds ?? []).map((refund) => (
                          <p key={refund.id} className="enrollment-muted" style={{ margin: '0.35rem 0 0' }}>
                            Refund of {money(refund.amount)} {REFUND_STATUS[refund.status]}: {refund.reason}
                            {refund.monthsTakenBack ? ` (${refund.monthsTakenBack === 1 ? '1 month' : `${refund.monthsTakenBack} months`} taken back)` : ''}
                          </p>
                        ))}
                        {canRefund && payment.status === 'paid' && refundable(payment) > 0 && refunding?.id !== payment.id && (
                          <button className="btn-secondary" type="button" style={{ marginTop: '0.5rem' }} onClick={() => startRefund(payment)}>Refund</button>
                        )}
                        {refunding?.id === payment.id && (
                          <form onSubmit={(event) => void submit(event)} aria-label="Refund" style={{ marginTop: '0.75rem' }}>
                            <label className="form-group">
                              <span className="form-label">Amount to refund (up to {money(refundable(payment))})</span>
                              <input className="form-input" type="number" min={1} max={refundable(payment)} step={1} required value={amount}
                                onChange={(event) => setAmount(event.target.value)} />
                            </label>
                            <label className="form-group">
                              <span className="form-label">Reason</span>
                              <input className="form-input" required minLength={3} maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />
                            </label>
                            {isFull && (
                              <label className="form-checkbox-label">
                                <input type="checkbox" checked={takeBack} onChange={(event) => setTakeBack(event.target.checked)} />
                                <span>Also take back the {payment.months === 1 ? 'month' : `${payment.months} months`} this payment paid for</span>
                              </label>
                            )}
                            <p className="enrollment-muted">Razorpay returns the money from your account balance. Normal refunds take 5 to 7 working days.</p>
                            {error && <div className="enrollment-error" role="alert">{error}</div>}
                            <div style={{ display: 'flex', gap: '0.75rem' }}>
                              <button className="btn-primary" type="submit" disabled={isSaving}>{isSaving ? 'Refunding…' : `Refund ${money(Number(amount) || 0)}`}</button>
                              <button className="btn-secondary" type="button" onClick={() => setRefunding(null)} disabled={isSaving}>Cancel</button>
                            </div>
                          </form>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
        </div>
      </div>
    </div>
  );
};
