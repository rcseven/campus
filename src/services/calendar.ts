import { join } from 'node:path';
import { writeWhole } from '../files.ts';
import type { CourseEvent } from '../rules/schedule.ts';
import { DAY_MS, dayOfWeek, localDate, MINUTE_MS } from '../rules/time.ts';
import type { SubjectPlan } from '../rules/timetable.ts';
import type { Campus } from './campus.ts';

const CLASS_ALERT_MIN = 10;
const DEADLINE_ALERT_DAYS = [3, 1];
/** Each change is stamped a minute after the one before. A real clock would change the file every time. */
const FIRST_STAMP = Date.UTC(2026, 11, 25);

export const uid = (event: Pick<CourseEvent, 'id'>): string => `${event.id}@study.campus`;

/** Minutes before the event. A deadline alert that would fall on a Sunday comes one day earlier, because Sunday is for rest. */
export function alertsFor(event: Pick<CourseEvent, 'kind' | 'startsAt'>, timeZone: string): number[] {
	if (event.kind !== 'deadline') return [CLASS_ALERT_MIN];
	const days = DEADLINE_ALERT_DAYS.map((before) => (dayOfWeek(localDate(new Date(event.startsAt.getTime() - before * DAY_MS), timeZone)) === 7 ? before + 1 : before));
	return [...new Set(days)].map((before) => (before * DAY_MS) / MINUTE_MS);
}

const stamp = (at: Date): string => at.toISOString().replace(/[-:]|\.\d{3}/g, '');
const escape = (text: string): string => text.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');

/** Calendar files allow 75 bytes a line. A longer one continues after a line break and a space. */
function fold(line: string): string {
	const parts: string[] = [];
	let part = '';
	for (const char of line) {
		if (Buffer.byteLength(part + char) > (parts.length === 0 ? 75 : 74)) {
			parts.push(part);
			part = '';
		}
		part += char;
	}
	return [...parts, part].join('\r\n ');
}

const LABELS: Record<CourseEvent['kind'], string> = { cards: 'Cards', class: 'Class', quiz: 'Quiz', lab: 'Lab', exam: 'Exam', deadline: 'Deadline' };

export const calendarTitle = (event: CourseEvent, subjects: readonly SubjectPlan[]): string => {
	const subject = subjects.find(({ key }) => key === event.subject);
	const label = event.kind === 'class' || event.kind === 'cards' || event.kind === 'deadline' ? '' : `${LABELS[event.kind]}: `;
	return `${label}${event.title}${subject && event.kind === 'class' ? ` (${subject.name})` : ''}`;
};

/** The same events always give the same file, so git shows only real changes. */
export function buildCalendar(events: readonly CourseEvent[], subjects: readonly SubjectPlan[], timeZone: string): string {
	const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//campus//study//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Study', `X-WR-TIMEZONE:${timeZone}`];
	for (const event of events.toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id))) {
		const title = calendarTitle(event, subjects);
		const cancelled = event.status === 'excused' || event.status === 'dropped';
		// Some apps drop events without any length, so a deadline gets 15 minutes before its time
		const startsAt = event.kind === 'deadline' ? new Date(event.startsAt.getTime() - 15 * MINUTE_MS) : event.startsAt;
		lines.push(
			'BEGIN:VEVENT',
			`UID:${uid(event)}`,
			`DTSTAMP:${stamp(new Date(FIRST_STAMP + event.sequence * MINUTE_MS))}`,
			`SEQUENCE:${event.sequence}`,
			`DTSTART:${stamp(startsAt)}`,
			`DTEND:${stamp(event.endsAt)}`,
			`SUMMARY:${escape(title)}`,
			`CATEGORIES:${LABELS[event.kind]}`,
			`STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
			...(cancelled
				? []
				: alertsFor(event, timeZone).flatMap((minutes) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escape(title)}`, `TRIGGER:-PT${event.kind === 'deadline' ? minutes - 15 : minutes}M`, 'END:VALARM'])),
			'END:VEVENT'
		);
	}
	lines.push('END:VCALENDAR');
	return `${lines.map(fold).join('\r\n')}\r\n`;
}

export async function calendarText(campus: Campus): Promise<{ text: string; events: number }> {
	const [events, terms] = await Promise.all([campus.store.events.list({}, { sort: 'startsAt' }), campus.store.terms.list()]);
	const subjects = terms.flatMap((term) => term.subjects);
	return { text: buildCalendar(events, subjects, campus.config.timeZone), events: events.length };
}

/** Writes calendar.ics in the course folder. Only on my Mac: in the cloud, the app keeps nothing on disk. */
export async function saveCalendar(campus: Campus): Promise<{ path: string; changed: boolean; events: number }> {
	const path = join(campus.config.courseDir, 'calendar.ics');
	const { text, events } = await calendarText(campus);
	return { path, changed: campus.config.mode === 'local' && (await writeWhole(path, text)), events };
}
