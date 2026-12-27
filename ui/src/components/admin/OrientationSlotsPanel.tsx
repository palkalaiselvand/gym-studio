import React, { useEffect, useState } from 'react';
import { CalendarPlus, Trash2 } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { OrientationSlot, StudioLocation } from '../../types';
import { LOCALE } from '../../utils/dates';

interface OrientationSlotsPanelProps {
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

const message = (error: unknown): string => error instanceof Error ? error.message : 'Please try again.';
const dayText = (date: string): string => new Date(`${date}T12:00:00`).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const EMPTY = { date: '', time: '', durationMinutes: '45', trainerName: '', locationId: '', notes: '' };

/** Orientation times trainers offer (staff). Members book them in their portal; each booking is confirmed at once. */
export const OrientationSlotsPanel: React.FC<OrientationSlotsPanelProps> = ({ onToast }) => {
  const [slots, setSlots] = useState<OrientationSlot[] | null>(null);
  const [locations, setLocations] = useState<StudioLocation[]>([]);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let active = true;
    apiService.getOrientationSlots().then(
      (found) => { if (active) setSlots(found); },
      (error: unknown) => { if (active) setLoadError(message(error)); }
    );
    apiService.getLocations().then((found) => { if (active) setLocations(found); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const set = (field: keyof typeof EMPTY) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((current) => ({ ...current, [field]: event.target.value }));

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    try {
      const slot = await apiService.addOrientationSlot({
        date: form.date, time: form.time, durationMinutes: Number(form.durationMinutes), trainerName: form.trainerName, notes: form.notes,
        ...(form.locationId ? { locationId: form.locationId } : {})
      });
      setSlots((current) => [...current!, slot].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)));
      setForm(EMPTY);
      onToast('Orientation time added', `Members can now book ${dayText(slot.date)} at ${slot.time} with ${slot.trainerName}.`, 'success');
    } catch (error) {
      onToast('Orientation time not added', message(error), 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const withdraw = async (slot: OrientationSlot) => {
    try {
      await apiService.withdrawOrientationSlot(slot.id);
      setSlots((current) => current!.filter((one) => one.id !== slot.id));
      onToast('Orientation time withdrawn', slot.booking ? `${slot.booking.memberName}'s booking was declined.` : 'Members can no longer book it.', 'success');
    } catch (error) {
      onToast('Orientation time not withdrawn', message(error), 'error');
    }
  };

  return (
    <section aria-labelledby="orientation-slots-title" style={{ marginTop: '1.5rem' }}>
      <h3 id="orientation-slots-title" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><CalendarPlus size={18} aria-hidden="true" /> Orientation times to book</h3>
      <p style={{ color: 'var(--text-secondary)' }}>Offer times with a trainer. A member who books one is confirmed at once, and the time leaves the list members see.</p>
      <form onSubmit={(event) => void add(event)} aria-label="Offer an orientation time" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
        <label><span className="form-label">Date</span><input className="form-input" type="date" required value={form.date} onChange={set('date')} /></label>
        <label><span className="form-label">Time</span><input className="form-input" type="time" required value={form.time} onChange={set('time')} /></label>
        <label><span className="form-label">Minutes</span><input className="form-input" type="number" min={15} max={180} required value={form.durationMinutes} onChange={set('durationMinutes')} /></label>
        <label><span className="form-label">Trainer</span><input className="form-input" required maxLength={100} value={form.trainerName} onChange={set('trainerName')} placeholder="e.g. Asha Rao" /></label>
        {locations.length > 1 && (
          <label>
            <span className="form-label">Location</span>
            <select className="form-input" value={form.locationId} onChange={set('locationId')}>
              <option value="">Main location</option>
              {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </label>
        )}
        <label><span className="form-label">Note for members (optional)</span><input className="form-input" maxLength={300} value={form.notes} onChange={set('notes')} /></label>
        <div style={{ alignSelf: 'end' }}><button className="btn-primary" type="submit" disabled={isSaving}>Add time</button></div>
      </form>
      {loadError ? <p className="enrollment-error">The orientation times could not be loaded. {loadError}</p>
        : !slots ? <p style={{ color: 'var(--text-muted)' }}>Loading orientation times…</p>
          : slots.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No orientation times are on offer.</p>
            : (
              <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.5rem' }}>
                {slots.map((slot) => (
                  <li key={slot.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', padding: '0.6rem 0.75rem', border: '1px solid var(--border-subtle)', borderRadius: '0.6rem' }}>
                    <span>
                      <strong>{dayText(slot.date)} at {slot.time}</strong> with {slot.trainerName}, {slot.durationMinutes} minutes, {slot.locationName}
                      <span style={{ display: 'block', color: 'var(--text-secondary)' }}>{slot.booking ? `Booked by ${slot.booking.memberName}` : 'Open'}</span>
                    </span>
                    <button type="button" className="btn-secondary-sm" onClick={() => void withdraw(slot)} aria-label={`Withdraw ${dayText(slot.date)} at ${slot.time} with ${slot.trainerName}`}>
                      <Trash2 size={14} /> Withdraw
                    </button>
                  </li>
                ))}
              </ul>
            )}
    </section>
  );
};
