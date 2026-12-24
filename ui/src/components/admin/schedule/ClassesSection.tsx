import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { StudioClass } from '../../../types';
import { ClassForm } from './ClassForm';
import { byName, type SectionProps } from './plan';

export const ClassesSection: React.FC<SectionProps> = ({ plan, canEdit, isSaving, run }) => {
  // The class in the form: 'new', an id, or none.
  const [editing, setEditing] = useState<string | null>(null);
  const edited = plan.classes.find((cls) => cls.id === editing);
  const locationName = (id: string | undefined) => plan.locations.find((location) => location.id === id)?.name;

  const setStatus = (cls: StudioClass) => {
    if (cls.cancelledAt) {
      void run(`"${cls.name}" is back on the schedule.`, () => apiService.setClassStatus(cls.id, 'active'));
      return;
    }
    const taken = cls.capacity - cls.spotsLeft;
    if (window.confirm(`Cancel "${cls.name}"? Members can no longer book it. Its bookings (${taken} spots taken) and waitlist are kept, and you can restore the class.`)) {
      void run(`"${cls.name}" was cancelled.`, () => apiService.setClassStatus(cls.id, 'cancelled'));
    }
  };

  return (
    <section aria-label="Classes" style={{ marginBottom: '2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
        <h3>Weekly classes</h3>
        {canEdit && <button className="btn-secondary-sm" onClick={() => setEditing('new')}><Plus size={14} /> Add a class</button>}
      </div>
      {canEdit && (editing === 'new' || edited) && (
        <ClassForm key={editing} plan={plan} cls={edited} isSaving={isSaving} run={run} onClose={() => setEditing(null)} />
      )}
      {plan.classes.length === 0 ? <p className="enrollment-muted">There are no classes yet.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead>
              <tr><th>Class</th><th>When</th><th>Instructor</th><th>Room</th><th>Spots</th><th>Status</th>{canEdit && <th>Actions</th>}</tr>
            </thead>
            <tbody>
              {byName(plan.classes).map((cls) => (
                <tr key={cls.id}>
                  <td>{cls.name}<br /><small className="enrollment-muted">{cls.category}, {cls.intensity.toLowerCase()} intensity</small></td>
                  <td>{cls.days.join(', ')}<br />{cls.time}{!cls.startTime && <><br /><small>Set its start time to check for clashes</small></>}</td>
                  <td>{cls.trainer}</td>
                  <td>
                    {cls.room}{plan.locations.length > 1 && <> ({locationName(cls.locationId)})</>}
                    {!cls.roomId && <><br /><small>No room reserved</small></>}
                  </td>
                  <td>{cls.capacity - cls.spotsLeft} of {cls.capacity} taken</td>
                  <td>{cls.cancelledAt ? 'Cancelled' : 'Active'}</td>
                  {canEdit && (
                    <td>
                      <div className="table-actions">
                        <button className="btn-secondary-sm" aria-label={`Edit ${cls.name}`} onClick={() => setEditing(cls.id)}>Edit</button>
                        <button className="btn-secondary-sm" aria-label={`${cls.cancelledAt ? 'Restore' : 'Cancel'} ${cls.name}`} disabled={isSaving} onClick={() => setStatus(cls)}>
                          {cls.cancelledAt ? 'Restore' : 'Cancel'}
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
    </section>
  );
};
