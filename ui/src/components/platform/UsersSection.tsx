import React, { useState } from 'react';
import { platformService } from '../../services/platformService';
import type { PlatformRole, PlatformUser, PlatformUserCredentials } from '../../types';
import { useAction, useLoad } from './consoleHooks';
import { ConfirmDialog, Dialog } from './Dialog';
import { formatDate, ROLE_NAMES } from './format';
import { ErrorText, LoadState, PageHeading, TableBox } from './parts';
import { usePlatform } from './platformContext';

const CreateUserDialog: React.FC<{ onCreated: (credentials: PlatformUserCredentials) => void; onClose: () => void }> = ({ onCreated, onClose }) => {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<PlatformRole>('platform-sales');
  const { isBusy, error, run } = useAction();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => onCreated(await platformService.createUser(email, role)));
  };

  return (
    <Dialog title="Add a platform user" onClose={onClose}>
      <form onSubmit={submit}>
        <label>Email address<input type="email" autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} required /></label>
        <label>
          Role
          <select value={role} onChange={(event) => setRole(event.target.value as PlatformRole)}>
            <option value="platform-sales">{ROLE_NAMES['platform-sales']}: demo tenants only</option>
            <option value="platform-admin">{ROLE_NAMES['platform-admin']}: everything in the console</option>
          </select>
        </label>
        <p>You get a temporary password to give them. No email is sent.</p>
        <ErrorText>{error}</ErrorText>
        <div className="pc-dialog-actions">
          <button type="button" className="pc-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="pc-button pc-primary" aria-disabled={isBusy}>Add user</button>
        </div>
      </form>
    </Dialog>
  );
};

/** The only time the password can be read. Escape does not close it, so that it is not lost by accident. */
const TemporaryPasswordDialog: React.FC<{ credentials: PlatformUserCredentials; onClose: () => void }> = ({ credentials, onClose }) => {
  const [copied, setCopied] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(credentials.temporaryPassword);
      setCopied('Copied.');
    } catch {
      setCopied('The browser did not allow copying. Select the password and copy it yourself.');
    }
  };
  return (
    <Dialog title="Temporary password">
      <p>Give it to {credentials.user.email} over a safe channel. They must choose their own password when they sign in.</p>
      <p className="pc-warning">It is shown only this once. If it is lost, reset the password again.</p>
      <label>Temporary password<input className="pc-secret" value={credentials.temporaryPassword} readOnly onFocus={(event) => event.target.select()} /></label>
      <p role="status">{copied}</p>
      <div className="pc-dialog-actions">
        <button type="button" className="pc-button" onClick={() => { void copy(); }}>Copy</button>
        <button type="button" className="pc-button pc-primary" onClick={onClose}>I have saved it</button>
      </div>
    </Dialog>
  );
};

type Change = 'disable' | 'role' | 'reset';

const otherRole = (role: PlatformRole): PlatformRole => role === 'platform-admin' ? 'platform-sales' : 'platform-admin';

