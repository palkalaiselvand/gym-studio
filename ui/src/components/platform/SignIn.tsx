import React, { useState } from 'react';
import { platformService } from '../../services/platformService';
import type { PlatformUser } from '../../types';
import { useAction } from './consoleHooks';
import { ErrorText, PageHeading } from './parts';

interface SignInProps {
  /** Why the visitor is here again, such as an ended session. */
  notice: string;
  onSignedIn: (user: PlatformUser) => void;
}

export const SignIn: React.FC<SignInProps> = ({ notice, onSignedIn }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { isBusy, error, run } = useAction();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => onSignedIn(await platformService.signIn(email, password)));
  };

  return (
    <main className="pc-entry">
      <section className="pc-card">
        <p className="pc-eyebrow">Gym Studio platform</p>
        <PageHeading>Sign in to the console</PageHeading>
        <p>For the platform’s own staff. Studios sign in at their studio’s address.</p>
        {notice && <p className="pc-notice" role="status">{notice}</p>}
        <ErrorText>{error}</ErrorText>
        <form onSubmit={submit}>
          <label>Email address<input type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} required /></label>
          <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} maxLength={128} required /></label>
          <button type="submit" className="pc-button pc-primary" aria-disabled={isBusy}>{isBusy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </section>
    </main>
  );
};
