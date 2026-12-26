import React, { useState } from 'react';
import { CheckCircle2, Plus } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { MaintenanceScheduleView } from '../../../types';
import type { SectionProps } from './work';

const detailsOf = ({ assetId, title, intervalDays, checklist, nextDueOn }: MaintenanceScheduleView) => ({ assetId, title, intervalDays, checklist, nextDueOn });

/** One schedule: pause or resume it, or work through its checklist and mark it done. */
const ScheduleRow: React.FC<Pick<SectionProps, 'canEdit' | 'isSaving' | 'run'> & { schedule: MaintenanceScheduleView }> = ({ schedule, canEdit, isSaving, run }) => {
  const [checking, setChecking] = useState(false);
  const [ticked, setTicked] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const last = schedule.completions[0];

  const complete = async () => {
    const done = await run(`${schedule.title} was recorded as done.`, () =>
      apiService.completeMaintenanceSchedule(schedule.id, { checkedItems: ticked, notes }));
    if (done) setChecking(false);
  };

  return (
    <li className="glass-panel" style={{ padding: '0.9rem', listStyle: 'none' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
        <div>
          <strong>{schedule.title}</strong> <span className="enrollment-muted">· {schedule.assetTag} · every {schedule.intervalDays} days</span>
          <div className="enrollment-muted">
            {schedule.active ? `Next due ${schedule.nextDueOn}` : 'Paused'}
            {schedule.overdue && <span className="badge badge-warning" style={{ marginLeft: '0.5rem' }}>Overdue</span>}
            {last && ` · Last done ${last.completedOn} by ${last.by}`}
          </div>
        </div>
        {canEdit && (
          <div className="table-actions">
            {schedule.active && !checking && (
              <button className="btn-secondary-sm" disabled={isSaving} onClick={() => { setTicked([]); setNotes(''); setChecking(true); }}>Work through checklist</button>
            )}
            <button
              className="btn-secondary-sm" disabled={isSaving}
              onClick={() => { void run(`${schedule.title} was ${schedule.active ? 'paused' : 'resumed'}.`, () =>
                apiService.updateMaintenanceSchedule(schedule.id, { ...detailsOf(schedule), active: !schedule.active })); }}
            >
              {schedule.active ? 'Pause' : 'Resume'}
            </button>
          </div>
        )}
      </div>
      {checking && (
        <fieldset className="location-choice" style={{ marginTop: '0.75rem', flexDirection: 'column' }}>
          <legend className="form-label">Checklist for {schedule.title}</legend>
          {schedule.checklist.map((step) => (
            <label key={step} className="form-checkbox-label">
              <input type="checkbox" checked={ticked.includes(step)}
                onChange={() => setTicked((current) => (current.includes(step) ? current.filter((other) => other !== step) : [...current, step]))} />
              <span>{step}</span>
            </label>
          ))}
          <label className="form-group"><span className="form-label">Notes</span>
            <input className="form-input" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={1000} />
          </label>
          <div className="table-actions">
            <button className="btn-secondary-sm" disabled={isSaving || ticked.length < schedule.checklist.length} onClick={() => { void complete(); }}>
              <CheckCircle2 size={14} /> Mark done
            </button>
            <button className="btn-secondary-sm" onClick={() => setChecking(false)}>Cancel</button>
          </div>
        </fieldset>
      )}
    </li>
  );
};

/** Preventive maintenance (Epic 1.2): checklists worked through every so many days. */
export const SchedulesSection: React.FC<SectionProps> = ({ work, canEdit, isSaving, run }) => {
  const usable = work.assets.filter((asset) => asset.status !== 'Decommissioned');
  const [assetId, setAssetId] = useState(usable[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [intervalDays, setIntervalDays] = useState(30);
  const [nextDueOn, setNextDueOn] = useState('');
  const [steps, setSteps] = useState('');

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    const checklist = steps.split('\n').map((step) => step.trim()).filter(Boolean);
    if (await run(`${title} was added.`, () => apiService.createMaintenanceSchedule({ assetId, title, intervalDays, nextDueOn, checklist }))) {
      setTitle('');
      setSteps('');
    }
  };

  return (
    <section aria-label="Maintenance schedules" style={{ marginBottom: '2rem' }}>
      <h3>Preventive maintenance</h3>
      {canEdit && usable.length > 0 && (
        <form onSubmit={add} aria-label="New maintenance schedule" className="login-form" style={{ maxWidth: '760px', margin: '0.75rem 0 1rem' }}>
          <div className="form-row">
            <label className="form-group"><span className="form-label">Asset</span>
              <select className="form-select" value={assetId} onChange={(event) => setAssetId(event.target.value)}>
                {usable.map((asset) => <option key={asset.id} value={asset.id}>{asset.tagCode}</option>)}
              </select>
            </label>
            <label className="form-group"><span className="form-label">Title</span>
              <input className="form-input" value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={120} />
            </label>
          </div>
          <div className="form-row">
            <label className="form-group"><span className="form-label">Every (days)</span>
              <input className="form-input" type="number" min={1} max={730} value={intervalDays} onChange={(event) => setIntervalDays(Number(event.target.value))} required />
            </label>
            <label className="form-group"><span className="form-label">First due</span>
              <input className="form-input" type="date" value={nextDueOn} onChange={(event) => setNextDueOn(event.target.value)} required />
            </label>
          </div>
          <label className="form-group"><span className="form-label">Checklist, one step per line</span>
            <textarea className="form-textarea" value={steps} onChange={(event) => setSteps(event.target.value)} required />
          </label>
          <button className="btn-secondary" type="submit" disabled={isSaving}><Plus size={16} /><span>Add schedule</span></button>
        </form>
      )}
      {work.schedules.length === 0 ? <p className="enrollment-muted">There are no maintenance schedules yet.</p> : (
        <ul style={{ display: 'grid', gap: '0.6rem', padding: 0 }}>
          {work.schedules.map((schedule) => (
            <ScheduleRow key={`${schedule.id} ${schedule.nextDueOn} ${schedule.active}`} schedule={schedule} canEdit={canEdit} isSaving={isSaving} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
};
