import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { Room } from '../../../types';
import { byName, type SectionProps } from './plan';

/** One room, renamed in place. Mounted again when its saved name changes. */
const RoomRow: React.FC<Pick<SectionProps, 'canEdit' | 'isSaving' | 'run'> & { room: Room; location?: string }> = ({ room, location, canEdit, isSaving, run }) => {
  const [name, setName] = useState(room.name);
  const save = (done: string, active: boolean) => { void run(done, () => apiService.updateRoom(room.id, { name, active })); };
  return (
    <tr>
      <td>{canEdit ? <input className="form-input" aria-label={`Name of ${room.name}`} value={name} maxLength={100} onChange={(event) => setName(event.target.value)} /> : room.name}</td>
      {location && <td>{location}</td>}
      <td>{room.active ? 'In use' : 'Not in use'}</td>
      {canEdit && (
        <td>
          <div className="table-actions">
            <button className="btn-secondary-sm" aria-label={`Rename ${room.name}`} disabled={isSaving || !name.trim() || name === room.name} onClick={() => save(`The room is now called "${name}".`, room.active)}>Rename</button>
            <button className="btn-secondary-sm" aria-label={`${room.active ? 'Stop using' : 'Use'} ${room.name}`} disabled={isSaving} onClick={() => save(`"${name}" was updated.`, !room.active)}>
              {room.active ? 'Stop using' : 'Use again'}
            </button>
          </div>
        </td>
      )}
    </tr>
  );
};

export const RoomsSection: React.FC<SectionProps> = ({ plan, canEdit, isSaving, run }) => {
  const [name, setName] = useState('');
  const [locationId, setLocationId] = useState(plan.locations[0]?.id);
  const several = plan.locations.length > 1;

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await run(`"${name}" was added.`, () => apiService.createRoom({ name, locationId }))) setName('');
  };

  return (
    <section aria-label="Rooms" style={{ marginBottom: '2rem' }}>
      <h3>Rooms and zones</h3>
      <p className="enrollment-muted">Two classes cannot use a room at the same time.</p>
      {canEdit && (
        <form onSubmit={add} aria-label="New room" className="form-row" style={{ alignItems: 'end', maxWidth: '720px', margin: '0.75rem 0 1rem' }}>
          <label className="form-group"><span className="form-label">New room name</span>
            <input className="form-input" value={name} onChange={(event) => setName(event.target.value)} required maxLength={100} />
          </label>
          {several && (
            <label className="form-group"><span className="form-label">Room location</span>
              <select className="form-select" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
                {plan.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
              </select>
            </label>
          )}
          <div className="form-group"><button className="btn-secondary" type="submit" disabled={isSaving}><Plus size={16} /><span>Add room</span></button></div>
        </form>
      )}
      {plan.rooms.length === 0 ? <p className="enrollment-muted">There are no rooms yet.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Room</th>{several && <th>Location</th>}<th>Status</th>{canEdit && <th>Actions</th>}</tr></thead>
            <tbody>
              {byName(plan.rooms).map((room) => (
                <RoomRow
                  key={`${room.id} ${room.name}`} room={room} canEdit={canEdit} isSaving={isSaving} run={run}
                  location={several ? plan.locations.find((location) => location.id === room.locationId)?.name : undefined}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
