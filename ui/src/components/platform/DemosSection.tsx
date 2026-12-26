import React, { useState } from 'react';
import { platformService } from '../../services/platformService';
import type { DemoAccess, DemoTemplateId, DemoTemplateSummary, PlatformTenant } from '../../types';
import { useAction, useLoad } from './consoleHooks';
import { ConfirmDialog, Dialog } from './Dialog';
import { formatDate } from './format';
import { ConsoleLink, ErrorText, LoadState, PageHeading, TableBox } from './parts';
import { usePlatform } from './platformContext';

/** The demo's sign-ins. Shown only now, so it is answered with its own button rather than Escape. */
const CredentialsDialog: React.FC<{ access: DemoAccess; onClose: () => void }> = ({ access, onClose }) => {
  const [copied, setCopied] = useState('');
  const link = `${window.location.origin}${access.url}`;
  const text = [link, ...access.credentials.map(({ role, email, password }) => `${role}: ${email} / ${password}`)].join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('Copied.');
    } catch {
      setCopied('The browser did not allow copying. Select the text and copy it yourself.');
    }
  };
  return (
    <Dialog title={`Sign-ins for ${access.tenant.name}`}>
      <p>The demo opens at <code>{link}</code>. Each account signs in there with its email and password.</p>
      <p className="pc-warning">The passwords are shown only now. If they are lost, make new ones.</p>
      <TableBox label="Demo sign-ins">
        <thead><tr><th>Account</th><th>Email</th><th>Password</th></tr></thead>
        <tbody>
          {access.credentials.map(({ role, email, password }) => (
            <tr key={role}><td>{role}</td><td>{email}</td><td><code className="pc-secret">{password}</code></td></tr>
          ))}
        </tbody>
      </TableBox>
      <p role="status">{copied}</p>
      <div className="pc-dialog-actions">
        <button type="button" className="pc-button" onClick={() => { void copy(); }}>Copy all</button>
        <button type="button" className="pc-button pc-primary" onClick={onClose}>I have saved them</button>
      </div>
    </Dialog>
  );
};

const CreateDemoDialog: React.FC<{ templates: DemoTemplateSummary[]; onCreated: (access: DemoAccess) => void; onClose: () => void }> = ({ templates, onCreated, onClose }) => {
  const [templateId, setTemplateId] = useState<DemoTemplateId>(templates[0].id);
  const [prospect, setProspect] = useState('');
  const { isBusy, error, run } = useAction();
  const chosen = templates.find((template) => template.id === templateId)!;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => onCreated(await platformService.createDemo({ templateId, prospect })));
  };

  return (
    <Dialog title="Create a demo" onClose={onClose}>
      <form onSubmit={submit}>
        <label>Who it is for<input value={prospect} onChange={(event) => setProspect(event.target.value)} minLength={2} maxLength={60} required /></label>
        <label>
          Template
          <select value={templateId} onChange={(event) => setTemplateId(event.target.value as DemoTemplateId)}>
            {templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
          </select>
        </label>
        <p>{chosen.description}</p>
        <p>The demo is on the Enterprise plan, holds sample data only, and expires in 14 days.</p>
        <ErrorText>{error}</ErrorText>
        <div className="pc-dialog-actions">
          <button type="button" className="pc-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="pc-button pc-primary" aria-disabled={isBusy}>Create demo</button>
        </div>
      </form>
    </Dialog>
  );
};

type Change = 'reset' | 'credentials' | 'delete';

