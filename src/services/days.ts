import type { Assessment } from '../db/types.ts';
import { attendanceOf, IN_PLAN, type Attendance } from '../rules/attendance.ts';
import type { BusyReason, CourseEvent } from '../rules/schedule.ts';
import { addDays, clockTime, daysBetween, holidayOn, localDate, mondayOf, overlaps, wholeDay, type LocalDate } from '../rules/time.ts';
import type { Campus } from './campus.ts';

/** Everything on one day of the calendar. */
export interface DayView {
	date: LocalDate;
	/** Week of the term, or null between terms. */
	week: number | null;
	holiday: string | null;
	/** Without hours, the whole day is busy. */
	busy: { reason: BusyReason; hours: string | null }[];
	events: { event: CourseEvent; state: Attendance; works: Assessment[] }[];
}

/** Every day from the first to the last date, both included. */
export async function daysView(campus: Campus, first: LocalDate, last: LocalDate): Promise<DayView[]> {
	const { store, config } = campus;
	const { timeZone } = config;
	const now = campus.now();
	const range = { from: wholeDay(first, timeZone).startsAt, upTo: wholeDay(last, timeZone).endsAt };
	const [events, busy, terms] = await Promise.all([store.events.list({ startsAt: range, status: { in: IN_PLAN } }, { sort: 'startsAt' }), store.busy.list({ removedAt: null }), store.terms.list({}, { sort: 'startsOn' })]);
	const works = await store.assessments.list({ id: { in: events.flatMap((event) => event.workIds) } });

	return Array.from({ length: daysBetween(first, last) + 1 }, (_, index) => {
		const date = addDays(first, index);
		const day = wholeDay(date, timeZone);
		const term = terms.find(({ startsOn, endsOn }) => date >= startsOn && date <= endsOn);
		return {
			date,
			week: term ? daysBetween(term.startsOn, mondayOf(date)) / 7 + 1 : null,
			holiday: holidayOn(date, term?.holidays),
			busy: busy.flatMap(({ reason, periods }) =>
				periods
					.filter((period) => overlaps(period, day))
					.map((period) => ({ reason, hours: period.startsAt <= day.startsAt && period.endsAt >= day.endsAt ? null : `${clockTime(period.startsAt, timeZone)} to ${clockTime(period.endsAt, timeZone)}` }))
			),
			events: events
				.filter((event) => localDate(event.startsAt, timeZone) === date)
				.map((event) => ({ event, state: attendanceOf(event, now), works: works.filter(({ id }) => event.workIds.includes(id)) }))
		};
	});
}
