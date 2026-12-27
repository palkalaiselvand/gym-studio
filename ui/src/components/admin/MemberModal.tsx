import React, { useState, useEffect } from 'react';
import { useBranding } from '../../branding/branding';
import { X, UserPlus, Save, Sparkles } from 'lucide-react';
import type { Member, MembershipPlan, MembershipTier, MembershipStatus, PaymentStatus } from '../../types';
import { apiService } from '../../services/apiService';
import { addMonths, formatDateTime, localToday } from '../../utils/dates';
import { editableStatuses } from '../../utils/membership';
import { WithdrawWalletPasses } from './WithdrawWalletPasses';

const TIERS: MembershipTier[] = ['Basic', 'Silver', 'Gold', 'Platinum', 'VIP'];

/** A tier's description and first perks, for the form's preview. */
function planHighlights(plan: MembershipPlan | undefined): string {
  if (!plan) return 'Loading the studio’s plans…';
  const perks = plan.perks.slice(0, 2).join(', ');
  return [plan.description, perks && `Includes ${perks}${plan.perks.length > 2 ? '…' : ''}`].filter(Boolean).join(' ');
}

const STATUS_LABELS: Record<MembershipStatus, string> = {
  active: 'Active',
  pending: 'Pending Approval',
  expired: 'Expired',
  suspended: 'Suspended (Pause)',
  frozen: 'Frozen',
  cancelled: 'Cancelled'
};

interface MemberModalProps {
  isOpen: boolean;
  memberToEdit: Member | null;
  onClose: () => void;
  onSave: (memberData: Partial<Member>) => void;
}

