import React, { useState } from 'react';
import { Dumbbell, Plus } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { MemberOfferings, PtSessionView } from '../../../types';
import { dayText, STATUS_TEXT, today, type SectionProps } from './shared';

const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/** A member's personal-training credits, a package to add, sessions to book, and the sessions ahead (#72). */
export const TrainingSection: React.FC<SectionProps> = ({ data, members, canEdit, isSaving, run }) => {
  const [memberId, setMemberId] = useState('');
  const [mine, setMine] = useState<MemberOfferings | null>(null);
  const [lookupError, setLookupError] = useState('');
  const [credits, setCredits] = useState(10);
  const [expiresInDays, setExpiresInDays] = useState<number | null>(90);
  const [note, setNote] = useState('');
  const activeInstructors = data.instructors.filter((instructor) => instructor.active);
  const [instructorId, setInstructorId] = useState('');
  const [date, setDate] = useState(today);
  const [startTime, setStartTime] = useState('09:00');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const chosen = members.find((member) => member.id === memberId);

  const lookUp = async (id: string) => {
    setMemberId(id);
    setMine(null);
    setLookupError('');
    if (!id) return;
    try {
      setMine(await apiService.getMemberOfferings(id));
    } catch (error) {
      setLookupError(message(error, 'That member\'s credits could not be loaded.'));
    }
  };

  const grant = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await run(`${credits} credits were added for ${chosen!.name}.`, async () => setMine(await apiService.grantPtCredits({ memberId, credits, expiresInDays, note })))) setNote('');
  };

  const book = async (event: React.FormEvent) => {
    event.preventDefault();
    // Booking is off while no instructor is teaching, so the first one is there.
    const instructor = instructorId || activeInstructors[0]!.id;
    if (await run(`${chosen!.name}'s session on ${dayText(date)} at ${startTime} is booked.`, () =>
      apiService.bookPtSession({ memberId, instructorId: instructor, date, startTime, durationMinutes }))) await lookUp(memberId);
  };

  const mark = (session: PtSessionView, status: 'attended' | 'no-show') =>
    run(`${session.memberName} was marked ${status === 'attended' ? 'attended' : 'missed'}.`, () => apiService.markPtSession(session.id, status));

  return (
    <>
      <h3 style={{ marginTop: '1.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Dumbbell size={18} /> Personal training</h3>
      <label className="form-group" style={{ maxWidth: '420px' }}><span className="form-label">Member</span>
        <select className="form-select" value={memberId} onChange={(event) => { void lookUp(event.target.value); }}>
          <option value="">Choose a member</option>
          {members.map((member) => <option key={member.id} value={member.id}>{member.name} ({member.id})</option>)}
        </select>
      </label>
      {lookupError && <p className="enrollment-error" role="alert">{lookupError}</p>}
      {mine && chosen && (
        <div role="status" style={{ margin: '0.5rem 0 1rem' }}>
          <p><strong>{chosen.name}</strong> has {mine.ptCredits} {mine.ptCredits === 1 ? 'credit' : 'credits'}
            {mine.ptCreditLots.length > 0 && ` (${mine.ptCreditLots.map((lot) => `${lot.credits} ${lot.expiresOn ? `to use by ${dayText(lot.expiresOn)}` : 'that do not expire'}`).join(', ')})`}.
          </p>
          <p className="enrollment-muted">
            {mine.strikes} {mine.strikes === 1 ? 'strike' : 'strikes'} for missed or late-cancelled bookings{mine.blockedUntil ? `; cannot book recovery until ${dayText(mine.blockedUntil)}` : ''}.
          </p>
        </div>
      )}
      {canEdit && mine && (
        <div className="form-row" style={{ alignItems: 'start' }}>
          <form onSubmit={grant} aria-label="Add credits" className="login-form" style={{ flex: 1, minWidth: '260px' }}>
            <h4>Add a package paid at the desk</h4>
            <label className="form-group"><span className="form-label">Credits</span>
              <input className="form-input" type="number" min={1} max={200} value={credits} onChange={(event) => setCredits(Number(event.target.value))} required />
            </label>
            <label className="form-group"><span className="form-label">Use within (days, empty to never expire)</span>
              <input className="form-input" type="number" min={1} max={730} value={expiresInDays ?? ''}
                onChange={(event) => setExpiresInDays(event.target.value === '' ? null : Number(event.target.value))} />
            </label>
            <label className="form-group"><span className="form-label">Note</span>
              <input className="form-input" value={note} onChange={(event) => setNote(event.target.value)} required maxLength={200} placeholder="10-session pack, receipt 1042" />
            </label>
            <button className="btn-secondary" type="submit" disabled={isSaving}><Plus size={16} /><span>Add credits</span></button>
          </form>
          <form onSubmit={book} aria-label="Book a session" className="login-form" style={{ flex: 1, minWidth: '260px' }}>
            <h4>Book a session</h4>
            <label className="form-group"><span className="form-label">Instructor</span>
              <select className="form-select" value={instructorId || activeInstructors[0]?.id || ''} onChange={(event) => setInstructorId(event.target.value)}>
                {activeInstructors.map((instructor) => <option key={instructor.id} value={instructor.id}>{instructor.name}</option>)}
              </select>
            </label>
            <div className="form-row">
              <label className="form-group"><span className="form-label">Day</span>
                <input className="form-input" type="date" value={date} min={today()} onChange={(event) => setDate(event.target.value)} required />
              </label>
              <label className="form-group"><span className="form-label">Time</span>
                <input className="form-input" type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} required />
              </label>
            </div>
            <label className="form-group"><span className="form-label">Minutes</span>
              <input className="form-input" type="number" min={15} max={180} step={15} value={durationMinutes} onChange={(event) => setDurationMinutes(Number(event.target.value))} required />
            </label>
            <button className="btn-secondary" type="submit" disabled={isSaving || mine.ptCredits === 0 || activeInstructors.length === 0}><Plus size={16} /><span>Book with a credit</span></button>
          </form>
        </div>
      )}

      <h4 style={{ marginTop: '1rem' }}>Sessions ahead</h4>
      {data.sessions.length === 0 ? <p className="enrollment-muted">No sessions are booked.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>When</th><th>Member</th><th>Instructor</th><th>Status</th>{canEdit && <th>Actions</th>}</tr></thead>
            <tbody>
              {data.sessions.map((session) => (
                <tr key={session.id}>
                  <td>{dayText(session.date)} at {session.startTime}, {session.durationMinutes} min</td>
                  <td>{session.memberName}</td>
                  <td>{session.instructorName}</td>
                  <td>{STATUS_TEXT[session.status]}{session.lateCancellation ? ', late' : ''}</td>
                  {canEdit && (
                    <td>
                      {session.status === 'booked' && (
                        <div className="table-actions">
                          <button className="btn-secondary-sm" aria-label={`${session.memberName} attended the session`} disabled={isSaving} onClick={() => { void mark(session, 'attended'); }}>Attended</button>
                          <button className="btn-secondary-sm" aria-label={`${session.memberName} missed the session`} disabled={isSaving} onClick={() => { void mark(session, 'no-show'); }}>Missed</button>
                          <button
                            className="btn-secondary-sm"
                            aria-label={`Cancel ${session.memberName}'s session`}
                            disabled={isSaving}
                            onClick={() => { void run(`${session.memberName}'s session was cancelled.`, () => apiService.cancelPtSession(session.id)); }}
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
};
