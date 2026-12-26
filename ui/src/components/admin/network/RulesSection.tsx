import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { apiService } from '../../../services/apiService';
import type { RoamingRule, RoamingTerms } from '../../../types';
import { TermsFields } from './TermsFields';
import { OPEN_TERMS, termsOf, termsText, type SectionProps } from './shared';

/** Roaming rules between the studio's locations, and members' home locations (#75). */
export const RulesSection: React.FC<SectionProps> = ({ data, members, isAdmin, canEdit, isSaving, run }) => {
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [terms, setTerms] = useState<RoamingTerms>(OPEN_TERMS);
  const [editing, setEditing] = useState<RoamingRule | null>(null);
  const [memberId, setMemberId] = useState('');
  const [homeId, setHomeId] = useState('');
  const nameOf = (id: string) => data.locations.find((location) => location.id === id)?.name ?? 'Another location';
  const reset = () => { setEditing(null); setTerms(OPEN_TERMS); };
  const from = fromId || data.locations[0]?.id || '';
  const to = toId || data.locations[1]?.id || '';
  const home = homeId || data.locations[0]?.id || '';

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const change = editing === null
      ? () => apiService.createRoamingRule({ ...terms, fromLocationId: from, toLocationId: to })
      : () => apiService.updateRoamingRule(editing.id, terms);
    if (await run(editing === null ? `Members of ${nameOf(from)} visiting ${nameOf(to)} now follow the rule.` : 'The rule was saved.', change)) reset();
  };

  const saveHome = async (event: React.FormEvent) => {
    event.preventDefault();
    const member = members.find((one) => one.id === memberId)!;
    if (await run(`${member.name}'s home is now ${nameOf(home)}.`, () => apiService.setHomeLocation(memberId, home))) setMemberId('');
  };

  if (data.locations.length < 2) {
    return (
      <>
        <h3 style={{ marginTop: '1.5rem' }}>Roaming between locations</h3>
        <p className="enrollment-muted">With a second location, members can visit it with their pass, and you can set rules for those visits here.</p>
      </>
    );
  }

  return (
    <>
      <h3 style={{ marginTop: '1.5rem' }}>Roaming between locations</h3>
      <p className="enrollment-muted">Without a rule, members visit every location freely. A rule limits visits from one home location to another.</p>
      {data.rules.length === 0 ? <p className="enrollment-muted">There are no rules yet.</p> : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Members of</th><th>Visiting</th><th>Terms</th><th>Status</th>{isAdmin && <th>Actions</th>}</tr></thead>
            <tbody>
              {data.rules.map((rule) => (
                <tr key={rule.id}>
                  <td>{nameOf(rule.fromLocationId)}</td>
                  <td>{nameOf(rule.toLocationId)}</td>
                  <td>{termsText(rule)}</td>
                  <td>{rule.active ? 'In use' : 'Paused'}</td>
                  {isAdmin && (
                    <td>
                      <div className="table-actions">
                        <button className="btn-secondary-sm" aria-label={`Edit the rule from ${nameOf(rule.fromLocationId)} to ${nameOf(rule.toLocationId)}`}
                          onClick={() => { setEditing(rule); setTerms(termsOf(rule)); }}>Edit</button>
                        <button className="btn-secondary-sm" disabled={isSaving}
                          aria-label={`${rule.active ? 'Pause' : 'Use'} the rule from ${nameOf(rule.fromLocationId)} to ${nameOf(rule.toLocationId)}`}
                          onClick={() => { void run(`The rule was ${rule.active ? 'paused' : 'put back in use'}.`, () => apiService.updateRoamingRule(rule.id, { ...termsOf(rule), active: !rule.active })); }}>
                          {rule.active ? 'Pause' : 'Use again'}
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
      {isAdmin && (
        <form onSubmit={save} aria-label={editing ? 'Edit roaming rule' : 'New roaming rule'} className="login-form" style={{ maxWidth: '760px', margin: '0.75rem 0 1rem' }}>
          {editing ? <p>Rule for members of {nameOf(editing.fromLocationId)} visiting {nameOf(editing.toLocationId)}</p> : (
            <div className="form-row">
              <label className="form-group"><span className="form-label">Members of</span>
                <select className="form-select" value={from} onChange={(event) => setFromId(event.target.value)}>
                  {data.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
                </select>
              </label>
              <label className="form-group"><span className="form-label">Visiting</span>
                <select className="form-select" value={to} onChange={(event) => setToId(event.target.value)}>
                  {data.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
                </select>
              </label>
            </div>
          )}
          <TermsFields terms={terms} onChange={setTerms} />
          <div className="table-actions">
            <button className="btn-secondary" type="submit" disabled={isSaving}><Plus size={16} /><span>{editing ? 'Save rule' : 'Add rule'}</span></button>
            {editing && <button className="btn-secondary-sm" type="button" onClick={reset}>Stop editing</button>}
          </div>
        </form>
      )}
      {canEdit && (
        <form onSubmit={saveHome} aria-label="Home location" className="form-row" style={{ alignItems: 'end', maxWidth: '760px' }}>
          <label className="form-group"><span className="form-label">Member</span>
            <select className="form-select" value={memberId} onChange={(event) => setMemberId(event.target.value)} required>
              <option value="">Choose a member</option>
              {members.map((member) => <option key={member.id} value={member.id}>{member.name} ({member.id})</option>)}
            </select>
          </label>
          <label className="form-group"><span className="form-label">Home location</span>
            <select className="form-select" value={home} onChange={(event) => setHomeId(event.target.value)}>
              {data.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </label>
          <div className="form-group"><button className="btn-secondary" type="submit" disabled={isSaving}><span>Set home</span></button></div>
        </form>
      )}
    </>
  );
};
