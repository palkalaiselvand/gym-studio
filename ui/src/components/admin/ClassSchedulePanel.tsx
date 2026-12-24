import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarDays, RefreshCw } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { ClassPlan } from '../../types';
import { ClassesSection } from './schedule/ClassesSection';
import { InstructorsSection } from './schedule/InstructorsSection';
import type { Run, SectionProps } from './schedule/plan';
import { RoomsSection } from './schedule/RoomsSection';
import { SubstitutesSection } from './schedule/SubstitutesSection';

interface ClassSchedulePanelProps {
  /** Admins and staff change the plan; franchise owners read it. */
  canEdit: boolean;
  onBack: () => void;
  onToast: (title: string, message: string, type: 'success' | 'error') => void;
}

export const ClassSchedulePanel: React.FC<ClassSchedulePanelProps> = ({ canEdit, onBack, onToast }) => {
  // Null until loaded. After a failed reload the last plan stays, with the error above it.
  const [plan, setPlan] = useState<ClassPlan | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const open = useRef(true);

  const load = useCallback(() => apiService.getClassPlan()
    .then((loaded) => {
      if (!open.current) return;
      setPlan(loaded);
      setLoadError('');
    })
    .catch((error: unknown) => {
      if (open.current) setLoadError(error instanceof Error ? error.message : 'The class schedule could not be loaded.');
    }), []);

  useEffect(() => {
    open.current = true;
    void load();
    return () => { open.current = false; };
  }, [load]);

  const run: Run = async (done, change) => {
    setIsSaving(true);
    setSaveError('');
    try {
      await change();
      onToast('Class schedule updated', done, 'success');
      // One change can touch several lists: a renamed room shows on its classes, and freed spots go to waiting members.
      await load();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The change could not be saved.';
      setSaveError(message);
      onToast('Class schedule not changed', message, 'error');
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const sections = (loaded: ClassPlan) => {
    const props: SectionProps = { plan: loaded, canEdit, isSaving, run };
    return (
      <>
        <ClassesSection {...props} />
        <RoomsSection {...props} />
        <InstructorsSection {...props} />
        <SubstitutesSection {...props} />
      </>
    );
  };

  return (
    <section className="glass-panel" style={{ padding: '1.5rem', marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1rem' }}>
        <div>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}><CalendarDays size={20} /> Class schedule</h2>
          <p className="enrollment-muted">Classes repeat every week until you cancel them. Changes keep every booking and waitlist place.</p>
        </div>
        <button className="btn-secondary-sm" onClick={onBack}><ArrowLeft size={14} /> Back to directory</button>
      </div>
      {loadError && (
        <div className="enrollment-error" role="alert">
          <span>{plan ? `This schedule may be out of date. ${loadError}` : loadError}</span>{' '}
          <button className="btn-secondary-sm" onClick={() => { void load(); }}><RefreshCw size={14} /> Try again</button>
        </div>
      )}
      {saveError && <div className="enrollment-error" role="alert">{saveError}</div>}
      {plan ? sections(plan) : !loadError && <p className="enrollment-muted">Loading the class schedule…</p>}
    </section>
  );
};
