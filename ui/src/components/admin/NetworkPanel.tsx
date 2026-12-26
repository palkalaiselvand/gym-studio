import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Network, RefreshCw } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { Member } from '../../types';
import { AgreementsSection } from './network/AgreementsSection';
import { DeskSection } from './network/DeskSection';
import { LedgerSection } from './network/LedgerSection';
import { RulesSection } from './network/RulesSection';
import type { NetworkData, Run } from './network/shared';

interface NetworkPanelProps {
  members: Member[];
  /** Admins and staff check passes and set home locations; franchise owners read. */
  canEdit: boolean;
  /** Admins keep rules and agreements. */
  isAdmin: boolean;
  onBack: () => void;
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

async function loadData(): Promise<NetworkData> {
  const [rules, agreements, locations] = await Promise.all([apiService.getRoamingRules(), apiService.getAgreements(), apiService.getLocations()]);
  return { rules, agreements, locations: locations.map(({ id, name }) => ({ id, name })) };
}

/** The pass check at the desk, roaming rules, partner studios, and the usage ledger (#75). */
export const NetworkPanel: React.FC<NetworkPanelProps> = ({ members, canEdit, isAdmin, onBack, onToast }) => {
  // Null until loaded. After a failed reload the last data stays, with the error above it.
  const [data, setData] = useState<NetworkData | null>(null);
  const [loadError, setLoadError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  // Counts changes, so the ledger reloads after one.
  const [refreshed, setRefreshed] = useState(0);
  const open = useRef(true);

  const load = useCallback(() => loadData()
    .then((loaded) => {
      if (!open.current) return;
      setData(loaded);
      setLoadError('');
    })
    .catch((error: unknown) => {
      if (open.current) setLoadError(error instanceof Error ? error.message : 'The network could not be loaded.');
    }), []);

  useEffect(() => {
    open.current = true;
    void load();
    return () => { open.current = false; };
  }, [load]);

  const run: Run = async (done, change) => {
    setIsSaving(true);
    try {
      await change();
      onToast('Network updated', done, 'success');
      await load();
      setRefreshed((count) => count + 1);
      return true;
    } catch (error) {
      onToast('Nothing changed', error instanceof Error ? error.message : 'The change could not be saved.', 'error');
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="glass-panel" style={{ padding: '1.5rem', marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Network size={20} /> Network</h2>
          <p className="enrollment-muted">Members visiting your other locations and partner studios, and what those visits add up to.</p>
        </div>
        <button className="btn-secondary-sm" onClick={onBack}><ArrowLeft size={14} /> Back to directory</button>
      </div>
      {loadError && (
        <div className="enrollment-error" role="alert">
          <span>{loadError}</span> <button className="btn-secondary-sm" onClick={() => { void load(); }}><RefreshCw size={14} /> Try again</button>
        </div>
      )}
      {!data ? (!loadError && <p className="enrollment-muted">Loading the network…</p>) : (
        <>
          {canEdit && <DeskSection locations={data.locations} onToast={(title, message, type) => { onToast(title, message, type); setRefreshed((count) => count + 1); }} />}
          <RulesSection data={data} members={members} isAdmin={isAdmin} canEdit={canEdit} isSaving={isSaving} run={run} />
          <AgreementsSection data={data} members={members} isAdmin={isAdmin} canEdit={canEdit} isSaving={isSaving} run={run} />
          <LedgerSection refreshed={refreshed} />
        </>
      )}
    </section>
  );
};
