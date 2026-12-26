import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, RefreshCw, Wrench } from 'lucide-react';
import { apiService } from '../../services/apiService';
import { AssetsSection } from './facility/AssetsSection';
import { CleaningSection } from './facility/CleaningSection';
import { SchedulesSection } from './facility/SchedulesSection';
import type { FacilityWork, Run, SectionProps } from './facility/work';

interface FacilityWorkPanelProps {
  /** Admins and staff make changes; franchise owners read. */
  canEdit: boolean;
  onBack: () => void;
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

async function loadWork(): Promise<FacilityWork> {
  const [assets, schedules, hygiene, locations] = await Promise.all([
    apiService.getFacilityAssets(), apiService.getMaintenanceSchedules(), apiService.getHygieneBoard(), apiService.getLocations()
  ]);
  return { assets, schedules, hygiene, locations: locations.map(({ id, name }) => ({ id, name })) };
}

/** Assets, preventive maintenance, and cleaning rounds (#73). */
export const FacilityWorkPanel: React.FC<FacilityWorkPanelProps> = ({ canEdit, onBack, onToast }) => {
  // Null until loaded. After a failed reload the last data stays, with the error above it.
  const [work, setWork] = useState<FacilityWork | null>(null);
  const [loadError, setLoadError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const open = useRef(true);

  const load = useCallback(() => loadWork()
    .then((loaded) => {
      if (!open.current) return;
      setWork(loaded);
      setLoadError('');
    })
    .catch((error: unknown) => {
      if (open.current) setLoadError(error instanceof Error ? error.message : 'The facility work could not be loaded.');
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
      onToast('Facility updated', done, 'success');
      await load();
      return true;
    } catch (error) {
      onToast('Facility not changed', error instanceof Error ? error.message : 'The change could not be saved.', 'error');
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const sections = (loaded: FacilityWork) => {
    const props: SectionProps = { work: loaded, canEdit, isSaving, run };
    return <><AssetsSection {...props} /><SchedulesSection {...props} /><CleaningSection {...props} /></>;
  };

  return (
    <section className="glass-panel" style={{ padding: '1.5rem', marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><Wrench size={20} /> Facility work</h2>
          <p className="enrollment-muted">Keep the asset list current, work through maintenance checklists, and log the cleaning rounds.</p>
        </div>
        <button className="btn-secondary-sm" onClick={onBack}><ArrowLeft size={14} /> Back to directory</button>
      </div>
      {loadError && (
        <div className="enrollment-error" role="alert">
          <span>{work ? `This page may be out of date. ${loadError}` : loadError}</span>{' '}
          <button className="btn-secondary-sm" onClick={() => { void load(); }}><RefreshCw size={14} /> Try again</button>
        </div>
      )}
      {work ? sections(work) : !loadError && <p className="enrollment-muted">Loading the facility work…</p>}
    </section>
  );
};
