import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, RefreshCw, Snowflake } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { Member } from '../../types';
import { PolicySection } from './offerings/PolicySection';
import { RecoverySection } from './offerings/RecoverySection';
import { today, type OfferingsData, type Run } from './offerings/shared';
import { TrainingSection } from './offerings/TrainingSection';

interface OfferingsPanelProps {
  members: Member[];
  /** Admins and staff make changes; franchise owners read. */
  canEdit: boolean;
  /** Admins set the no-show policy. */
  canSetPolicy: boolean;
  onBack: () => void;
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

async function loadData(date: string): Promise<OfferingsData> {
  const [services, bookings, sessions, policy, plan, locations] = await Promise.all([
    apiService.getRecoveryServices(), apiService.getRecoveryBookings(date), apiService.getPtSessions(), apiService.getOfferingPolicy(),
    apiService.getClassPlan(), apiService.getLocations()
  ]);
  return { services, bookings, sessions, policy, instructors: plan.instructors, locations: locations.map(({ id, name }) => ({ id, name })) };
}

/** Recovery services and bookings, personal training, and the no-show policy (#72). */
export const OfferingsPanel: React.FC<OfferingsPanelProps> = ({ members, canEdit, canSetPolicy, onBack, onToast }) => {
  // Null until loaded. After a failed reload the last data stays, with the error above it.
  const [data, setData] = useState<OfferingsData | null>(null);
  const [date, setDate] = useState(today);
  const [loadError, setLoadError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const open = useRef(true);

  const load = useCallback(() => loadData(date)
    .then((loaded) => {
      if (!open.current) return;
      setData(loaded);
      setLoadError('');
    })
    .catch((error: unknown) => {
      if (open.current) setLoadError(error instanceof Error ? error.message : 'The offerings could not be loaded.');
    }), [date]);

  useEffect(() => {
    open.current = true;
    void load();
    return () => { open.current = false; };
  }, [load]);

  const run: Run = async (done, change) => {
    setIsSaving(true);
    try {
      await change();
      onToast('Offerings updated', done, 'success');
      await load();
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
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Snowflake size={20} /> Recovery & training</h2>
          <p className="enrollment-muted">Recovery slots members book, personal-training credits and sessions, and the no-show policy.</p>
        </div>
        <button className="btn-secondary-sm" onClick={onBack}><ArrowLeft size={14} /> Back to directory</button>
      </div>
      {loadError && (
        <div className="enrollment-error" role="alert">
          <span>{loadError}</span> <button className="btn-secondary-sm" onClick={() => { void load(); }}><RefreshCw size={14} /> Try again</button>
        </div>
      )}
      {!data ? (!loadError && <p className="enrollment-muted">Loading recovery and training…</p>) : (
        <>
          <RecoverySection data={data} members={members} canEdit={canEdit} isSaving={isSaving} run={run} date={date} onDate={setDate} />
          <TrainingSection data={data} members={members} canEdit={canEdit} isSaving={isSaving} run={run} />
          <PolicySection key={JSON.stringify(data.policy)} policy={data.policy} canSetPolicy={canSetPolicy} isSaving={isSaving} run={run} />
        </>
      )}
    </section>
  );
};
