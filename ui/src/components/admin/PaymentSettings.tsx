import React, { useEffect, useState } from 'react';
import { apiService } from '../../services/apiService';
import type { PaymentGatewayStatus } from '../../types';
import { formatDateTime } from '../../utils/dates';

const message = (error: unknown, fallback: string): string => error instanceof Error ? error.message : fallback;

const EMPTY = { keyId: '', keySecret: '', webhookSecret: '' };

/** The API's own address with the webhook path, as the studio enters it in its Razorpay dashboard. */
const webhookUrl = (path: string): string => `${new URL(apiService.baseUrl, window.location.href).origin}${path}`;

/**
 * Connecting the studio's own Razorpay account (Phase 7). Members' payments go straight to it. The secrets are typed
 * here once; the API stores them encrypted and never shows them again.
 */
export const PaymentSettings: React.FC = () => {
  const [settings, setSettings] = useState<PaymentGatewayStatus | null>(null);
  const [loadError, setLoadError] = useState('');
  const [keys, setKeys] = useState(EMPTY);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let current = true;
    apiService.getPaymentSettings().then(
      (loaded) => { if (current) setSettings(loaded); },
      (failure: unknown) => { if (current) setLoadError(message(failure, 'Please try again.')); }
    );
    return () => { current = false; };
  }, []);

  const run = async (work: () => Promise<PaymentGatewayStatus>, done: string, failed: string) => {
    setIsSaving(true);
    setError('');
    setStatus('');
    try {
      setSettings(await work());
      setKeys(EMPTY);
      setStatus(done);
    } catch (failure) {
      setError(message(failure, failed));
    }
    setIsSaving(false);
  };

  const connect = (event: React.FormEvent) => {
    event.preventDefault();
    void run(() => apiService.connectPayments(keys), 'Razorpay accepted the keys. Members can now pay online.', 'The Razorpay account could not be connected.');
  };

  const disconnect = () => void run(apiService.disconnectPayments, 'Online payments are off. Payments already made stay recorded.', 'The Razorpay account could not be disconnected.');

  return (
    <section aria-labelledby="payments-title" style={{ maxWidth: '760px', marginTop: '2rem' }}>
      <h3 id="payments-title">Online payments (Razorpay)</h3>
      {loadError ? <p role="alert">The payment settings could not be loaded. {loadError}</p>
        : !settings ? <p className="enrollment-muted">Loading payment settings…</p>
          : !settings.available ? (
            <p className="enrollment-muted">Online payments are not set up on this server yet. Ask the Gym Studio team to turn them on.</p>
          ) : (
            <>
              <p className="enrollment-muted">
                Members pay their first month and renewals through your own Razorpay account, by UPI, card, or net banking, and can set up automatic
                monthly renewal with UPI AutoPay or a card. The money goes straight to your account, under Razorpay&apos;s fees. You can still record
                payments collected at the desk.
              </p>
              {settings.connected && (
                <p>
                  Connected with key <code>{settings.keyId}</code> ({settings.mode === 'live' ? 'live: real payments' : 'test: no real money'}) since {formatDateTime(settings.connectedAt!)}.
                </p>
              )}
              <ol className="enrollment-muted">
                <li>In the Razorpay dashboard, open Account &amp; Settings, then API keys, and generate a key.</li>
                <li>
                  Under Webhooks, add <code>{webhookUrl(settings.webhookPath)}</code> with the events order.paid, payment.captured, payment.failed,
                  every subscription event, and every refund event, and choose a webhook secret.
                </li>
                <li>For automatic renewal, ask Razorpay to turn on Subscriptions for your account.</li>
                <li>Enter the key id, key secret, and webhook secret here. Use test keys first to try it out.</li>
              </ol>
              {error && <div className="enrollment-error" role="alert">{error}</div>}
              <form onSubmit={connect} aria-label="Razorpay keys" className="login-form">
                <label className="form-group">
                  <span className="form-label">Key id</span>
                  <input className="form-input" value={keys.keyId} placeholder="rzp_test_…" required autoComplete="off"
                    onChange={(event) => setKeys({ ...keys, keyId: event.target.value })} />
                </label>
                <label className="form-group">
                  <span className="form-label">Key secret</span>
                  <input className="form-input" type="password" value={keys.keySecret} required minLength={8} autoComplete="off"
                    onChange={(event) => setKeys({ ...keys, keySecret: event.target.value })} />
                </label>
                <label className="form-group">
                  <span className="form-label">Webhook secret</span>
                  <input className="form-input" type="password" value={keys.webhookSecret} required minLength={8} autoComplete="off"
                    onChange={(event) => setKeys({ ...keys, webhookSecret: event.target.value })} />
                </label>
                <p role="status">{status}</p>
                <div style={{ display: 'flex', gap: '0.75rem' }}>
                  <button className="btn-primary" type="submit" disabled={isSaving}>{settings.connected ? 'Replace keys' : 'Connect Razorpay'}</button>
                  {settings.connected && <button className="btn-secondary" type="button" onClick={disconnect} disabled={isSaving}>Turn off online payments</button>}
                </div>
              </form>
            </>
          )}
    </section>
  );
};
