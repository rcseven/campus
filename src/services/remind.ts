import { isSession } from '../rules/attendance.ts';
import { slotProblem } from '../rules/schedule.ts';
import { addMinutes, clockTime, DAY_MS } from '../rules/time.ts';
import type { Campus } from './campus.ts';
import { todayView, type TodayView } from './today.ts';

const SOON_MIN = 150;

/**
 * What is worth a notification now, or null.
 * macOS runs a missed job as soon as the Mac wakes up, so the quiet hours are checked here and not only in the job.
 */
export function reminder(view: TodayView, now: Date, timeZone: string): string | null {
	if (slotProblem({ startsAt: now, endsAt: addMinutes(now, 1) }, timeZone)) return null;
	const parts: string[] = [];
	const soon = view.events.filter(({ event, state }) => isSession(event) && state === 'planned' && event.endsAt > now && event.startsAt.getTime() - now.getTime() <= SOON_MIN * 60_000);
	for (const { event } of soon) parts.push(event.startsAt > now ? `${clockTime(event.startsAt, timeZone)} ${event.title}` : `${event.title} has started`);
	if (view.cardsDue > 0 && !view.events.some(({ event, state }) => event.kind === 'cards' && state === 'excused')) parts.push(`${view.cardsDue} review ${view.cardsDue === 1 ? 'card' : 'cards'}`);
	for (const { work, window, state } of view.deadlines) {
		if (!window.dueAt || soon.some(({ event }) => event.workIds.includes(work.id))) continue;
		const left = window.dueAt.getTime() - now.getTime();
		if (left <= 0) {
			if (state === 'late' || state === 'running') parts.push(`${work.title} is late`);
		} else if (work.kind === 'assignment' && left <= DAY_MS) parts.push(`${work.title} is due at ${clockTime(window.dueAt, timeZone)}`);
	}
	return parts.length === 0 ? null : parts.join('. ');
}

export async function currentReminder(campus: Campus): Promise<string | null> {
	return reminder(await todayView(campus), campus.now(), campus.config.timeZone);
}
