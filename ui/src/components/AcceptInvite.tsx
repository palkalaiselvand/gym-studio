import React, { useEffect, useState } from 'react';
import { KeyRound, LoaderCircle, MailCheck } from 'lucide-react';
import { apiService } from '../services/apiService';
import type { AuthenticatedUser, InvitePreview, InviteRole } from '../types';

const ROLE_NAMES: Record<InviteRole, string> = { admin: 'an administrator', staff: 'staff', 'franchise-owner': 'a franchise owner' };

interface AcceptInviteProps {
  token: string;
  onAccepted: (user: AuthenticatedUser) => void;
  onLeave: () => void;
}

/** An invitation link (#25, #26): the invited person chooses a password, and is signed in to the new account. */
export const AcceptInvite: React.FC<AcceptInviteProps> = ({ token, onAccepted, onLeave }) => {
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const [loadError, setLoadError] = useState('');
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let current = true;
    apiService.getInvite(token)
      .then((loaded) => { if (current) setInvite(loaded); })
      .catch((failure: unknown) => { if (current) setLoadError(failure instanceof Error ? failure.message : 'The invitation could not be loaded.'); });
    return () => { current = false; };
  }, [token]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (password !== repeated) {
      setError('The two passwords are not the same.');
      return;
    }
    setError('');
    setIsSubmitting(true);
    try {
      const session = await apiService.acceptInvite(token, password);
      onAccepted(session.user);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The invitation could not be accepted.');
      setIsSubmitting(false);
    }
  };

  if (loadError) {
    return (
      <section className="login-shell glass-panel" role="alert">
        <h1>This link does not work</h1>
        <p className="enrollment-lead">{loadError}</p>
        <p className="enrollment-muted">Ask whoever invited you for a new link. A link works once, for 72 hours.</p>
        <button className="btn-secondary" type="button" onClick={onLeave}>Go to the sign-in page</button>
      </section>
    );
  }
  if (!invite) return <div className="empty-state" role="status"><h3>Opening your invitation…</h3></div>;

  return (
    <section className="login-shell glass-panel">
      <div className="enrollment-success-icon"><MailCheck size={28} /></div>
      <p className="enrollment-eyebrow">{invite.studioName}</p>
      <h1>Join as {ROLE_NAMES[invite.role]}</h1>
      <p className="enrollment-lead">Choose a password for {invite.email}. You will use it with this email address to sign in.</p>
      {error && <div className="enrollment-error" role="alert">{error}</div>}
      <form onSubmit={submit} className="login-form">
        <input type="email" autoComplete="username" value={invite.email} readOnly hidden />
        <label className="form-group"><span className="form-label">Password (12 to 128 characters)</span><input className="form-input" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={12} maxLength={128} required /></label>
        <label className="form-group"><span className="form-label">Type the password again</span><input className="form-input" type="password" autoComplete="new-password" value={repeated} onChange={(event) => setRepeated(event.target.value)} required /></label>
        <button className="btn-primary" type="submit" disabled={isSubmitting}>
          {isSubmitting ? <LoaderCircle size={17} className="enrollment-spinner" /> : <KeyRound size={17} />}
          <span>{isSubmitting ? 'Creating your account…' : 'Create my account'}</span>
        </button>
      </form>
    </section>
  );
};