export const MemberModal: React.FC<MemberModalProps> = ({
  isOpen,
  memberToEdit,
  onClose,
  onSave
}) => {
  const { money } = useBranding();
  const isEditing = !!memberToEdit;

  // Form State
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [tier, setTier] = useState<MembershipTier>('Gold');
  const [status, setStatus] = useState<MembershipStatus>('pending');
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>('pending');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [autoRenew, setAutoRenew] = useState(false);
  const [emergencyName, setEmergencyName] = useState('');
  const [emergencyPhone, setEmergencyPhone] = useState('');
  const [emergencyRelation, setEmergencyRelation] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** The studio's tiers, for each tier's name, price, and perks; null until they load. */
  const [plans, setPlans] = useState<MembershipPlan[] | null>(null);
  const [plansError, setPlansError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    let current = true;
    setPlansError('');
    apiService.getMembershipPricing()
      .then((pricing) => { if (current) setPlans(pricing.plans); })
      .catch((error: unknown) => {
        if (current) setPlansError(error instanceof Error ? error.message : 'Please try again.');
      });
    return () => { current = false; };
  }, [isOpen]);

  useEffect(() => {
    if (memberToEdit) {
      setName(memberToEdit.name);
      setEmail(memberToEdit.email);
      setPhone(memberToEdit.phone);
      setTier(memberToEdit.membership.tier);
      setStatus(memberToEdit.membership.status);
      setPaymentStatus(memberToEdit.membership.paymentStatus);
      setStartDate(memberToEdit.membership.startDate);
      setEndDate(memberToEdit.membership.endDate);
      setAutoRenew(memberToEdit.membership.autoRenew);
      setEmergencyName(memberToEdit.emergencyContact?.name || '');
      setEmergencyPhone(memberToEdit.emergencyContact?.phone || '');
      setEmergencyRelation(memberToEdit.emergencyContact?.relation || '');
      setNotes(memberToEdit.membership.notes || '');
    } else {
      // Default new member values
      setName('');
      setEmail('');
      setPhone('');
      setTier('Gold');
      setStatus('pending');
      setPaymentStatus('pending');
      const today = localToday();
      setStartDate(today);
      setEndDate(addMonths(today, 12));
      setAutoRenew(false);
      setEmergencyName('');
      setEmergencyPhone('');
      setEmergencyRelation('');
      setNotes('');
    }
    setErrors({});
  }, [memberToEdit, isOpen]);

  if (!isOpen) return null;

  const handleDurationPreset = (months: number) => {
    if (!startDate) return;
    setEndDate(addMonths(startDate, months));
  };

  // The auto-renew checkbox is always disabled (no payment integration), so this handler never runs.
  /* v8 ignore next -- @preserve */
  const handleAutoRenewChange = (e: React.ChangeEvent<HTMLInputElement>) => setAutoRenew(e.target.checked);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    // Basic Validation
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = 'Full name is required';
    if (!email.trim()) errs.email = 'Valid email is required';
    if (!startDate) errs.startDate = 'Start date is required';
    if (!endDate) errs.endDate = 'End date is required';

    // A member who keeps their tier keeps the price and perks they signed up for; a new tier takes the studio's.
    const keepsTier = memberToEdit?.membership.tier === tier;
    const plan = plans?.find(({ id }) => id === tier);
    if (!keepsTier && !plan) errs.tier = 'The studio’s plans could not be loaded, so the price of this tier is unknown. Close this form and try again.';

    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      return;
    }
    const pricePerMonth = keepsTier ? memberToEdit!.membership.pricePerMonth : plan!.monthlyPrice;
    const perks = keepsTier ? memberToEdit!.membership.perks : plan!.perks;
    const emergencyContact = { name: emergencyName, phone: emergencyPhone, relation: emergencyRelation || 'Family' };

    if (memberToEdit) {
      // Only what staff changed goes to the API, so a save never puts back what someone else changed meanwhile.
      const before = memberToEdit.membership;
      const contact = memberToEdit.emergencyContact;
      const membership: Partial<Member['membership']> = {
        ...(!keepsTier && { tier, pricePerMonth, perks }),
        ...(status !== before.status && { status }),
        ...(paymentStatus !== before.paymentStatus && { paymentStatus }),
        ...(startDate !== before.startDate && { startDate }),
        ...(endDate !== before.endDate && { endDate }),
        ...(notes !== (before.notes || '') && { notes })
      };
      const contactChanged = emergencyName !== (contact?.name || '') || emergencyPhone !== (contact?.phone || '') ||
        emergencyRelation !== (contact?.relation || '');
      const changes = {
        ...(name !== memberToEdit.name && { name }),
        ...(phone !== memberToEdit.phone && { phone }),
        ...(contactChanged && { emergencyContact }),
        ...(Object.keys(membership).length > 0 && { membership })
      } as Partial<Member>;
      if (Object.keys(changes).length > 0) onSave(changes);
      onClose();
      return;
    }

    const memberPayload: Partial<Member> = {
      name,
      email,
      phone,
      emergencyContact,
      membership: {
        id: `MS-${Date.now().toString().slice(-6)}`,
        tier,
        status,
        startDate,
        endDate,
        pricePerMonth,
        paymentStatus,
        autoRenew,
        perks,
        notes
      }
    };

    onSave(memberPayload);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            {isEditing ? (
              <Save size={20} color="var(--accent-primary)" />
            ) : (
              <UserPlus size={20} color="var(--accent-primary)" />
            )}
            <h3 style={{ fontSize: '1.25rem' }}>
              {isEditing ? `Edit Member: ${memberToEdit.name}` : 'Register New Member'}
            </h3>
          </div>
          <button className="btn-icon" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div className="modal-body">
            {/* Personal Details */}
            <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-main)', borderBottom: '1px solid var(--border-subtle)', paddingBottom: '0.4rem' }}>
              1. Member Identity
            </div>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Full Name *</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="e.g. Priya Sharma"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                {errors.name && <span style={{ color: '#fb7185', fontSize: '0.75rem' }}>{errors.name}</span>}
              </div>

              <div className="form-group">
                <label className="form-label">Email Address *</label>
                <input
                  type="email"
                  className="form-input"
                  placeholder="e.g. priya.s@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={isEditing}
                />
                {errors.email && <span style={{ color: '#fb7185', fontSize: '0.75rem' }}>{errors.email}</span>}
              </div>
            </div>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Phone Number</label>
                <input
                  type="tel"
                  className="form-input"
                  placeholder="e.g. +91 98765 43210"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label">Membership Tier</label>
                <select
                  className="form-select"
                  value={tier}
                  onChange={(e) => setTier(e.target.value as MembershipTier)}
                >
                  {TIERS.map((option) => {
                    const plan = plans?.find(({ id }) => id === option);
                    return <option key={option} value={option}>{plan ? `${plan.name} (${money(plan.monthlyPrice)}/mo)${plan.offered ? '' : ' · not offered'}` : option}</option>;
                  })}
                </select>
                {errors.tier && <span role="alert" style={{ color: '#fb7185', fontSize: '0.75rem' }}>{errors.tier}</span>}
              </div>
            </div>

            {/* Tier Highlights preview */}
            <div
              style={{
                background: 'var(--bg-secondary)',
                padding: '0.75rem 1rem',
                borderRadius: 'var(--radius-md)',
                fontSize: '0.8rem',
                display: 'flex',
                alignItems: 'center',
                gap: '0.6rem',
                border: '1px solid var(--border-subtle)'
              }}
            >
              <Sparkles size={16} color="var(--accent-primary)" />
              <div>
                <strong style={{ color: 'var(--text-main)' }}>{tier} Plan Highlights:</strong>{' '}
                <span style={{ color: 'var(--text-secondary)' }}>
                  {plansError
                    ? `The studio’s plans could not be loaded. ${plansError}`
                    : planHighlights(plans?.find(({ id }) => id === tier))}
                </span>
              </div>
            </div>

            {/* Membership Status & Timing */}
            <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-main)', borderBottom: '1px solid var(--border-subtle)', paddingBottom: '0.4rem', marginTop: '0.5rem' }}>
              2. Membership Status & Duration
            </div>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Membership Status</label>
                <select
                  className="form-select"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as MembershipStatus)}
                >
                  {memberToEdit
                    ? editableStatuses(memberToEdit.membership.status).map((option) => (
                      <option key={option} value={option}>{STATUS_LABELS[option]}</option>
                    ))
                    : (['pending', 'expired', 'suspended', 'frozen', 'cancelled'] as MembershipStatus[]).map((option) => (
                      <option key={option} value={option}>{STATUS_LABELS[option]}</option>
                    ))}
                </select>
              </div>

              <div className="form-group">
                <label className="form-label">Payment Status</label>
                <select
                  className="form-select"
                  value={paymentStatus}
                  onChange={(e) => setPaymentStatus(e.target.value as PaymentStatus)}
                >
                  <option value="paid" disabled={!memberToEdit || memberToEdit.membership.paymentStatus !== 'paid'}>Paid</option>
                  <option value="pending">Pending Invoice</option>
                  <option value="overdue">Overdue</option>
                </select>
              </div>
            </div>
            <p className="enrollment-muted">
              Payment is handled outside this app. Use the directory's offline payment confirmation action to activate or renew access. Pauses, cancellations, and plan changes have their own actions.
            </p>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Start Date *</label>
                <input
                  type="date"
                  className="form-input"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label">Expiration / Renewal Date *</label>
                <input
                  type="date"
                  className="form-input"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
            </div>

            {/* Quick duration presets */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Quick Duration:</span>
              <button
                type="button"
                className="btn-secondary-sm"
                onClick={() => handleDurationPreset(1)}
              >
                +1 Month
              </button>
              <button
                type="button"
                className="btn-secondary-sm"
                onClick={() => handleDurationPreset(3)}
              >
                +3 Months
              </button>
              <button
                type="button"
                className="btn-secondary-sm"
                onClick={() => handleDurationPreset(6)}
              >
                +6 Months
              </button>
              <button
                type="button"
                className="btn-secondary-sm"
                onClick={() => handleDurationPreset(12)}
              >
                +1 Year
              </button>
            </div>

            <div className="form-group">
              <label className="form-checkbox-label">
                <input
                  type="checkbox"
                  checked={autoRenew}
                  disabled
                  onChange={handleAutoRenewChange}
                  style={{ accentColor: 'var(--accent-primary)', width: '16px', height: '16px' }}
                />
                <span>Automatic renewal through Razorpay (members turn it on from their own page)</span>
              </label>
            </div>

            {/* Emergency Contact */}
            <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-main)', borderBottom: '1px solid var(--border-subtle)', paddingBottom: '0.4rem', marginTop: '0.5rem' }}>
              3. Emergency Contact & Internal Notes
            </div>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Contact Name</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="e.g. Arjun Sharma"
                  value={emergencyName}
                  onChange={(e) => setEmergencyName(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label">Contact Phone</label>
                <input
                  type="tel"
                  className="form-input"
                  placeholder="e.g. +91 98765 00000"
                  value={emergencyPhone}
                  onChange={(e) => setEmergencyPhone(e.target.value)}
                />
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">Relationship</label>
              <input
                type="text"
                className="form-input"
                placeholder="e.g. Spouse / Sibling / Friend"
                value={emergencyRelation}
                onChange={(e) => setEmergencyRelation(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Admin Notes</label>
              <textarea
                className="form-textarea"
                placeholder="Special medical considerations, preferred training schedule, locker number, etc."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            {memberToEdit?.membership.activity?.length ? (
              <div className="form-group">
                <span className="form-label">Membership Activity</span>
                <ul aria-label="Membership activity" style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.8rem', color: 'var(--text-secondary)', maxHeight: '10rem', overflowY: 'auto' }}>
                  {[...memberToEdit.membership.activity].reverse().map((entry, index) => (
                    <li key={`${entry.at}-${index}`}>
                      <time dateTime={entry.at} style={{ color: 'var(--text-muted)' }}>{formatDateTime(entry.at)}</time>: {entry.text}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>

          <div className="modal-footer">
            {isEditing && <WithdrawWalletPasses memberId={memberToEdit.id} />}
            <button type="button" className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary">
              {isEditing ? <Save size={16} /> : <UserPlus size={16} />}
              <span>{isEditing ? 'Save Changes' : 'Register Member'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
