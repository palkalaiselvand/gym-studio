import React, { useState } from 'react';
import { Save } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { ClassCategory, ClassDetails, ClassIntensity, StudioClass, Weekday } from '../../../types';
import { byName, CATEGORIES, toggled, WEEKDAYS, type SectionProps } from './plan';

const INTENSITIES: readonly ClassIntensity[] = ['Low', 'Medium', 'High', 'Extreme'];

interface ClassFormProps extends Omit<SectionProps, 'canEdit'> {
  /** The class to edit; none creates one. */
  cls?: StudioClass;
  onClose: () => void;
}

export const ClassForm: React.FC<ClassFormProps> = ({ plan, cls, isSaving, run, onClose }) => {
  const [name, setName] = useState(cls?.name ?? '');
  const [category, setCategory] = useState<ClassCategory>(cls?.category ?? 'HIIT');
  const [intensity, setIntensity] = useState<ClassIntensity>(cls?.intensity ?? 'Medium');
  const [days, setDays] = useState((cls?.days ?? []) as Weekday[]);
  const [startTime, setStartTime] = useState(cls?.startTime ?? '');
  const [duration, setDuration] = useState(String(cls?.durationMinutes ?? 60));
  const [capacity, setCapacity] = useState(String(cls?.capacity ?? 12));
  const [locationId, setLocationId] = useState(cls?.locationId ?? plan.locations[0]?.id);
  const [roomId, setRoomId] = useState(cls?.roomId ?? '');
  const [instructorId, setInstructorId] = useState(cls?.instructorId ?? '');

  const rooms = byName(plan.rooms).filter((room) => room.locationId === locationId && (room.active || room.id === cls?.roomId));
  const instructors = byName(plan.instructors).filter((instructor) => instructor.active || instructor.id === cls?.instructorId);
  const taken = cls ? cls.capacity - cls.spotsLeft : 0;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const details: ClassDetails = {
      locationId, name, category, intensity, days, startTime,
      durationMinutes: Number(duration), capacity: Number(capacity), roomId: roomId || null, instructorId: instructorId || null
    };
    const saved = await run(`"${name}" was saved.`, () => cls ? apiService.updateClass(cls.id, details) : apiService.createClass(details));
    if (saved) onClose();
  };

  return (
    <form onSubmit={save} className="login-form" style={{ maxWidth: '720px', marginBottom: '1.5rem' }} aria-label={cls ? `Edit ${cls.name}` : 'New class'}>
      <h4>{cls ? `Edit ${cls.name}` : 'New class'}</h4>
      <div className="form-row">
        <label className="form-group"><span className="form-label">Class name</span>
          {/* The form opens on request, so the keyboard continues in it. */}
          <input className="form-input" value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} autoFocus />
        </label>
        <label className="form-group"><span className="form-label">Capacity{taken > 0 && ` (${taken} taken)`}</span>
          <input className="form-input" type="number" min={Math.max(1, taken)} max={500} value={capacity} onChange={(event) => setCapacity(event.target.value)} required />
        </label>
      </div>
      <div className="form-row">
        <label className="form-group"><span className="form-label">Category</span>
          <select className="form-select" value={category} onChange={(event) => setCategory(event.target.value as ClassCategory)}>
            {CATEGORIES.map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label className="form-group"><span className="form-label">Intensity</span>
          <select className="form-select" value={intensity} onChange={(event) => setIntensity(event.target.value as ClassIntensity)}>
            {INTENSITIES.map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
      </div>
      <fieldset className="form-group" style={{ border: 0, padding: 0 }}>
        <legend className="form-label">Meets every week on (choose at least one day)</legend>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
          {WEEKDAYS.map((day) => (
            <label key={day} className="form-checkbox-label">
              <input type="checkbox" checked={days.includes(day)} onChange={() => setDays(toggled(days, day))} /> {day}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="form-row">
        <label className="form-group"><span className="form-label">Start time</span>
          <input className="form-input" type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} required />
        </label>
        <label className="form-group"><span className="form-label">Duration in minutes</span>
          <input className="form-input" type="number" min={5} max={480} value={duration} onChange={(event) => setDuration(event.target.value)} required />
        </label>
      </div>
      {plan.locations.length > 1 && (
        <label className="form-group"><span className="form-label">Location</span>
          <select className="form-select" value={locationId} onChange={(event) => { setLocationId(event.target.value); setRoomId(''); }}>
            {plan.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
          </select>
        </label>
      )}
      <div className="form-row">
        <label className="form-group"><span className="form-label">Room</span>
          <select className="form-select" value={roomId} onChange={(event) => setRoomId(event.target.value)}>
            <option value="">No room reserved</option>
            {rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
          </select>
        </label>
        <label className="form-group"><span className="form-label">Instructor</span>
          <select className="form-select" value={instructorId} onChange={(event) => setInstructorId(event.target.value)}>
            <option value="">Nobody yet</option>
            {instructors.map((instructor) => <option key={instructor.id} value={instructor.id}>{instructor.name}</option>)}
          </select>
        </label>
      </div>
      <div style={{ display: 'flex', gap: '0.75rem' }}>
        <button className="btn-primary" type="submit" disabled={isSaving || days.length === 0}><Save size={16} /><span>Save class</span></button>
        <button className="btn-secondary" type="button" onClick={onClose}>Close form</button>
      </div>
    </form>
  );
};
