import React, { useState } from 'react';
import { Save } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { ClassCategory, Instructor } from '../../../types';
import { byName, CATEGORIES, toggled, type SectionProps } from './plan';

const InstructorForm: React.FC<Pick<SectionProps, 'isSaving' | 'run'> & { instructor?: Instructor; onClose: () => void }> = ({ instructor, isSaving, run, onClose }) => {
  const [name, setName] = useState(instructor?.name ?? '');
  const [specialties, setSpecialties] = useState<ClassCategory[]>(instructor?.specialties ?? []);
  const title = instructor ? `Edit ${instructor.name}` : 'New instructor';

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const saved = await run(`"${name}" was saved.`, () => instructor
      ? apiService.updateInstructor(instructor.id, { name, specialties, active: instructor.active })
      : apiService.createInstructor({ name, specialties }));
    if (saved) onClose();
  };

  return (
    <form onSubmit={save} className="login-form" style={{ maxWidth: '720px', marginBottom: '1rem' }} aria-label={title}>
      <h4>{title}</h4>
      <label className="form-group"><span className="form-label">Instructor name (members see it)</span>
        {/* The form opens on request, so the keyboard continues in it. */}
        <input className="form-input" value={name} onChange={(event) => setName(event.target.value)} required minLength={2} maxLength={100} autoFocus />
      </label>
      <fieldset className="form-group" style={{ border: 0, padding: 0 }}>
        <legend className="form-label">Teaches</legend>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
          {CATEGORIES.map((category) => (
            <label key={category} className="form-checkbox-label">
              <input type="checkbox" checked={specialties.includes(category)} onChange={() => setSpecialties(toggled(specialties, category))} /> {category}
            </label>
          ))}
        </div>
      </fieldset>
      <div style={{ display: 'flex', gap: '0.75rem' }}>
        <button className="btn-primary" type="submit" disabled={isSaving}><Save size={16} /><span>Save instructor</span></button>
        <button className="btn-secondary" type="button" onClick={onClose}>Close form</button>
      </div>
    </form>
  );
};

export const InstructorsSection: React.FC<SectionProps> = ({ plan, canEdit, isSaving, run }) => {
  // The instructor in the form: 'new', an id, or none.
  const [editing, setEditing] = useState<string | null>(null);
  const edited = plan.instructors.find((instructor) => instructor.id === editing);
  const setActive = ({ id, name, specialties, active }: Instructor) => {
    void run(`"${name}" was updated.`, () => apiService.updateInstructor(id, { name, specialties, active: !active }));
  };

  return (
    <section aria-label="Instructors" style={{ marginBottom: '2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
        <h3>Instructors</h3>
        {canEdit && <button className="btn-secondary-sm" onClick={() => setEditing('new')}>Add an instructor</button>}
      </div>
      {canEdit && (editing === 'new' || edited) && (
        <InstructorForm key={editing} instructor={edited} isSaving={isSaving} run={run} onClose={() => setEditing(null)} />
      )}
      {plan.instructors.length === 0 ? <p className="enrollment-muted">There are no instructors yet.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Name</th><th>Teaches</th><th>Status</th>{canEdit && <th>Actions</th>}</tr></thead>
            <tbody>
              {byName(plan.instructors).map((instructor) => (
                <tr key={instructor.id}>
                  <td>{instructor.name}</td>
                  <td>{instructor.specialties.join(', ') || 'Nothing listed'}</td>
                  <td>{instructor.active ? 'Teaching' : 'Not teaching'}</td>
                  {canEdit && (
                    <td>
                      <div className="table-actions">
                        <button className="btn-secondary-sm" aria-label={`Edit ${instructor.name}`} onClick={() => setEditing(instructor.id)}>Edit</button>
                        <button className="btn-secondary-sm" aria-label={`${instructor.active ? 'Deactivate' : 'Activate'} ${instructor.name}`} disabled={isSaving} onClick={() => setActive(instructor)}>
                          {instructor.active ? 'Deactivate' : 'Activate'}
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
