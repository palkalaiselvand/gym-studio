import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarX, RefreshCw } from 'lucide-react';
import { apiService } from '../../services/apiService';
import type { CancelledClassNotice, ScheduledClass } from '../../types';
import { ClassScheduleView } from './ClassScheduleView';

type Action = (classId: string, className: string) => Promise<boolean>;

interface LiveClassScheduleProps {
  bookedClassIds: string[];
  waitlistedClassIds: string[];
  bookingDisabled: boolean;
  highIntensityRestricted: boolean;
  onBookClass: Action;
  onCancelClass: Action;
  onJoinWaitlist: Action;
  onLeaveWaitlist: Action;
}

/**
 * The class list as the studio has it now. It loads when it opens and again after every booking or waitlist action,
 * whether that worked or not, so the open spots are the ones the next click will find.
 */
export const LiveClassSchedule: React.FC<LiveClassScheduleProps> = ({ onBookClass, onCancelClass, onJoinWaitlist, onLeaveWaitlist, ...view }) => {
  // Null until loaded. After a failed reload the last list stays, with the error above it.
  const [classes, setClasses] = useState<ScheduledClass[] | null>(null);
  const [notices, setNotices] = useState<CancelledClassNotice[]>([]);
  const [error, setError] = useState('');
  // Counts the loads, so an answer that a newer load or closing the tab has overtaken is ignored.
  const loads = useRef(0);

  const load = useCallback(() => {
    loads.current += 1;
    const current = loads.current;
    return Promise.all([apiService.getClasses(), apiService.getCancelledClasses()])
      .then(([list, cancelled]) => {
        if (current !== loads.current) return;
        setClasses(list);
        setNotices(cancelled);
        setError('');
      })
      .catch((loadError: unknown) => {
        if (current !== loads.current) return;
        setError(loadError instanceof Error ? loadError.message : 'The class list could not be loaded.');
      });
  }, []);

  useEffect(() => {
    void load();
    return () => { loads.current += 1; };
  }, [load]);

  const thenReload = (action: Action): Action => async (classId, className) => {
    const done = await action(classId, className);
    await load();
    return done;
  };

  return (
    <>
      {error && (
        <div className="enrollment-error" role="alert">
          <span>{classes ? `This list may be out of date. ${error}` : error}</span>{' '}
          <button className="btn-secondary-sm" onClick={() => { void load(); }}><RefreshCw size={14} /> Try again</button>
        </div>
      )}
      {notices.map((notice) => (
        <div key={notice.classId} className="enrollment-notice enrollment-notice-warning" role="status">
          <CalendarX size={19} />
          <p>
            The studio has cancelled <strong>{notice.name}</strong>.{' '}
            {notice.status === 'booked' ? 'Your booking is' : 'Your place on its waitlist is'} kept in case the class comes back.
          </p>
          <button
            className="btn-secondary-sm"
            onClick={() => { void thenReload(notice.status === 'booked' ? onCancelClass : onLeaveWaitlist)(notice.classId, notice.name); }}
          >
            {notice.status === 'booked' ? `Remove my booking for ${notice.name}` : `Leave the waitlist for ${notice.name}`}
          </button>
        </div>
      ))}
      {classes ? (
        <ClassScheduleView
          {...view}
          classes={classes}
          onBookClass={thenReload(onBookClass)}
          onCancelClass={thenReload(onCancelClass)}
          onJoinWaitlist={thenReload(onJoinWaitlist)}
          onLeaveWaitlist={thenReload(onLeaveWaitlist)}
        />
      ) : !error && <p className="enrollment-muted">Loading classes…</p>}
    </>
  );
};
