import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, IndianRupee } from 'lucide-react';
import { apiService } from '../../services/apiService';
import { useBranding } from '../../branding/branding';
import type { MembershipPlan, MembershipPricing, StudioWaiver } from '../../types';
import { PaymentSettings } from './PaymentSettings';

interface PlansPanelProps {
  onBack: () => void;
}

/** A tier as the form edits it: the perks as one line each. */
type PlanDraft = Omit<MembershipPlan, 'perks' | 'monthlyPrice'> & { perks: string; monthlyPrice: string };

const toDraft = (plan: MembershipPlan): PlanDraft => ({ ...plan, monthlyPrice: String(plan.monthlyPrice), perks: plan.perks.join('\n') });
const fromDraft = (draft: PlanDraft): MembershipPlan => ({
  ...draft,
  monthlyPrice: Number(draft.monthlyPrice),
  perks: draft.perks.split('\n').map((perk) => perk.trim()).filter(Boolean)
});

const message = (error: unknown, fallback: string): string => error instanceof Error ? error.message : fallback;

/** The GST a GST-inclusive price holds, to paise, as the API works it out. */
const gstPart = (price: number, rate: number): number => Math.round((price * rate / (100 + rate)) * 100) / 100;

interface WaiverFormProps {
  waiver: StudioWaiver;
  onSaved: (waiver: StudioWaiver) => void;
}

const WaiverForm: React.FC<WaiverFormProps> = ({ waiver, onSaved }) => {
  const [text, setText] = useState(waiver.text);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    setError('');
    setStatus('');
    try {
      const saved = await apiService.saveStudioWaiver(text);
      onSaved(saved);
      setStatus(saved.version === waiver.version ? 'The waiver has not changed.' : `The waiver was saved as ${saved.version}. New members accept this version.`);
    } catch (saveError) {
      setError(message(saveError, 'The waiver could not be saved.'));
    }
    setIsSaving(false);
  };

  return (
    <form onSubmit={save} aria-label="Waiver" className="login-form" style={{ maxWidth: '760px', marginTop: '2rem' }}>
      <h3>Waiver</h3>
      <p className="enrollment-muted">
        Every new member accepts this text when they join. Version {waiver.version}{waiver.updatedAt ? '' : ' is the sample text'}.
        Saving new text gives it a new version; members who already joined keep the version they signed. Have a lawyer review it under Indian law.
      </p>
      {error && <div className="enrollment-error" role="alert">{error}</div>}
      <label className="form-group">
        <span className="form-label">Waiver text</span>
        <textarea className="form-input" rows={8} minLength={50} maxLength={10_000} value={text} onChange={(event) => setText(event.target.value)} required />
      </label>
      <p role="status">{status}</p>
      <button className="btn-secondary" type="submit" disabled={isSaving}>Save waiver</button>
    </form>
  );
};

