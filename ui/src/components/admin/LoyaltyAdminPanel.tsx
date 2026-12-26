import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Gift, Plus, RefreshCw, Search, Ticket } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { CouponCheck, Member, MemberLoyalty, Perk, PerkCategory, PerkDetails } from '../../types';

interface LoyaltyAdminPanelProps {
  members: Member[];
  /** Admins and staff check coupons and keep the catalog; franchise owners read. */
  canEdit: boolean;
  /** Admins adjust points. */
  canAdjust: boolean;
  onBack: () => void;
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

const CATEGORIES: readonly PerkCategory[] = ['Coffee', 'Recovery', 'Retail', 'Nutrition'];
const BLANK: PerkDetails = { merchantName: '', category: 'Coffee', offer: '', benefit: '', pointsCost: 100, validDays: 30, limitPerMember: 1 };
const detailsOf = ({ merchantName, category, offer, benefit, pointsCost, validDays, limitPerMember }: Perk): PerkDetails =>
  ({ merchantName, category, offer, benefit, pointsCost, validDays, limitPerMember });
const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/** Coupons at the desk, the perk catalog, and a member's points (#74). */
export const LoyaltyAdminPanel: React.FC<LoyaltyAdminPanelProps> = ({ members, canEdit, canAdjust, onBack, onToast }) => {
  const [perks, setPerks] = useState<Perk[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [checked, setChecked] = useState<CouponCheck | null>(null);
  const [form, setForm] = useState<PerkDetails>(BLANK);
  const [editing, setEditing] = useState<string | null>(null);
  const [memberId, setMemberId] = useState('');
  const [loyalty, setLoyalty] = useState<MemberLoyalty | null>(null);
  const [points, setPoints] = useState(0);
  const [note, setNote] = useState('');
  const open = useRef(true);

  const load = useCallback(() => apiService.getPerks()
    .then((found) => { if (open.current) { setPerks(found); setLoadError(''); } })
    .catch((error: unknown) => { if (open.current) setLoadError(message(error, 'The perks could not be loaded.')); }), []);

  useEffect(() => {
    open.current = true;
    void load();
    return () => { open.current = false; };
  }, [load]);

  /** Runs one change; true when it worked. */
  const run = async (done: string, change: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await change();
      onToast('Loyalty updated', done, 'success');
      return true;
    } catch (error) {
      onToast('Nothing changed', message(error, 'The change could not be saved.'), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const check = async (event: React.FormEvent) => {
    event.preventDefault();
    setChecked(null);
    await run('The coupon is good and is now used.', async () => { setChecked(await apiService.checkCoupon(code)); setCode(''); });
  };

  const savePerk = async (event: React.FormEvent) => {
    event.preventDefault();
    const change = editing === null ? () => apiService.createPerk(form) : () => apiService.updatePerk(editing, form);
    if (await run(`${form.merchantName} was ${editing === null ? 'added' : 'saved'}.`, change)) {
      setEditing(null);
      setForm(BLANK);
      await load();
    }
  };

  const toggle = async (perk: Perk) => {
    if (await run(`${perk.merchantName} was ${perk.active ? 'withdrawn' : 'offered again'}.`, () => apiService.updatePerk(perk.id, { ...detailsOf(perk), active: !perk.active }))) await load();
  };

  const lookUp = async (id: string) => {
    setMemberId(id);
    setLoyalty(null);
    if (!id) return;
    try {
      setLoyalty(await apiService.getMemberLoyalty(id));
    } catch (error) {
      onToast('Points not loaded', message(error, 'The member\'s points could not be loaded.'), 'error');
    }
  };

  const adjust = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await run('The points were adjusted.', async () => setLoyalty(await apiService.adjustPoints(memberId, { points, note })))) {
      setPoints(0);
      setNote('');
    }
  };

  const set = <K extends keyof PerkDetails>(key: K, value: PerkDetails[K]) => setForm((current) => ({ ...current, [key]: value }));

  return (
    <section className="glass-panel" style={{ padding: '1.5rem', marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Gift size={20} /> Loyalty & perks</h2>
          <p className="enrollment-muted">Members earn points when they check in and when a friend joins with their code, and spend them on perks.</p>
        </div>
        <button className="btn-secondary-sm" onClick={onBack}><ArrowLeft size={14} /> Back to directory</button>
      </div>

      {canEdit && (
        <form onSubmit={check} aria-label="Check a coupon" className="form-row" style={{ alignItems: 'end', maxWidth: '640px', marginBottom: '1rem' }}>
          <label className="form-group"><span className="form-label">Coupon code</span>
            <input className="form-input" value={code} onChange={(event) => setCode(event.target.value)} required maxLength={40} />
          </label>
          <div className="form-group"><button className="btn-secondary" type="submit" disabled={busy}><Ticket size={16} /><span>Check and use</span></button></div>
        </form>
      )}
      {checked && (
        <p role="status">Good: {checked.coupon.merchantName}, {checked.coupon.offer}, for {checked.memberName}. It cannot be used again.</p>
      )}

      <h3>Perk catalog</h3>
      {loadError && (
        <div className="enrollment-error" role="alert">
          <span>{loadError}</span> <button className="btn-secondary-sm" onClick={() => { void load(); }}><RefreshCw size={14} /> Try again</button>
        </div>
      )}
      {canEdit && (
        <form onSubmit={savePerk} aria-label={editing ? 'Edit perk' : 'New perk'} className="login-form" style={{ maxWidth: '760px', margin: '0.75rem 0 1rem' }}>
          <div className="form-row">
            <label className="form-group"><span className="form-label">Merchant</span>
              <input className="form-input" value={form.merchantName} onChange={(event) => set('merchantName', event.target.value)} required maxLength={100} />
            </label>
            <label className="form-group"><span className="form-label">Category</span>
              <select className="form-select" value={form.category} onChange={(event) => set('category', event.target.value as PerkCategory)}>
                {CATEGORIES.map((category) => <option key={category}>{category}</option>)}
              </select>
            </label>
          </div>
          <div className="form-row">
            <label className="form-group"><span className="form-label">Offer</span>
              <input className="form-input" value={form.offer} onChange={(event) => set('offer', event.target.value)} required maxLength={200} />
            </label>
            <label className="form-group"><span className="form-label">Details</span>
              <input className="form-input" value={form.benefit} onChange={(event) => set('benefit', event.target.value)} maxLength={500} />
            </label>
          </div>
          <div className="form-row">
            <label className="form-group"><span className="form-label">Points</span>
              <input className="form-input" type="number" min={0} value={form.pointsCost} onChange={(event) => set('pointsCost', Number(event.target.value))} required />
            </label>
            <label className="form-group"><span className="form-label">Coupon good for (days)</span>
              <input className="form-input" type="number" min={1} max={365} value={form.validDays} onChange={(event) => set('validDays', Number(event.target.value))} required />
            </label>
            <label className="form-group"><span className="form-label">Per member (empty for no limit)</span>
              <input className="form-input" type="number" min={1} max={100} value={form.limitPerMember ?? ''}
                onChange={(event) => set('limitPerMember', event.target.value === '' ? null : Number(event.target.value))} />
            </label>
          </div>
          <div className="table-actions">
            <button className="btn-secondary" type="submit" disabled={busy}><Plus size={16} /><span>{editing ? 'Save perk' : 'Add perk'}</span></button>
            {editing && <button className="btn-secondary-sm" type="button" onClick={() => { setEditing(null); setForm(BLANK); }}>Stop editing</button>}
          </div>
        </form>
      )}
      {perks && (perks.length === 0 ? <p className="enrollment-muted">There are no perks yet.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Merchant</th><th>Offer</th><th>Points</th><th>Status</th>{canEdit && <th>Actions</th>}</tr></thead>
            <tbody>
              {perks.map((perk) => (
                <tr key={perk.id}>
                  <td>{perk.merchantName}</td>
                  <td>{perk.offer}</td>
                  <td>{perk.pointsCost}</td>
                  <td>{perk.active ? 'Offered' : 'Withdrawn'}</td>
                  {canEdit && (
                    <td>
                      <div className="table-actions">
                        <button className="btn-secondary-sm" aria-label={`Edit ${perk.merchantName}`} onClick={() => { setEditing(perk.id); setForm(detailsOf(perk)); }}>Edit</button>
                        <button className="btn-secondary-sm" aria-label={`${perk.active ? 'Withdraw' : 'Offer'} ${perk.merchantName}`} disabled={busy} onClick={() => { void toggle(perk); }}>
                          {perk.active ? 'Withdraw' : 'Offer again'}
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      <h3 style={{ marginTop: '1.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Search size={18} /> A member's points</h3>
      <label className="form-group" style={{ maxWidth: '420px' }}><span className="form-label">Member</span>
        <select className="form-select" value={memberId} onChange={(event) => { void lookUp(event.target.value); }}>
          <option value="">Choose a member</option>
          {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
      </label>
      {loyalty && (
        <div>
          <p><strong>{loyalty.points} points</strong>, {loyalty.streakWeeks}-week streak, referral code {loyalty.referralCode}, {loyalty.referralsConverted} referrals joined.</p>
          {canAdjust && (
            <form onSubmit={adjust} aria-label="Adjust points" className="form-row" style={{ alignItems: 'end', maxWidth: '640px' }}>
              <label className="form-group"><span className="form-label">Points to add (negative to take off)</span>
                <input className="form-input" type="number" value={points} onChange={(event) => setPoints(Number(event.target.value))} required />
              </label>
              <label className="form-group"><span className="form-label">Reason</span>
                <input className="form-input" value={note} onChange={(event) => setNote(event.target.value)} required maxLength={200} />
              </label>
              <div className="form-group"><button className="btn-secondary" type="submit" disabled={busy || points === 0}>Adjust</button></div>
            </form>
          )}
          {loyalty.entries.length === 0 ? <p className="enrollment-muted">No points yet.</p> : (
            <ul style={{ paddingLeft: '1.25rem' }}>
              {loyalty.entries.map((entry) => <li key={entry.id}>{entry.at.slice(0, 10)}: {entry.points > 0 ? `+${entry.points}` : entry.points}, {entry.note}</li>)}
            </ul>
          )}
        </div>
      )}
    </section>
  );
};
