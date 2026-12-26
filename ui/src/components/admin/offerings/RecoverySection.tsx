import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { MembershipTier, RecoveryBookingView, RecoveryService, RecoveryServiceDetails } from '../../../types';
import { STATUS_TEXT, type SectionProps } from './shared';

const TIERS: readonly MembershipTier[] = ['Basic', 'Silver', 'Gold', 'Platinum', 'VIP'];
const SLOT_LENGTHS: ReadonlyArray<RecoveryService['slotMinutes']> = [15, 30, 45, 60];
const OPEN_CAPS: Record<MembershipTier, number | null> = { Basic: null, Silver: null, Gold: null, Platinum: null, VIP: null };
const BLANK: RecoveryServiceDetails = { name: '', description: '', slotMinutes: 30, units: 1, opensAt: '06:00', closesAt: '22:00', monthlyCaps: OPEN_CAPS };
const detailsOf = ({ name, description, slotMinutes, units, opensAt, closesAt, monthlyCaps, active }: RecoveryService): RecoveryServiceDetails =>
  ({ name, description, slotMinutes, units, opensAt, closesAt, monthlyCaps, active });
const capText = (cap: number | null): string => (cap === null ? 'any' : String(cap));

interface RecoverySectionProps extends SectionProps {
  date: string;
  onDate: (date: string) => void;
}