/** The studio's membership tiers, rupee prices (GST included), GSTIN, waiver, and online payments. Admins only. */
export const PlansPanel: React.FC<PlansPanelProps> = ({ onBack }) => {
  const { money } = useBranding();
  const [pricing, setPricing] = useState<MembershipPricing | null>(null);
  const [waiver, setWaiver] = useState<StudioWaiver | null>(null);
  const [drafts, setDrafts] = useState<PlanDraft[]>([]);
  const [gstin, setGstin] = useState('');
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let current = true;
    Promise.all([apiService.getMembershipPricing(), apiService.getStudioWaiver()])
      .then(([loadedPricing, loadedWaiver]) => {
        if (!current) return;
        setPricing(loadedPricing);
        setDrafts(loadedPricing.plans.map(toDraft));
        setGstin(loadedPricing.gstin ?? '');
        setWaiver(loadedWaiver);
      })
      .catch((error: unknown) => {
        if (current) setLoadError(message(error, 'Please try again.'));
      });
    return () => { current = false; };
  }, [attempt]);

  const change = (index: number, changes: Partial<PlanDraft>) => {
    setDrafts(drafts.map((draft, at) => at === index ? { ...draft, ...changes } : draft));
    setStatus('');
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    setError('');
    setStatus('');
    try {
      const saved = await apiService.saveMembershipPricing({ plans: drafts.map(fromDraft), gstin: gstin.trim() || null });
      setPricing(saved);
      setDrafts(saved.plans.map(toDraft));
      setGstin(saved.gstin ?? '');
      setStatus('The plans were saved. New members see them on the join page.');
    } catch (saveError) {
      setError(message(saveError, 'The plans could not be saved.'));
    }
    setIsSaving(false);
  };

  const hasGstin = gstin.trim() !== '';

  return (
    <section className="glass-panel" aria-labelledby="plans-title" style={{ padding: '1.5rem', marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
        <h2 id="plans-title" ref={title} tabIndex={-1} style={{ outline: 'none', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <IndianRupee size={20} aria-hidden="true" /> Plans &amp; pricing
        </h2>
        <button className="btn-secondary-sm" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" /> Back to directory</button>
      </div>
      {loadError ? (
        <div role="alert">
          <p style={{ marginBottom: '0.75rem' }}>The plans could not be loaded. {loadError}</p>
          <button className="btn-secondary" onClick={() => { setLoadError(''); setAttempt(attempt + 1); }}>Try again</button>
        </div>
      ) : !pricing || !waiver ? <p className="enrollment-muted">Loading plans…</p> : (
        <>
          <form onSubmit={save} aria-label="Membership plans" className="login-form" style={{ maxWidth: '760px' }}>
            <p className="enrollment-muted">
              Set what each tier is called and its monthly price in rupees, GST included. A tier you stop offering disappears from the join page and
              from plan changes; members already on it keep it and their price.
            </p>
            {error && <div className="enrollment-error" role="alert">{error}</div>}
            <label className="form-group">
              <span className="form-label">GSTIN (leave empty if the studio is not registered for GST)</span>
              <input
                className="form-input" value={gstin} maxLength={20} placeholder="29ABCDE1234F1Z5" style={{ textTransform: 'uppercase' }}
                onChange={(event) => { setGstin(event.target.value); setStatus(''); }}
              />
            </label>
            <p className="enrollment-muted">
              {hasGstin
                ? `Prices include ${pricing.gstRate}% GST. The join page and each member's contract show the GST part and your GSTIN.`
                : 'Without a GSTIN, the join page shows no GST.'}
            </p>
            {drafts.map((draft, index) => {
              const price = Number(draft.monthlyPrice);
              return (
                <fieldset key={draft.id} className="glass-panel" style={{ padding: '1rem', marginBottom: '1rem', border: '1px solid var(--border-subtle)' }}>
                  <legend style={{ fontWeight: 700 }}>{draft.id} tier</legend>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
                    <input type="checkbox" checked={draft.offered} onChange={(event) => change(index, { offered: event.target.checked })} />
                    <span>Offer {draft.id} to new members</span>
                  </label>
                  <div className="form-row">
                    <label className="form-group">
                      <span className="form-label">{draft.id} name</span>
                      <input className="form-input" value={draft.name} minLength={2} maxLength={40} required onChange={(event) => change(index, { name: event.target.value })} />
                    </label>
                    <label className="form-group">
                      <span className="form-label">{draft.id} monthly price (₹, GST included)</span>
                      <input
                        className="form-input" type="number" inputMode="numeric" min={0} max={100_000} step={1} required
                        value={draft.monthlyPrice} onChange={(event) => change(index, { monthlyPrice: event.target.value })}
                      />
                    </label>
                  </div>
                  <p className="enrollment-muted" style={{ marginTop: 0 }}>
                    Shown as {money(price)} a month{hasGstin ? `, including ${money(gstPart(price, pricing.gstRate))} GST` : ''}.
                  </p>
                  <label className="form-group">
                    <span className="form-label">{draft.id} description</span>
                    <input className="form-input" value={draft.description} maxLength={200} onChange={(event) => change(index, { description: event.target.value })} />
                  </label>
                  <label className="form-group">
                    <span className="form-label">{draft.id} perks, one a line</span>
                    <textarea className="form-input" rows={3} value={draft.perks} onChange={(event) => change(index, { perks: event.target.value })} />
                  </label>
                </fieldset>
              );
            })}
            <p role="status">{status}</p>
            <button className="btn-primary" type="submit" disabled={isSaving}>Save plans</button>
          </form>
          <WaiverForm waiver={waiver} onSaved={setWaiver} />
          <PaymentSettings />
        </>
      )}
    </section>
  );
};
