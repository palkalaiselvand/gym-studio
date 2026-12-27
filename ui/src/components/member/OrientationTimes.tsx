import React, { useEffect, useState } from 'react';
import { CalendarCheck } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { OrientationRequest, OrientationSlot } from '../../types';
import { LOCALE } from '../../utils/dates';

interface OrientationTimesProps {
  onBooked: (request: OrientationRequest) => void;
  onToast: (title: string, message: string, type: 'success' | 'info' | 'warning' | 'error') => void;
}

const dayText = (date: string): string => new Date(`${date}T12:00:00`).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });

/** The orientation times trainers offer; booking one confirms it at once. Shows nothing while none are on offer. */
export const OrientationTimes: React.FC<OrientationTimesProps> = ({ onBooked, onToast }) => {
  const [slots, setSlots] = useState<OrientationSlot[]>([]);
  const [bookingId, setBookingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiService.getOpenOrientationSlots().then((found) => { if (active) setSlots(found); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const book = async (slot: OrientationSlot) => {
    setBookingId(slot.id);
    try {
      const request = await apiService.bookOrientationSlot(slot.id, '');
      setSlots((current) => current.filter((one) => one.id !== slot.id));
      onBooked(request);
      onToast('Orientation booked', `You're booked with ${slot.trainerName} on ${dayText(slot.date)} at ${slot.time}.`, 'success');
    } catch (error) {
      onToast('Orientation not booked', error instanceof Error ? error.message : 'Please try again.', 'error');
    } finally {
      setBookingId(null);
    }
  };

  if (slots.length === 0) return null;
  return (
    <section aria-labelledby="orientation-times-title" style={{ marginBottom: '1.25rem' }}>
      <h3 id="orientation-times-title" style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.5rem' }}>
        <CalendarCheck size={18} aria-hidden="true" /> Book a time with a trainer
      </h3>
      <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.5rem' }}>
        {slots.map((slot) => (
          <li key={slot.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', padding: '0.6rem 0.75rem', border: '1px solid var(--border-subtle)', borderRadius: '0.6rem' }}>
            <span>
              <strong>{dayText(slot.date)} at {slot.time}</strong> with {slot.trainerName}, {slot.durationMinutes} minutes, {slot.locationName}
              {slot.notes && <span style={{ display: 'block', color: 'var(--text-secondary)' }}>{slot.notes}</span>}
            </span>
            <button type="button" className="btn-secondary-sm" disabled={bookingId !== null} onClick={() => void book(slot)} aria-label={`Book ${dayText(slot.date)} at ${slot.time} with ${slot.trainerName}`}>
              Book
            </button>
          </li>
        ))}
      </ul>
      <p style={{ color: 'var(--text-secondary)' }}>None of these suit you? Ask for another time below.</p>
    </section>
  );
};