/** Recovery services to add and edit, and the day's roster to mark (#72). */
export const RecoverySection: React.FC<RecoverySectionProps> = ({ data, canEdit, isSaving, run, date, onDate }) => {
  const [form, setForm] = useState<RecoveryServiceDetails>(BLANK);
  const [editing, setEditing] = useState<string | null>(null);
  const [locationId, setLocationId] = useState('');
  const set = <K extends keyof RecoveryServiceDetails>(key: K, value: RecoveryServiceDetails[K]) => setForm((current) => ({ ...current, [key]: value }));
  const setCap = (tier: MembershipTier, value: string) =>
    set('monthlyCaps', { ...form.monthlyCaps, [tier]: value === '' ? null : Number(value) });
  const reset = () => { setEditing(null); setForm(BLANK); };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const change = editing === null
      ? () => apiService.createRecoveryService({ ...form, ...(locationId && { locationId }) })
      : () => apiService.updateRecoveryService(editing, form);
    if (await run(`${form.name} was ${editing === null ? 'added' : 'saved'}.`, change)) reset();
  };

  const mark = (booking: RecoveryBookingView, status: 'attended' | 'no-show') =>
    run(`${booking.memberName} was marked ${status === 'attended' ? 'attended' : 'missed'}.`, () => apiService.markRecoveryBooking(booking.id, status));

  return (
    <>
      <h3>Recovery services</h3>
      <p className="enrollment-muted">Members book these in time slots. Each tier gets a number of bookings a month; leave a tier empty for no limit, or enter 0 for none.</p>
      {canEdit && (
        <form onSubmit={save} aria-label={editing ? 'Edit recovery service' : 'New recovery service'} className="login-form" style={{ maxWidth: '760px', margin: '0.75rem 0 1rem' }}>
          <div className="form-row">
            <label className="form-group"><span className="form-label">Name</span>
              <input className="form-input" value={form.name} onChange={(event) => set('name', event.target.value)} required maxLength={100} />
            </label>
            <label className="form-group"><span className="form-label">Description</span>
              <input className="form-input" value={form.description} onChange={(event) => set('description', event.target.value)} maxLength={500} />
            </label>
            {editing === null && data.locations.length > 1 && (
              <label className="form-group"><span className="form-label">Location</span>
                <select className="form-select" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
                  <option value="">Main location</option>
                  {data.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
                </select>
              </label>
            )}
          </div>
          <div className="form-row">
            <label className="form-group"><span className="form-label">Slot length</span>
              <select className="form-select" value={form.slotMinutes} onChange={(event) => set('slotMinutes', Number(event.target.value) as RecoveryService['slotMinutes'])}>
                {SLOT_LENGTHS.map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}
              </select>
            </label>
            <label className="form-group"><span className="form-label">Members at once</span>
              <input className="form-input" type="number" min={1} max={50} value={form.units} onChange={(event) => set('units', Number(event.target.value))} required />
            </label>
            <label className="form-group"><span className="form-label">Opens</span>
              <input className="form-input" type="time" value={form.opensAt} onChange={(event) => set('opensAt', event.target.value)} required />
            </label>
            <label className="form-group"><span className="form-label">Closes</span>
              <input className="form-input" type="time" value={form.closesAt} onChange={(event) => set('closesAt', event.target.value)} required />
            </label>
          </div>
          <div className="form-row">
            {TIERS.map((tier) => (
              <label key={tier} className="form-group"><span className="form-label">{tier} a month</span>
                <input className="form-input" type="number" min={0} max={100} value={form.monthlyCaps[tier] ?? ''} onChange={(event) => setCap(tier, event.target.value)} />
              </label>
            ))}
          </div>
          <div className="table-actions">
            <button className="btn-secondary" type="submit" disabled={isSaving}><Plus size={16} /><span>{editing ? 'Save service' : 'Add service'}</span></button>
            {editing && <button className="btn-secondary-sm" type="button" onClick={reset}>Stop editing</button>}
          </div>
        </form>
      )}
      {data.services.length === 0 ? <p className="enrollment-muted">There are no recovery services yet.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Service</th><th>Hours</th><th>A month (Basic to VIP)</th><th>Status</th>{canEdit && <th>Actions</th>}</tr></thead>
            <tbody>
              {data.services.map((service) => (
                <tr key={service.id}>
                  <td>{service.name}</td>
                  <td>{service.opensAt} to {service.closesAt}, {service.slotMinutes}-minute slots, {service.units} at once</td>
                  <td>{TIERS.map((tier) => capText(service.monthlyCaps[tier])).join(' / ')}</td>
                  <td>{service.active ? 'Offered' : 'Paused'}</td>
                  {canEdit && (
                    <td>
                      <div className="table-actions">
                        <button className="btn-secondary-sm" aria-label={`Edit ${service.name}`} onClick={() => { setEditing(service.id); setForm(detailsOf(service)); }}>Edit</button>
                        <button
                          className="btn-secondary-sm"
                          aria-label={`${service.active ? 'Pause' : 'Offer'} ${service.name}`}
                          disabled={isSaving}
                          onClick={() => { void run(`${service.name} was ${service.active ? 'paused' : 'offered again'}.`, () => apiService.updateRecoveryService(service.id, { ...detailsOf(service), active: !service.active })); }}
                        >
                          {service.active ? 'Pause' : 'Offer again'}
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 style={{ marginTop: '1.5rem' }}>Recovery bookings</h3>
      <label className="form-group" style={{ maxWidth: '220px' }}><span className="form-label">Day</span>
        <input className="form-input" type="date" value={date} onChange={(event) => onDate(event.target.value)} />
      </label>
      {data.bookings.length === 0 ? <p className="enrollment-muted">No bookings that day.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Time</th><th>Service</th><th>Member</th><th>Status</th>{canEdit && <th>Actions</th>}</tr></thead>
            <tbody>
              {data.bookings.map((booking) => (
                <tr key={booking.id}>
                  <td>{booking.startTime}</td>
                  <td>{booking.serviceName}, {booking.unit}</td>
                  <td>{booking.memberName}</td>
                  <td>{STATUS_TEXT[booking.status]}{booking.lateCancellation ? ', late' : ''}</td>
                  {canEdit && (
                    <td>
                      {booking.status === 'booked' && (
                        <div className="table-actions">
                          <button className="btn-secondary-sm" aria-label={`${booking.memberName} attended`} disabled={isSaving} onClick={() => { void mark(booking, 'attended'); }}>Attended</button>
                          <button className="btn-secondary-sm" aria-label={`${booking.memberName} missed`} disabled={isSaving} onClick={() => { void mark(booking, 'no-show'); }}>Missed</button>
                          <button
                            className="btn-secondary-sm"
                            aria-label={`Cancel ${booking.memberName}'s booking`}
                            disabled={isSaving}
                            onClick={() => { void run(`${booking.memberName}'s booking was cancelled.`, () => apiService.cancelRecoveryBooking(booking.id)); }}
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
};
