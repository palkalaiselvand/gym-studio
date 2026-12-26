import React, { useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import { clock, type SectionProps } from './work';

/** Cleaning rounds (Epic 1.4): areas cleaned every so many minutes, and the cleans of the last day. */
export const CleaningSection: React.FC<SectionProps> = ({ work, canEdit, isSaving, run }) => {
  const [name, setName] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState(90);
  const [locationId, setLocationId] = useState(work.locations[0]?.id);
  const several = work.locations.length > 1;
  const areaName = (id: string) => work.hygiene.areas.find((area) => area.id === id)?.name ?? 'An area';

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await run(`${name} was added to the rounds.`, () => apiService.createHygieneArea({ name, intervalMinutes, locationId }))) setName('');
  };

  return (
    <section aria-label="Cleaning rounds" style={{ marginBottom: '2rem' }}>
      <h3>Cleaning rounds</h3>
      {canEdit && (
        <form onSubmit={add} aria-label="New cleaning area" className="form-row" style={{ alignItems: 'end', maxWidth: '760px', margin: '0.75rem 0 1rem' }}>
          <label className="form-group"><span className="form-label">Area</span>
            <input className="form-input" value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} />
          </label>
          <label className="form-group"><span className="form-label">Every (minutes)</span>
            <input className="form-input" type="number" min={15} max={1440} value={intervalMinutes} onChange={(event) => setIntervalMinutes(Number(event.target.value))} required />
          </label>
          {several && (
            <label className="form-group"><span className="form-label">Area location</span>
              <select className="form-select" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
                {work.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
              </select>
            </label>
          )}
          <div className="form-group"><button className="btn-secondary" type="submit" disabled={isSaving}><Plus size={16} /><span>Add area</span></button></div>
        </form>
      )}
      {work.hygiene.areas.length === 0 ? <p className="enrollment-muted">No areas are on the cleaning rounds yet.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Area</th><th>Every</th><th>Last cleaned</th><th>Due</th>{canEdit && <th>Actions</th>}</tr></thead>
            <tbody>
              {work.hygiene.areas.map((area) => (
                <tr key={area.id}>
                  <td>{area.name}</td>
                  <td>{area.intervalMinutes} min</td>
                  <td>{area.lastCleanedAt ? clock(area.lastCleanedAt) : 'Not yet'}</td>
                  <td>{!area.active ? 'Not on the rounds' : area.overdue ? <span className="badge badge-warning">Due now</span> : clock(area.dueAt)}</td>
                  {canEdit && (
                    <td>
                      <div className="table-actions">
                        {area.active && (
                          <button className="btn-secondary-sm" aria-label={`Log a clean of ${area.name}`} disabled={isSaving}
                            onClick={() => { void run(`The clean of ${area.name} was logged.`, () => apiService.logHygieneClean({ areaId: area.id })); }}>
                            <Sparkles size={14} /> Cleaned
                          </button>
                        )}
                        <button className="btn-secondary-sm" aria-label={`${area.active ? 'Take' : 'Put'} ${area.name} ${area.active ? 'off' : 'on'} the rounds`} disabled={isSaving}
                          onClick={() => { void run(`${area.name} was updated.`, () =>
                            apiService.updateHygieneArea(area.id, { name: area.name, intervalMinutes: area.intervalMinutes, active: !area.active })); }}>
                          {area.active ? 'Take off rounds' : 'Put back on rounds'}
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
      <h4 style={{ margin: '1rem 0 0.5rem' }}>Cleans in the last day</h4>
      {work.hygiene.recent.length === 0 ? <p className="enrollment-muted">No cleans were logged in the last day.</p> : (
        <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
          {work.hygiene.recent.map((log) => (
            <li key={log.id}>{areaName(log.areaId)}, {clock(log.at)}, by {log.by}{log.notes && `: ${log.notes}`}</li>
          ))}
        </ul>
      )}
    </section>
  );
};
