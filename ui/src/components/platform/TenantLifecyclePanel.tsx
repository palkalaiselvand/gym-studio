import React, { useState } from 'react';
import { platformService, type TenantStatusChange } from '../../services/platformService';
import { useAction } from './consoleHooks';
import { ConfirmDialog } from './Dialog';
import { formatDate, formatDateTime } from './format';
import { ErrorText } from './parts';
import { usePlatform } from './platformContext';
import type { TenantPanelProps } from './tenantPanels';

interface Change {
  label: string;
  title: (name: string) => string;
  explanation: React.ReactNode;
  isDanger: boolean;
  done: (name: string) => string;
}

const CHANGES: Record<TenantStatusChange, Change> = {
  suspend: {
    label: 'Suspend', title: (name) => `Suspend ${name}?`, isDanger: true, done: (name) => `${name} is suspended.`,
    explanation: <p>Its admins and staff can still sign in and read, check members in, verify passes, and handle facility issues, but cannot make other changes. Members are not affected. You can reactivate it at any time.</p>
  },
  reactivate: {
    label: 'Reactivate', title: (name) => `Reactivate ${name}?`, isDanger: false, done: (name) => `${name} is active again.`,
    explanation: <p>Its staff can make changes again, and if it was offboarding, people can sign in and its pages open again. Sessions that offboarding ended stay ended.</p>
  },
  offboard: {
    label: 'Start offboarding', title: (name) => `Start offboarding ${name}?`, isDanger: true, done: (name) => `${name} is offboarding.`,
    explanation: (
      <>
        <p>Everyone is signed out at once, members included. Nobody can sign in, and the studio’s pages show that it is no longer available.</p>
        <p>Its data is kept for the retention window, and you can download its final export meanwhile. You can reactivate it until it is deleted.</p>
      </>
    )
  },
  delete: {
    label: 'Delete', title: (name) => `Delete ${name} and all its data?`, isDanger: true, done: (name) => `${name} and all its data were deleted.`,
    explanation: <p>Only once its retention window has ended. Every record of the studio is removed at once, and it can no longer be reactivated. Only its name, address, and the audit log stay. Download the final export first if it is needed.</p>
  }
};

/** The changes each status allows, as the API's rules do. */
const ALLOWED: Record<string, TenantStatusChange[]> = {
  active: ['suspend', 'offboard'],
  suspended: ['reactivate', 'offboard'],
  offboarding: ['reactivate', 'delete'],
  deleted: []
};

/** Saves the export as a file the browser downloads. */
function download(name: string, data: unknown): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  link.download = `${name}-final-export.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** A tenant's lifecycle (#27, #28): suspend and reactivate, offboarding with its final export, and deletion. */
export const TenantLifecyclePanel: React.FC<TenantPanelProps> = ({ tenant, onChange }) => {
  const { notify } = usePlatform();
  const [changing, setChanging] = useState<TenantStatusChange | null>(null);
  const exporting = useAction();
  const allowed = ALLOWED[tenant.status];
  const since = tenant.statusChangedAt ? ` since ${formatDateTime(tenant.statusChangedAt)}` : '';

  const change = async (next: TenantStatusChange) => {
    onChange(await platformService.changeTenantStatus(tenant.id, next));
    setChanging(null);
    notify(CHANGES[next].done(tenant.name));
  };

  const exportData = () => {
    void exporting.run(async () => {
      download(tenant.slug, await platformService.getTenantExport(tenant.id));
      notify(`The final export of ${tenant.name} was downloaded.`);
    });
  };

  return (
    <section className="pc-card" aria-labelledby="tenant-lifecycle">
      <h2 id="tenant-lifecycle">Account status</h2>
      {tenant.status === 'suspended' && <p>{`Suspended${since}.`} Staff can read but not change; members are not affected.</p>}
      {tenant.status === 'offboarding' && (
        <p>
          {`Offboarding${since}. Nobody can sign in. It can be deleted from ${formatDate(tenant.deletableAfter!)}, when its retention window ends.`}
        </p>
      )}
      {tenant.status === 'deleted' && <p>Deleted. Nothing more can be changed.</p>}
      {tenant.status === 'active' && <p>Active.</p>}
      <div className="pc-dialog-actions">
        {tenant.status === 'offboarding' && (
          <button type="button" className="pc-button" aria-disabled={exporting.isBusy} onClick={exportData}>Download final export</button>
        )}
        {allowed.map((next) => (
          <button
            key={next} type="button" className={CHANGES[next].isDanger ? 'pc-button pc-danger' : 'pc-button'}
            onClick={() => setChanging(next)}
          >
            {CHANGES[next].label}
          </button>
        ))}
      </div>
      <ErrorText>{exporting.error}</ErrorText>
      {changing && (
        <ConfirmDialog
          title={CHANGES[changing].title(tenant.name)} confirmLabel={CHANGES[changing].label} isDanger={CHANGES[changing].isDanger}
          onConfirm={() => change(changing)} onClose={() => setChanging(null)}
        >
          {CHANGES[changing].explanation}
        </ConfirmDialog>
      )}
    </section>
  );
};
