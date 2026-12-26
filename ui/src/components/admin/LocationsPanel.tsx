import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Edit2, MapPin, Plus } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { StudioLocation, TenantPlanSummary } from '../../types';
import { DEFAULT_TIME_ZONE, timeZones } from '../../utils/timeZones';

type LocationFields = Omit<StudioLocation, 'id' | 'isMain' | 'createdAt'>;

const NEW_LOCATION: LocationFields = {
  name: '', timezone: DEFAULT_TIME_ZONE, address: '', cityStateZip: '', phone: '', email: '',
  hours: { weekdays: '', saturday: '', sunday: '' }
};

const TEXT_FIELDS = [
  { key: 'address', label: 'Address' },
  { key: 'cityStateZip', label: 'City, state, and postal code' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' }
] as const;

const HOURS = [
  { key: 'weekdays', label: 'Weekday hours' },
  { key: 'saturday', label: 'Saturday hours' },
  { key: 'sunday', label: 'Sunday hours' }
] as const;

interface LocationFormProps {
  /** The location to edit; undefined adds one. */
  location?: StudioLocation;
  onSaved: (location: StudioLocation) => void;
  onCancel: () => void;
}

const LocationForm: React.FC<LocationFormProps> = ({ location, onSaved, onCancel }) => {
  const [fields, setFields] = useState<LocationFields>(() => {
    const { name, timezone, address, cityStateZip, phone, email, hours } = location ?? NEW_LOCATION;
    return { name, timezone, address, cityStateZip, phone, email, hours };
  });
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    setError('');
    try {
      onSaved(location ? await apiService.updateLocation(location.id, fields) : await apiService.createLocation(fields));
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The location could not be saved.');
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="login-form" style={{ maxWidth: '720px', marginBottom: '1.5rem' }}>
      <h3>{location ? `Edit ${location.name}` : 'Add a location'}</h3>
      {location?.isMain && <p className="enrollment-muted">This is your main location. Its address, contact details, and hours are also what members see on the studio page.</p>}
      {error && <div className="enrollment-error" role="alert">{error}</div>}
      <div className="form-row">
        <label className="form-group">
          <span className="form-label">Name</span>
          {/* The form opens on a button press, so the keyboard goes on from its first field. */}
          <input className="form-input" autoFocus value={fields.name} onChange={(event) => setFields({ ...fields, name: event.target.value })} minLength={2} maxLength={100} required />
        </label>
        <label className="form-group">
          <span className="form-label">Time zone</span>
          <select className="form-select" value={fields.timezone} onChange={(event) => setFields({ ...fields, timezone: event.target.value })}>
            {timeZones(fields.timezone).map((zone) => <option key={zone} value={zone}>{zone.replaceAll('_', ' ')}</option>)}
          </select>
        </label>
        {TEXT_FIELDS.map(({ key, label }) => (
          <label className="form-group" key={key}>
            <span className="form-label">{label}</span>
            <input
              className="form-input" type={key === 'email' ? 'email' : 'text'} maxLength={key === 'email' ? 254 : 300}
              value={fields[key]} onChange={(event) => setFields({ ...fields, [key]: event.target.value })}
            />
          </label>
        ))}
        {HOURS.map(({ key, label }) => (
          <label className="form-group" key={key}>
            <span className="form-label">{label}</span>
            <input
              className="form-input" maxLength={300} value={fields.hours[key]}
              onChange={(event) => setFields({ ...fields, hours: { ...fields.hours, [key]: event.target.value } })}
            />
          </label>
        ))}
      </div>
      <div style={{ display: 'flex', gap: '0.75rem' }}>
        <button className="btn-primary" type="submit" disabled={isSaving}>{location ? 'Save location' : 'Add location'}</button>
        <button className="btn-secondary" type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
};

interface LocationsPanelProps {
  onBack: () => void;
}

/** The studio's sites (#24): the administrator adds and edits them, up to the plan's limit. */
export const LocationsPanel: React.FC<LocationsPanelProps> = ({ onBack }) => {
  const [locations, setLocations] = useState<StudioLocation[] | null>(null);
  const [plan, setPlan] = useState<TenantPlanSummary | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  /** The id of the location being edited, or "new". */
  const [open, setOpen] = useState<string | null>(null);
  const [saved, setSaved] = useState('');
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let current = true;
    Promise.all([apiService.getLocations(), apiService.getPlanSummary()])
      .then(([loadedLocations, loadedPlan]) => {
        if (!current) return;
        setLocations(loadedLocations);
        setPlan(loadedPlan);
      })
      .catch((loadError: unknown) => {
        if (current) setError(loadError instanceof Error ? loadError.message : 'Please try again.');
      });
    return () => { current = false; };
  }, [attempt]);

  const show = (location: string) => {
    setOpen(location);
    setSaved('');
  };

  /** The form takes the focus with it, so the heading gets it. */
  const closeForm = (message: string) => {
    setOpen(null);
    setSaved(message);
    title.current!.focus();
  };

  return (
    <section className="glass-panel" aria-labelledby="locations-title" style={{ padding: '1.5rem', marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
        <h2 id="locations-title" ref={title} tabIndex={-1} style={{ outline: 'none', display: 'flex', alignItems: 'center', gap: '0.5rem' }}><MapPin size={20} aria-hidden="true" /> Locations</h2>
        <button className="btn-secondary-sm" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" /> Back to directory</button>
      </div>
      <p role="status">{saved}</p>
      {error ? (
        <div role="alert">
          <p style={{ marginBottom: '0.75rem' }}>The locations could not be loaded. {error}</p>
          <button className="btn-secondary" onClick={() => { setError(''); setAttempt(attempt + 1); }}>Try again</button>
        </div>
      ) : !locations || !plan ? <p className="enrollment-muted">Loading locations…</p> : (
        <>
          <p style={{ marginBottom: '1rem' }}>
            <strong>{locations.length} of {plan.limits.maxLocations} locations used.</strong>
            {locations.length >= plan.limits.maxLocations && <span className="enrollment-muted"> Contact your provider to add more.</span>}
          </p>
          {open && (
            <LocationForm
              key={open}
              location={locations.find(({ id }) => id === open)}
              onCancel={() => closeForm('')}
              onSaved={(location) => {
                const isNew = open === 'new';
                setLocations(isNew ? [...locations, location] : locations.map((item) => item.id === location.id ? location : item));
                closeForm(`${location.name} was ${isNew ? 'added' : 'saved'}.`);
              }}
            />
          )}
          {!open && locations.length < plan.limits.maxLocations && (
            <button className="btn-primary" style={{ marginBottom: '1rem' }} onClick={() => show('new')}><Plus size={16} aria-hidden="true" /><span>Add a location</span></button>
          )}
          <div className="table-container">
            <table className="members-table">
              <thead><tr><th>Location</th><th>Address</th><th>Contact</th><th>Time zone</th><th>Actions</th></tr></thead>
              <tbody>
                {locations.map((location) => (
                  <tr key={location.id}>
                    <td>{location.name} {location.isMain && <span className="badge badge-info">Main</span>}</td>
                    <td>{[location.address, location.cityStateZip].filter(Boolean).join(', ') || 'Not set'}</td>
                    <td>{[location.phone, location.email].filter(Boolean).join(', ') || 'Not set'}</td>
                    <td>{location.timezone}</td>
                    <td><button className="btn-secondary-sm" aria-label={`Edit ${location.name}`} onClick={() => show(location.id)}><Edit2 size={14} aria-hidden="true" /> Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
};
