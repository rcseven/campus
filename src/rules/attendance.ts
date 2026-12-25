import type { EventKind } from './schedule.ts';
import { DAY_MS } from './time.ts';

export const EMERGENCIES_PER_TERM = 3;

/** "dropped" left the plan with /replan. It stays in the database, and calendar apps see it as cancelled. */
export type EventStatus = 'planned' | 'attended' | 'excused' | 'dropped';
export const IN_PLAN: readonly EventStatus[] = ['planned', 'attended', 'excused'];
/** "missed" can still be excused for 24 hours. After that it's an absence. */
export type Attendance = EventStatus | 'missed' | 'absent';

/** A class, quiz, lab or exam. Review cards can wait until the evening, and a deadline has its own penalties, so those two can't be missed. */
export const isSession = (event: { kind: EventKind }): boolean => event.kind !== 'cards' && event.kind !== 'deadline';

export function attendanceOf(event: { kind: EventKind; status: EventStatus; endsAt: Date }, now: Date): Attendance {
	if (event.status !== 'planned' || now <= event.endsAt || !isSession(event)) return event.status;
	return now.getTime() <= event.endsAt.getTime() + DAY_MS ? 'missed' : 'absent';
}

export type ExcuseRule = { allowed: true; emergency: boolean } | { allowed: false; why: string };

/** Marked before it starts: free. Within 24 hours after it: an emergency, three per term, and illness doesn't count. */
export function excuseRule(event: { startsAt: Date; endsAt: Date }, now: Date, illness: boolean, emergenciesUsed: number): ExcuseRule {
	if (now < event.startsAt) return { allowed: true, emergency: false };
	if (now.getTime() > event.endsAt.getTime() + DAY_MS) return { allowed: false, why: 'More than 24 hours ago, so it stays an absence' };
	if (illness) return { allowed: true, emergency: false };
	if (emergenciesUsed >= EMERGENCIES_PER_TERM) return { allowed: false, why: `All ${EMERGENCIES_PER_TERM} emergencies of this term are used` };
	return { allowed: true, emergency: true };
}
