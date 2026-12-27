import React, { useEffect, useState } from 'react';
import { CreditCard, Repeat } from 'lucide-react';
import { useBranding } from '../../branding/branding';
import { apiService } from '../../services/apiService';
import type { Member, PaymentCheckoutRequest, PaymentOptions } from '../../types';
import { payWithCheckout, setUpWithCheckout } from '../../utils/razorpayCheckout';

type Months = NonNullable<PaymentCheckoutRequest['months']>;
const MONTHS: readonly Months[] = [1, 3, 6, 12];

interface PayOnlineProps {
  member: Member;
  onMemberChanged: (member: Member) => void;
  onToast: (title: string, message: string, type: 'success' | 'info' | 'warning' | 'error') => void;
}

const message = (error: unknown, fallback: string): string => error instanceof Error ? error.message : fallback;

const CHARGING = ['authenticated', 'active', 'pending'];

/**
 * Automatic monthly renewal through the studio's Razorpay account: set up once with UPI AutoPay or a card, then each
 * month's charge renews the membership. The member can turn it off here at any time.
 */
const AutomaticRenewal: React.FC<PayOnlineProps> = ({ member, onMemberChanged, onToast }) => {
  const { money } = useBranding();
  const [isWorking, setIsWorking] = useState(false);
  const [error, setError] = useState('');
  const { autopay, pricePerMonth, cancellation } = member.membership;
  const isOn = !!autopay && CHARGING.includes(autopay.status);
  if (!isOn && cancellation?.status === 'requested') return null;

  const work = async (task: () => Promise<void>, fallback: string) => {
    setIsWorking(true);
    setError('');
    try {
      await task();
    } catch (workError) {
      setError(message(workError, fallback));
    }
    setIsWorking(false);
  };

  const turnOn = () => work(async () => {
    const outcome = await setUpWithCheckout(await apiService.startAutopay());
    if (outcome.kind === 'paid') {
      const updated = await apiService.confirmAutopay(outcome.confirmation);
      onMemberChanged(updated);
      onToast('Automatic renewal is on', `Razorpay will renew your membership each month for ${money(updated.membership.autopay!.amount)}.`, 'success');
    } else if (outcome.kind === 'failed') {
      setError(`Automatic renewal was not set up. ${outcome.reason}`);
    }
  }, 'Automatic renewal could not be set up.');

  const turnOff = () => {
    if (!window.confirm(`Turn off automatic renewal? Razorpay stops charging you, and your membership runs to ${member.membership.endDate}.`)) return;
    void work(async () => {
      const updated = await apiService.stopAutopay();
      onMemberChanged(updated);
      onToast('Automatic renewal is off', `Your membership runs to ${updated.membership.endDate}.`, 'info');
    }, 'Automatic renewal could not be turned off.');
  };

  return (
    <section aria-labelledby="autopay-title" style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid var(--border-subtle)' }}>
      <h4 id="autopay-title" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.5rem' }}>
        <Repeat size={16} aria-hidden="true" /> Automatic renewal
      </h4>
      {isOn ? (
        <>
          <p>On: {money(autopay.amount)} each month through Razorpay.</p>
          {autopay.status === 'authenticated' && autopay.firstChargeOn && <p className="enrollment-muted">The first charge is on {autopay.firstChargeOn}.</p>}
          {autopay.status === 'pending' && <p className="enrollment-muted">Razorpay could not take this month&apos;s payment and is trying again.</p>}
        </>
      ) : (
        <>
          {autopay?.status === 'halted' && <p className="enrollment-muted">Automatic renewal stopped because Razorpay could not take the payment.</p>}
          <p className="enrollment-muted">
            Renew each month for {money(pricePerMonth)} with UPI AutoPay or a card. Razorpay sends you a notice before each charge, and you can turn it off here at any time.
          </p>
        </>
      )}
      {error && <div className="enrollment-error" role="alert">{error}</div>}
      {isOn
        ? <button className="btn-secondary" type="button" onClick={turnOff} disabled={isWorking}>{isWorking ? 'Turning off…' : 'Turn off automatic renewal'}</button>
        : <button className="btn-primary" type="button" onClick={() => void turnOn()} disabled={isWorking}>{isWorking ? 'Waiting for Razorpay…' : 'Turn on automatic renewal'}</button>}
    </section>
  );
};

/**
 * Paying for the membership through the studio's Razorpay account: the first month of a pending enrollment, or a
 * renewal. Shown only when the studio takes online payments. The membership changes once Razorpay confirms the payment.
 */
export const PayOnline: React.FC<PayOnlineProps> = ({ member, onMemberChanged, onToast }) => {
  const { money } = useBranding();
  const [options, setOptions] = useState<PaymentOptions | null>(null);
  const [months, setMonths] = useState<Months>(1);
  const [isPaying, setIsPaying] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    // Without the options, the member pays at the front desk as before; nothing to report.
    apiService.getPaymentOptions().then((loaded) => { if (current) setOptions(loaded); }, () => undefined);
    return () => { current = false; };
  }, [member.id]);

  const { status, pricePerMonth } = member.membership;
  if (!options?.online || status === 'suspended') return null;

  const isActivation = status === 'pending';
  const total = pricePerMonth * (isActivation ? 1 : months);

  const pay = async () => {
    setIsPaying(true);
    setError('');
    try {
      const checkout = await apiService.startPaymentCheckout(isActivation ? { purpose: 'activation' } : { purpose: 'renewal', months });
      const outcome = await payWithCheckout(checkout);
      if (outcome.kind === 'paid') {
        const { member: updated } = await apiService.confirmPayment(outcome.confirmation);
        onMemberChanged(updated);
        onToast('Payment received', `Your membership runs until ${updated.membership.endDate}.`, 'success');
      } else if (outcome.kind === 'failed') {
        setError(`The payment did not go through. ${outcome.reason}`);
      }
    } catch (payError) {
      setError(message(payError, 'The payment could not be completed.'));
    }
    setIsPaying(false);
  };

  return (
    <>
      <section aria-labelledby="pay-online-title" style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid var(--border-subtle)' }}>
        <h4 id="pay-online-title" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.5rem' }}>
          <CreditCard size={16} aria-hidden="true" /> {isActivation ? 'Pay for your first month' : 'Renew online'}
        </h4>
        {options.mode === 'test' && <p className="enrollment-muted">The studio is testing online payments: no real money is taken.</p>}
        {!isActivation && (
          <label className="form-group">
            <span className="form-label">Renew for</span>
            <select className="form-input" value={months} onChange={(event) => setMonths(Number(event.target.value) as Months)}>
              {MONTHS.map((count) => <option key={count} value={count}>{count === 1 ? '1 month' : `${count} months`} ({money(pricePerMonth * count)})</option>)}
            </select>
          </label>
        )}
        {error && <div className="enrollment-error" role="alert">{error}</div>}
        <button className="btn-primary" type="button" onClick={() => void pay()} disabled={isPaying}>
          {isPaying ? 'Waiting for Razorpay…' : `Pay ${money(total)}`}
        </button>
        <p className="enrollment-muted" style={{ marginTop: '0.5rem' }}>
          Razorpay takes the payment by UPI, card, or net banking. The money goes to the studio; this app never sees your card or bank details.
        </p>
      </section>
      {!isActivation && <AutomaticRenewal member={member} onMemberChanged={onMemberChanged} onToast={onToast} />}
    </>
  );
};
