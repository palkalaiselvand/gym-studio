import React, { useState } from 'react';
import { UserPlus } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { ClassPlan, ClassSubstitution, StudioClass } from '../../../types';
import { byName, comingDates, today, type SectionProps } from './plan';

const STATUS = { open: 'Needs a substitute', assigned: 'Covered', cancelled: 'Cancelled' } as const;

/** Who could stand in for the class's instructor: those who teach its category first. */
function SubstituteOptions({ plan, cls }: { plan: ClassPlan; cls: StudioClass }) {
  const others = byName(plan.instructors).filter((instructor) => instructor.active && instructor.id !== cls.instructorId);
  const teaches = others.filter((instructor) => instructor.specialties.includes(cls.category));
  return (
    <>
      {teaches.map(({ id, name }) => <option key={id} value={id}>{name} (teaches {cls.category})</option>)}
      {others.filter((instructor) => !teaches.includes(instructor)).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </>
  );
}

const RequestRow: React.FC<Omit<SectionProps, 'canEdit'> & { request: ClassSubstitution; canChange: boolean }> = ({ plan, request, canChange, isSaving, run }) => {
  const [substituteId, setSubstituteId] = useState('');
  const cls = plan.classes.find((candidate) => candidate.id === request.classId)!;
  const nameOf = (id: string | null) => plan.instructors.find((instructor) => instructor.id === id)?.name;
  const label = `${cls.name} on ${request.date}`;
  const move = (done: string, status: ClassSubstitution['status'], id?: string) => {
    void run(done, () => apiService.updateSubstitution(request.id, { status, substituteId: id }));
  };

  return (
    <tr>
      <td>{request.date}</td>
      <td>{cls.name}<br /><small>{cls.time}</small></td>
      <td>{nameOf(request.instructorId)}</td>
      <td>{STATUS[request.status]}{request.status === 'assigned' && ` by ${nameOf(request.substituteId)}`}</td>
      <td>
        <details>
          <summary aria-label={`History of ${label}`}>{request.history.length} {request.history.length === 1 ? 'step' : 'steps'}</summary>
          <ul>
            {request.history.map((step) => (
              <li key={`${step.at} ${step.action}`}>
                {step.at.slice(0, 16).replace('T', ' ')} UTC: {step.action}{step.substituteId && ` (${nameOf(step.substituteId)})`} by {step.by}
              </li>
            ))}
          </ul>
        </details>
      </td>
      <td>
        {canChange && (
          <div className="table-actions">
            {request.status === 'open' ? (
              <>
                <select className="form-select" aria-label={`Substitute for ${label}`} value={substituteId} onChange={(event) => setSubstituteId(event.target.value)}>
                  <option value="">Choose…</option>
                  <SubstituteOptions plan={plan} cls={cls} />
                </select>
                <button className="btn-secondary-sm" aria-label={`Assign ${label}`} disabled={isSaving || !substituteId} onClick={() => move(`${label} is covered.`, 'assigned', substituteId)}>Assign</button>
              </>
            ) : (
              <button className="btn-secondary-sm" aria-label={`Reopen ${label}`} disabled={isSaving} onClick={() => move(`${label} needs a substitute again.`, 'open')}>Reopen</button>
            )}
            <button className="btn-secondary-sm" aria-label={`Cancel the request for ${label}`} disabled={isSaving} onClick={() => move(`The request for ${label} was cancelled.`, 'cancelled')}>Cancel request</button>
          </div>
        )}
      </td>
    </tr>
  );
};

export const SubstitutesSection: React.FC<SectionProps> = ({ plan, canEdit, isSaving, run }) => {
  const [classId, setClassId] = useState('');
  const [date, setDate] = useState('');
  const [substituteId, setSubstituteId] = useState('');
  const taught = byName(plan.classes).filter((cls) => cls.instructorId && !cls.cancelledAt);
  const chosen = taught.find((cls) => cls.id === classId);
  const requests = [...plan.substitutions].sort((a, b) => b.date.localeCompare(a.date));

  const request = async (event: React.FormEvent) => {
    event.preventDefault();
    const saved = await run('The substitute request was saved.', () => apiService.requestSubstitute({ classId, date, substituteId: substituteId || undefined }));
    if (saved) {
      setClassId('');
      setDate('');
      setSubstituteId('');
    }
  };

  return (
    <section aria-label="Substitutes">
      <h3>Substitutes</h3>
      <p className="enrollment-muted">Ask for someone else to teach one class on one date. Members see the substitute once one is assigned.</p>
      {canEdit && (
        <form onSubmit={request} aria-label="New substitute request" style={{ maxWidth: '720px', margin: '0.75rem 0 1rem' }}>
          <div className="form-row" style={{ marginBottom: '0.75rem' }}>
            <label className="form-group"><span className="form-label">Class to cover</span>
              <select className="form-select" value={classId} required onChange={(event) => { setClassId(event.target.value); setDate(''); setSubstituteId(''); }}>
                <option value="">Choose…</option>
                {taught.map((cls) => <option key={cls.id} value={cls.id}>{cls.name} ({cls.trainer})</option>)}
              </select>
            </label>
            <label className="form-group"><span className="form-label">Date</span>
              <select className="form-select" value={date} required disabled={!chosen} onChange={(event) => setDate(event.target.value)}>
                <option value="">Choose…</option>
                {chosen && comingDates(chosen, 12).map((coming) => <option key={coming.date} value={coming.date}>{coming.day} {coming.date}</option>)}
              </select>
            </label>
            <label className="form-group"><span className="form-label">Substitute (optional)</span>
              <select className="form-select" value={substituteId} disabled={!chosen} onChange={(event) => setSubstituteId(event.target.value)}>
                <option value="">Decide later</option>
                {chosen && <SubstituteOptions plan={plan} cls={chosen} />}
              </select>
            </label>
          </div>
          <button className="btn-secondary" type="submit" disabled={isSaving}><UserPlus size={16} /><span>Request substitute</span></button>
        </form>
      )}
      {requests.length === 0 ? <p className="enrollment-muted">There are no substitute requests.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Date</th><th>Class</th><th>Instructor</th><th>Status</th><th>History</th><th>Actions</th></tr></thead>
            <tbody>
              {requests.map((item) => (
                <RequestRow
                  key={item.id} plan={plan} request={item} isSaving={isSaving} run={run}
                  canChange={canEdit && item.status !== 'cancelled' && item.date >= today()}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
