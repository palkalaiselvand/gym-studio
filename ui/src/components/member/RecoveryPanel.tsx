import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarCheck, Dumbbell, RefreshCw, Snowflake, X } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { MemberOfferings, RecoveryService, RecoverySlot } from '../../types';
import { LOCALE } from '../../utils/dates';

interface RecoveryPanelProps {
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);
/** Today in the browser's own calendar, as YYYY-MM-DD. */
const today = (): string => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};
const dayText = (date: string): string => new Date(`${date}T12:00:00`).toLocaleDateString(LOCALE, { weekday: 'short', month: 'short', day: 'numeric' });

/** Recovery slots to book, the member's bookings, and their personal-training credits and sessions (#72). */
export const RecoveryPanel: React.FC<RecoveryPanelProps> = ({ onToast }) => {
  const [offerings, setOfferings] = useState<MemberOfferings | null>(null);
  const [services, setServices] = useState<RecoveryService[]>([]);
  const [loadError, setLoadError] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [date, setDate] = useState(today);
  const [slots, setSlots] = useState<RecoverySlot[] | null>(null);
  const [slotError, setSlotError] = useState('');
  const [busy, setBusy] = useState(false);
  const open = useRef(true);

  const load = useCallback(() => Promise.all([apiService.getMyOfferings(), apiService.getRecoveryServices()])
    .then(([mine, offered]) => {
      if (!open.current) return;
      setOfferings(mine);
      setServices(offered);
      setServiceId((chosen) => chosen || offered[0]?.id || '');
      setLoadError('');
    })
    .catch((error: unknown) => {
      if (open.current) setLoadError(message(error, 'Your bookings could not be loaded.'));
    }), []);

  const loadSlots = useCallback(() => {
    if (!serviceId) return Promise.resolve();
    return apiService.getRecoverySlots(serviceId, date)
      .then((found) => { if (open.current) { setSlots(found); setSlotError(''); } })
      .catch((error: unknown) => { if (open.current) { setSlots(null); setSlotError(message(error, 'The slots could not be loaded.')); } });
  }, [serviceId, date]);

  useEffect(() => {
    open.current = true;
    void load();
    return () => { open.current = false; };
  }, [load]);

  useEffect(() => { void loadSlots(); }, [loadSlots]);

  const run = async (title: string, done: string, change: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await change();
      onToast(title, done, 'success');
      await Promise.all([load(), loadSlots()]);
    } catch (error) {
      onToast('Nothing changed', message(error, 'The change could not be saved.'), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!offerings) {
    return (
      <div className="glass-panel" style={{ padding: '1.5rem' }}>
        {loadError ? (
          <div className="enrollment-error" role="alert">
            <span>{loadError}</span> <button className="btn-secondary-sm" onClick={() => { void load(); }}><RefreshCw size={14} /> Try again</button>
          </div>
        ) : <p className="enrollment-muted">Loading your bookings…</p>}
      </div>
    );
  }

  const service = services.find((one) => one.id === serviceId);
  const upcoming = offerings.recoveryBookings.filter((booking) => booking.status === 'booked');
  const sessions = offerings.ptSessions.filter((session) => session.status === 'booked');
  return (
    <div style={{ display: 'grid', gap: '1.25rem' }}>
      <section className="glass-panel" aria-label="Book recovery" style={{ padding: '1.5rem' }}>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Snowflake size={20} /> Book recovery</h3>
        {offerings.blockedUntil && (
          <p className="enrollment-error" role="status">
            After missed or late-cancelled bookings, you can book again from {dayText(offerings.blockedUntil)}.
          </p>
        )}
        {services.length === 0 ? <p className="enrollment-muted">No recovery services are on offer right now.</p> : (
          <>
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'end' }}>
              <label className="form-group">
                <span className="form-label">Service</span>
                <select className="form-select" value={serviceId} onChange={(event) => setServiceId(event.target.value)}>
                  {services.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
                </select>
              </label>
              <label className="form-group">
                <span className="form-label">Day</span>
                <input className="form-input" type="date" value={date} min={today()} onChange={(event) => setDate(event.target.value)} />
              </label>
            </div>
            {service?.description && <p className="enrollment-muted">{service.description} · {service.slotMinutes} minutes</p>}
            {slotError && <p className="enrollment-error" role="alert">{slotError}</p>}
            {slots && (slots.length === 0 ? <p className="enrollment-muted">No slots that day.</p> : (
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
                {slots.map((slot) => (
                  <button
                    key={slot.startTime}
                    className="btn-secondary-sm"
                    disabled={busy || slot.free === 0 || offerings.blockedUntil !== null}
                    aria-label={`Book ${slot.startTime}, ${slot.free} free`}
                    onClick={() => { void run('Slot booked', `${service!.name} on ${dayText(date)} at ${slot.startTime}.`, () => apiService.bookRecoverySlot(serviceId, date, slot.startTime)); }}
                  >
                    {slot.startTime} {slot.free === 0 ? '(full)' : `(${slot.free} free)`}
                  </button>
                ))}
              </div>
            ))}
          </>
        )}
      </section>

      <section className="glass-panel" aria-label="Your recovery bookings" style={{ padding: '1.5rem' }}>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><CalendarCheck size={20} /> Your recovery bookings</h3>
        {upcoming.length === 0 ? <p className="enrollment-muted">You have no recovery bookings.</p> : (
          <ul style={{ display: 'grid', gap: '0.5rem', padding: 0, listStyle: 'none' }}>
            {upcoming.map((booking) => (
              <li key={booking.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <span>{booking.serviceName}, {dayText(booking.date)} at {booking.startTime}</span>
                <button
                  className="btn-secondary-sm"
                  disabled={busy}
                  aria-label={`Cancel ${booking.serviceName} at ${booking.startTime}`}
                  onClick={() => { void run('Booking cancelled', `${booking.serviceName} at ${booking.startTime} is cancelled.`, () => apiService.cancelRecoveryBooking(booking.id)); }}
                >
                  <X size={14} /> Cancel
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="enrollment-muted">
          Missed bookings and late cancellations count as strikes. You have {offerings.strikes}.
        </p>
      </section>

      <section className="glass-panel" aria-label="Personal training" style={{ padding: '1.5rem' }}>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Dumbbell size={20} /> Personal training</h3>
        <p style={{ fontSize: '1.5rem', fontWeight: 800, margin: '0.25rem 0' }}>{offerings.ptCredits} {offerings.ptCredits === 1 ? 'credit' : 'credits'}</p>
        {offerings.ptCreditLots.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
            {offerings.ptCreditLots.map((lot) => (
              <li key={lot.expiresOn ?? 'never'}>{lot.credits} {lot.expiresOn ? `to use by ${dayText(lot.expiresOn)}` : 'that do not expire'}</li>
            ))}
          </ul>
        )}
        <h4 style={{ margin: '1rem 0 0.5rem' }}>Your sessions</h4>
        {sessions.length === 0 ? <p className="enrollment-muted">No sessions booked. The front desk books them with you.</p> : (
          <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
            {sessions.map((session) => (
              <li key={session.id}>{dayText(session.date)} at {session.startTime} with {session.instructorName}, {session.durationMinutes} minutes</li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
