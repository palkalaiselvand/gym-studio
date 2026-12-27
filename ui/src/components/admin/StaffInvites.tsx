import React, { useEffect, useState } from 'react';
import { Copy, MailPlus } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { InviteRole, IssuedInvite, PendingInvite } from '../../types';
import { formatDateTime } from '../../utils/dates';

const ROLE_LABELS: Record<InviteRole, string> = {
  admin: 'Administrator (everything in the studio)',
  staff: 'Staff (directory and member operations)',
  'franchise-owner': 'Franchise owner (read-only directory)'
};

const messageOf = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

/** The whole link to share: the API answers with the path on this site. */
const inviteLink = (invite: Pick<IssuedInvite, 'url'>): string => `${window.location.origin}${invite.url}`;

/**
 * Invitations to staff accounts (#26): the invited person opens the link and chooses their own password, so nobody
 * has to pass a password on. A link works once, for 72 hours, and holds a seat until then. `onCountChange` hears
 * how many are open.
 */
export const StaffInvites: React.FC<{ onCountChange: (open: number) => void }> = ({ onCountChange }) => {
  const [invites, setInvites] = useState<PendingInvite[] | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InviteRole>('staff');
  const [issued, setIssued] = useState<IssuedInvite | null>(null);
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let current = true;
    apiService.getInvites()
      .then((loaded) => { if (current) setInvites(loaded); })
      .catch((loadError: unknown) => { if (current) setError(messageOf(loadError, 'Invitations could not be loaded.')); });
    return () => { current = false; };
  }, []);

  useEffect(() => { if (invites) onCountChange(invites.length); }, [invites, onCountChange]);

  const invite = async (event: React.FormEvent) => {
    event.preventDefault();
    setIsSaving(true);
    setError('');
    setCopied('');
    try {
      const created = await apiService.inviteStaff({ email, role });
      setIssued(created);
      setEmail('');
      setInvites((current) => [...(current ?? []), { ...created, createdAt: new Date().toISOString() }]);
    } catch (saveError) {
      setError(messageOf(saveError, 'The invitation could not be created.'));
    } finally {
      setIsSaving(false);
    }
  };

  const withdraw = async (id: string) => {
    setIsSaving(true);
    setError('');
    try {
      await apiService.withdrawInvite(id);
      setInvites((current) => current!.filter((open) => open.id !== id));
      if (issued?.id === id) setIssued(null);
    } catch (saveError) {
      setError(messageOf(saveError, 'The invitation could not be withdrawn.'));
    } finally {
      setIsSaving(false);
    }
  };

  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied('Link copied.');
    } catch {
      setCopied('The browser did not allow copying. Select the link and copy it yourself.');
    }
  };

  return (
    <div style={{ marginBottom: '1.5rem' }}>
      <form onSubmit={invite} className="login-form" style={{ maxWidth: '720px', marginBottom: '1rem' }}>
        <h3>Invite someone</h3>
        <p className="enrollment-muted">They get a link to choose their own password. No email is sent: share the link with them yourself.</p>
        <div className="form-row">
          <label className="form-group"><span className="form-label">Email</span><input className="form-input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} /></label>
          <label className="form-group">
            <span className="form-label">Role</span>
            <select className="form-select" value={role} onChange={(event) => setRole(event.target.value as InviteRole)}>
              {(Object.keys(ROLE_LABELS) as InviteRole[]).map((value) => <option key={value} value={value}>{ROLE_LABELS[value]}</option>)}
            </select>
          </label>
        </div>
        <button className="btn-primary" type="submit" disabled={isSaving}><MailPlus size={16} /><span>Create invitation link</span></button>
      </form>
      {error && <div className="enrollment-error" role="alert">{error}</div>}

      {issued && (
        <div className="glass-panel" role="status" style={{ padding: '1rem', marginBottom: '1rem' }}>
          <p><strong>Invitation link for {issued.email}</strong></p>
          {issued.emailed && <p>We emailed this link to {issued.email}.</p>}
          <p className="enrollment-muted">It is shown only now, works once, and expires {formatDateTime(issued.expiresAt)}. If it is lost, withdraw it and invite again.</p>
          <div className="form-row">
            <input className="form-input" aria-label={`Invitation link for ${issued.email}`} value={inviteLink(issued)} readOnly onFocus={(event) => event.target.select()} />
            <button type="button" className="btn-secondary-sm" onClick={() => { void copy(inviteLink(issued)); }}><Copy size={14} /> Copy</button>
          </div>
          <p>{copied}</p>
        </div>
      )}

      <h3 style={{ marginBottom: '0.75rem' }}>Open invitations</h3>
      {!invites ? <p className="enrollment-muted">{error ? 'The invitation list is not available.' : 'Loading invitations…'}</p> : invites.length === 0 ? (
        <p className="enrollment-muted">No invitation is waiting to be used.</p>
      ) : (
        <div className="table-container">
          <table className="members-table">
            <thead><tr><th>Email</th><th>Role</th><th>Expires</th><th>Actions</th></tr></thead>
            <tbody>
              {invites.map((open) => (
                <tr key={open.id}>
                  <td>{open.email}</td>
                  <td>{open.role}</td>
                  <td>{formatDateTime(open.expiresAt)}</td>
                  <td><button className="btn-secondary-sm" disabled={isSaving} onClick={() => { void withdraw(open.id); }}>Withdraw</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
