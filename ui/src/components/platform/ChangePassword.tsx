import React, { useState } from 'react';
import { platformService } from '../../services/platformService';
import { useAction } from './consoleHooks';
import { ErrorText, PageHeading } from './parts';
import { usePlatform } from './platformContext';

/** Changes the signed-in account's own password. An account with a temporary password sees nothing else until then. */
export const ChangePassword: React.FC = () => {
  const { user, setUser, navigate, notify } = usePlatform();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeated, setRepeated] = useState('');
  const { isBusy, error, setError, run } = useAction();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (next !== repeated) {
      setError('The two new passwords are not the same.');
      return;
    }
    void run(async () => {
      const changed = await platformService.changePassword(current, next);
      // From the temporary-password screen, the address already names the screen to open.
      if (!user.mustChangePassword) navigate('/platform');
      setUser(changed);
      notify('Your password was changed. Your other sessions were signed out.');
    });
  };

  return (
    <section className="pc-card pc-narrow">
      <PageHeading>{user.mustChangePassword ? 'Choose your own password' : 'Change password'}</PageHeading>
      {user.mustChangePassword && <p>You signed in with a temporary password. Replace it to open the console.</p>}
      <ErrorText>{error}</ErrorText>
      <form onSubmit={submit}>
        {/* For password managers: which account this password belongs to. */}
        <input type="email" autoComplete="username" value={user.email} readOnly hidden />
        <label>
          {user.mustChangePassword ? 'Temporary password' : 'Current password'}
          <input type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} maxLength={128} required />
        </label>
        <label>
          New password (12 to 128 characters)
          <input type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} minLength={12} maxLength={128} required />
        </label>
        <label>
          New password again
          <input type="password" autoComplete="new-password" value={repeated} onChange={(event) => setRepeated(event.target.value)} minLength={12} maxLength={128} required />
        </label>
        <button type="submit" className="pc-button pc-primary" aria-disabled={isBusy}>Change password</button>
      </form>
    </section>
  );
};