/** The vendor's own accounts (#21). */
export const UsersSection: React.FC = () => {
  const { user: me, notify } = usePlatform();
  const users = useLoad(platformService.getUsers);
  const [isCreating, setIsCreating] = useState(false);
  const [changing, setChanging] = useState<{ user: PlatformUser; change: Change } | null>(null);
  const [credentials, setCredentials] = useState<PlatformUserCredentials | null>(null);
  const enabling = useAction();

  const replace = (changed: PlatformUser) => users.setData(users.data!.map((user) => user.id === changed.id ? changed : user));
  const close = () => setChanging(null);

  const enable = (user: PlatformUser) => {
    void enabling.run(async () => {
      replace(await platformService.enableUser(user.id));
      notify(`${user.email} can sign in again.`);
    });
  };

  const confirmation = (user: PlatformUser, change: Change) => {
    if (change === 'disable') {
      return (
        <ConfirmDialog
          title={`Disable ${user.email}?`} confirmLabel="Disable" isDanger onClose={close}
          onConfirm={async () => {
            replace(await platformService.disableUser(user.id));
            close();
            notify(`${user.email} was disabled.`);
          }}
        >
          <p>They are signed out at once and cannot sign in until you enable the account again.</p>
        </ConfirmDialog>
      );
    }
    if (change === 'role') {
      const role = otherRole(user.role);
      return (
        <ConfirmDialog
          title={`Change the role of ${user.email}?`} confirmLabel="Change role" onClose={close}
          onConfirm={async () => {
            replace(await platformService.changeUserRole(user.id, role));
            close();
            notify(`The role of ${user.email} is now ${ROLE_NAMES[role]}.`);
          }}
        >
          <p>From {ROLE_NAMES[user.role]} to <strong>{ROLE_NAMES[role]}</strong>. They are signed out and must sign in again.</p>
          <p>{role === 'platform-admin' ? 'They will see every tenant, and can change plans, limits, and platform users.' : 'They will see demo tenants only.'}</p>
        </ConfirmDialog>
      );
    }
    return (
      <ConfirmDialog
        title={`Reset the password of ${user.email}?`} confirmLabel="Reset password" isDanger onClose={close}
        onConfirm={async () => {
          const issued = await platformService.resetUserPassword(user.id);
          replace(issued.user);
          close();
          setCredentials(issued);
        }}
      >
        <p>Their password stops working at once, and they are signed out. You get a temporary password to give them.</p>
      </ConfirmDialog>
    );
  };

  return (
    <>
      <PageHeading>Platform users</PageHeading>
      <ErrorText>{enabling.error}</ErrorText>
      {!users.data ? <LoadState of={users} what="Platform users" /> : (
        <>
          <div className="pc-toolbar">
            <p>The platform’s own staff. Studio staff and members are not listed here.</p>
            <button type="button" className="pc-button pc-primary" onClick={() => setIsCreating(true)}>Add a user</button>
          </div>
          <TableBox label="Platform users">
            <thead><tr><th>Email</th><th>Role</th><th>Status</th><th>Added</th><th>Actions</th></tr></thead>
            <tbody>
              {users.data.map((user) => (
                <tr key={user.id}>
                  <td>{user.email}</td>
                  <td>{ROLE_NAMES[user.role]}</td>
                  <td>
                    <span className={`pc-badge pc-${user.active ? 'good' : 'plain'}`}>{user.active ? 'Active' : 'Disabled'}</span>
                    {user.mustChangePassword && <> <span className="pc-badge pc-careful">Temporary password</span></>}
                  </td>
                  <td className="pc-date">{formatDate(user.createdAt)}</td>
                  <td>
                    {user.id === me.id ? <small>Your account. Another administrator can change it.</small> : (
                      <div className="pc-row-actions">
                        <button type="button" className="pc-button" aria-label={`Change role of ${user.email}`} onClick={() => setChanging({ user, change: 'role' })}>Change role</button>
                        <button type="button" className="pc-button" aria-label={`Reset password of ${user.email}`} onClick={() => setChanging({ user, change: 'reset' })}>Reset password</button>
                        {user.active
                          ? <button type="button" className="pc-button pc-danger" aria-label={`Disable ${user.email}`} onClick={() => setChanging({ user, change: 'disable' })}>Disable</button>
                          : <button type="button" className="pc-button" aria-label={`Enable ${user.email}`} aria-disabled={enabling.isBusy} onClick={() => enable(user)}>Enable</button>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableBox>
        </>
      )}
      {isCreating && (
        <CreateUserDialog
          onClose={() => setIsCreating(false)}
          onCreated={(created) => {
            users.setData([...users.data!, created.user]);
            setIsCreating(false);
            setCredentials(created);
          }}
        />
      )}
      {changing && confirmation(changing.user, changing.change)}
      {credentials && <TemporaryPasswordDialog credentials={credentials} onClose={() => setCredentials(null)} />}
    </>
  );
};
