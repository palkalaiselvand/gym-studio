import { randomUUID } from 'node:crypto';
import { localDay, localTime } from './application/clock.js';
import { DEFAULT_TIME_ZONE } from './application/studio.js';
import type { Member } from './types.js';

/** The member after a visit at `now`, dated and timed by the studio's clock (`timeZone`). */
export function recordCheckIn(member: Member, activity: string, timeZone = DEFAULT_TIME_ZONE, now = new Date()): Member {
  const today = localDay(now, timeZone);
  const yesterday = localDay(new Date(now.getTime() - 24 * 60 * 60 * 1000), timeZone);
  const lastVisitDate = (member.recentVisits || []).reduce(
    (latest, visit) => visit.date > latest ? visit.date : latest,
    ''
  );
  const streak = lastVisitDate === today
    ? member.attendanceStreak || 0
    : lastVisitDate === yesterday
      ? (member.attendanceStreak || 0) + 1
      : 1;

  return {
    ...member,
    attendanceStreak: streak,
    totalCheckIns: (member.totalCheckIns || 0) + 1,
    recentVisits: [{
      id: `v-${randomUUID()}`,
      date: today,
      time: localTime(now, timeZone),
      activity
    }, ...(member.recentVisits || [])]
  };
}