/** Demo tenants (#31): create, extend, reset, new sign-ins, and delete. Platform sales sees and changes demos only. */
export const DemosSection: React.FC = () => {
  const { notify } = usePlatform();
  const demos = useLoad(platformService.getDemos);
  const templates = useLoad(platformService.getDemoTemplates);
  const [isCreating, setIsCreating] = useState(false);
  const [access, setAccess] = useState<DemoAccess | null>(null);
  const [changing, setChanging] = useState<{ demo: PlatformTenant; change: Change } | null>(null);
  const extending = useAction();

  const templateName = (demo: PlatformTenant) => templates.data?.find((template) => template.id === demo.demo!.templateId)?.name ?? demo.demo!.templateId;
  const replace = (changed: PlatformTenant) => demos.setData(demos.data!.map((demo) => demo.id === changed.id ? changed : demo));
  const close = () => setChanging(null);

  const extend = (demo: PlatformTenant) => {
    void extending.run(async () => {
      replace((await platformService.extendDemo(demo.id)).tenant);
      notify(`${demo.name} now expires in 14 days.`);
    });
  };

  const confirmation = ({ demo, change }: { demo: PlatformTenant; change: Change }) => {
    if (change === 'reset') {
      return (
        <ConfirmDialog title={`Reset ${demo.name}?`} confirmLabel="Reset" isDanger onClose={close} onConfirm={async () => {
          replace((await platformService.resetDemo(demo.id)).tenant);
          close();
          notify(`${demo.name} is back to its template.`);
        }}>
          <p>Everything changed in the demo is replaced with the template’s sample data. Its sign-ins keep their passwords, and everyone is signed out.</p>
        </ConfirmDialog>
      );
    }
    if (change === 'credentials') {
      return (
        <ConfirmDialog title={`Make new sign-ins for ${demo.name}?`} confirmLabel="Make new sign-ins" onClose={close} onConfirm={async () => {
          const fresh = await platformService.regenerateDemoCredentials(demo.id);
          replace(fresh.tenant);
          close();
          setAccess(fresh);
        }}>
          <p>The old passwords stop working, and anyone signed in with them is signed out.</p>
        </ConfirmDialog>
      );
    }
    return (
      <ConfirmDialog title={`Delete ${demo.name}?`} confirmLabel="Delete" isDanger onClose={close} onConfirm={async () => {
        await platformService.deleteDemo(demo.id);
        demos.setData(demos.data!.filter((other) => other.id !== demo.id));
        close();
        notify(`${demo.name} was deleted.`);
      }}>
        <p>The demo and all its sample data are removed at once. This cannot be undone.</p>
      </ConfirmDialog>
    );
  };

  return (
    <>
      <PageHeading>Demos</PageHeading>
      {templates.data && demos.data && <p><button type="button" className="pc-button pc-primary" onClick={() => setIsCreating(true)}>Create a demo</button></p>}
      <ErrorText>{extending.error}</ErrorText>
      {!demos.data ? <LoadState of={demos} what="Demos" /> : demos.data.length === 0 ? (
        <p className="pc-card">There are no demos yet.</p>
      ) : (
        <TableBox label="Demos">
          <thead><tr><th>Demo</th><th>Template</th><th>Created by</th><th>Expires</th><th>Actions</th></tr></thead>
          <tbody>
            {demos.data.map((demo) => (
              <tr key={demo.id}>
                <td><ConsoleLink to={`/platform/tenants/${demo.id}`}>{demo.demo!.prospect}</ConsoleLink><small>/t/{demo.slug}</small></td>
                <td>{templateName(demo)}</td>
                <td>{demo.demo!.createdByEmail ?? 'A removed account'}</td>
                <td className="pc-date">{formatDate(demo.demo!.expiresAt)}</td>
                <td>
                  <div className="pc-row-actions">
                    <button type="button" className="pc-button" aria-disabled={extending.isBusy} onClick={() => extend(demo)}>Extend</button>
                    <button type="button" className="pc-button" onClick={() => setChanging({ demo, change: 'reset' })}>Reset</button>
                    <button type="button" className="pc-button" onClick={() => setChanging({ demo, change: 'credentials' })}>New sign-ins</button>
                    <button type="button" className="pc-button pc-danger" onClick={() => setChanging({ demo, change: 'delete' })}>Delete</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </TableBox>
      )}
      {isCreating && templates.data && demos.data && (
        <CreateDemoDialog
          templates={templates.data} onClose={() => setIsCreating(false)}
          onCreated={(created) => {
            setIsCreating(false);
            demos.setData([created.tenant, ...demos.data!]);
            setAccess(created);
          }}
        />
      )}
      {changing && confirmation(changing)}
      {access && <CredentialsDialog access={access} onClose={() => { notify(`The sign-ins for ${access.tenant.name} were shown.`); setAccess(null); }} />}
    </>
  );
};
