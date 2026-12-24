// The vendor's platform console at /platform (#20): its own accounts, session, and look, apart from every studio.
// Root loads it on demand. To add a screen, add it to sections.ts; to add something to a tenant's page, see
// tenantPanels.ts.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { platformService } from '../../services/platformService';
import type { PlatformUser } from '../../types';
import { ChangePassword } from './ChangePassword';
import { ConsoleShell } from './ConsoleShell';
import { useAction, useLoad } from './consoleHooks';
import { ErrorText, LoadState } from './parts';
import { PlatformContext } from './platformContext';
import { SignIn } from './SignIn';
import './platform.css';

const readAddress = (): string => window.location.pathname + window.location.search;
/** Wrapped, because "nobody is signed in" is an answer too. */
const loadSession = async () => ({ user: await platformService.getCurrentUser() });

export const PlatformApp: React.FC = () => {
  const session = useLoad(loadSession);
  const { setData: setSession } = session;
  const [address, setAddress] = useState(readAddress);
  const [message, setMessage] = useState('');
  const [signInNotice, setSignInNotice] = useState('');
  const signOut = useAction();

  useEffect(() => {
    const follow = () => {
      setMessage('');
      setAddress(readAddress());
    };
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, []);

  const navigate = useCallback((to: string) => {
    window.history.pushState(null, '', to);
    setMessage('');
    setAddress(readAddress());
  }, []);

  useEffect(() => {
    platformService.onSessionEnd(() => {
      setMessage('');
      // The address stays, so signing in again opens the same screen.
      setSignInNotice('Your session has ended. Sign in again.');
      setSession({ user: null });
    });
    return () => platformService.onSessionEnd(null);
  }, [setSession]);

  const user = session.data?.user;
  const context = useMemo(() => user && {
    user, address, navigate, notify: setMessage, setUser: (changed: PlatformUser) => setSession({ user: changed })
  }, [user, address, navigate, setSession]);

  const leave = () => {
    void signOut.run(async () => {
      await platformService.signOut();
      // The next account may not be allowed to open this screen.
      navigate('/platform');
      setSignInNotice('You are signed out.');
      setSession({ user: null });
    });
  };

  if (!session.data) return <div className="pc-root"><main className="pc-entry"><LoadState of={session} what="The console" /></main></div>;
  if (!context) return <div className="pc-root"><SignIn notice={signInNotice} onSignedIn={(signedIn) => setSession({ user: signedIn })} /></div>;
  return (
    <div className="pc-root">
      <PlatformContext.Provider value={context}>
        {context.user.mustChangePassword ? (
          <main className="pc-entry">
            <ErrorText>{signOut.error}</ErrorText>
            <ChangePassword />
            <button type="button" className="pc-button" onClick={leave}>Sign out</button>
          </main>
        ) : <ConsoleShell message={message} error={signOut.error} onSignOut={leave} />}
      </PlatformContext.Provider>
    </div>
  );
};
