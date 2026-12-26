import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { excuseRule, isSession, type EventStatus } from './attendance.ts';
import { addDays, addMinutes, clockTime, DAY_MS, dayOfWeek, daysBetween, holidayOn, isClockTime, isLocalDate, localDate, minutesIn, mondayOf, overlaps, toInstant, type ClockTime, type Holiday, type LocalDate, type Slot } from './time.ts';

export type EventKind = 'cards' | 'class' | 'quiz' | 'lab' | 'exam' | 'deadline';
export type BusyReason = 'overtime' | 'travel' | 'illness' | 'family' | 'other';
export const BUSY_REASONS: readonly BusyReason[] = ['overtime', 'travel', 'illness', 'family', 'other'];

export interface CourseEvent extends Slot {
	/** Never changes, so calendar apps update the event instead of adding a second one. */
	id: string;
	term: number;
	week: number;
	subject: string;
	kind: EventKind;
	title: string;
	topicIds: string[];
	workIds: string[];
	/** Can be dropped when a week is lost. */
	optional: boolean;
	status: EventStatus;
	moves: number;
	makeUp: boolean;
	/** The class this deadline belongs to. The deadline moves with it. */
	follows: string | null;
	/** Goes up with every change. Calendar apps ignore an update without it. */
	sequence: number;
	firstStartsAt: Date;
}

const WORK = { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' };
const LATEST = '22:00';
const SUNDAY = 7;
export const FRIDAY = { at: '20:30', minutes: 60 };
const EARLY_EVENING = { at: '18:45', perWeek: 2 };
const SATURDAY = ['08:00', '10:45', '14:00'];
const LONGEST_EVENING_CLASS = 75;
export const WEEKS_AHEAD = 6;
export const EXAM_MOVES = 2;
export const EXAM_DAYS = 7;

/** A planned event with nothing special about it. */
export const newEvent = (event: Pick<CourseEvent, 'id' | 'term' | 'week' | 'subject' | 'kind' | 'title'> & Partial<CourseEvent>, slot: Slot): CourseEvent => ({
	topicIds: [],
	workIds: [],
	optional: false,
	status: 'planned',
	moves: 0,
	makeUp: false,
	follows: null,
	sequence: 0,
	...event,
	...slot,
	firstStartsAt: slot.startsAt
});

/** Same class, time, state and work. The version number doesn't matter. */
export const sameEvent = (a: CourseEvent, b: CourseEvent): boolean => isDeepStrictEqual({ ...a, sequence: 0 }, { ...b, sequence: 0 });

/** A deadline has no length, so it's hit when the busy time reaches it. */
export const touches = (busy: Slot, event: Slot): boolean =>
	event.startsAt.getTime() === event.endsAt.getTime() ? busy.startsAt < event.startsAt && event.startsAt <= busy.endsAt : overlaps(busy, event);

/** Rules that hold for everything in the timetable. Returns the problem, or null. */
export function slotProblem(slot: Slot, timeZone: string): string | null {
	const day = localDate(slot.startsAt, timeZone);
	const weekday = dayOfWeek(day);
	if (weekday === SUNDAY) return 'Sunday is for rest';
	if (slot.endsAt > toInstant(day, LATEST, timeZone)) return `It ends after ${LATEST}`;
	const work = { startsAt: toInstant(day, WORK.from, timeZone), endsAt: toInstant(day, WORK.to, timeZone) };
	if (WORK.days.includes(weekday) && overlaps(slot, work)) return 'It overlaps work hours';
	return null;
}

const takesTime = (event: CourseEvent): boolean => event.kind !== 'deadline' && (event.status === 'planned' || event.status === 'attended');

/** Same rules, plus busy days and everything already in the calendar. */
export function freeProblem(event: CourseEvent, slot: Slot, others: readonly CourseEvent[], busy: readonly Slot[], timeZone: string): string | null {
	const problem = slotProblem(slot, timeZone);
	if (problem) return problem;
	if (busy.some((period) => overlaps(period, slot))) return 'You are busy then';
	const clash = others.find((other) => other.id !== event.id && takesTime(other) && overlaps(other, slot));
	return clash ? `It overlaps ${clash.title}` : null;
}

/** An extra class also needs a day without another one. */
export function extraProblem(event: CourseEvent, slot: Slot, others: readonly CourseEvent[], busy: readonly Slot[], timeZone: string): string | null {
	const day = localDate(slot.startsAt, timeZone);
	const double = (): boolean => others.some((other) => other.id !== event.id && takesTime(other) && other.makeUp && localDate(other.startsAt, timeZone) === day);
	return freeProblem(event, slot, others, busy, timeZone) ?? (double() ? 'That day already has an extra class' : null);
}

export function examProblem(event: CourseEvent, slot: Slot | null, illness: boolean, timeZone: string): string | null {
	if (event.kind !== 'exam') return null;
	if (event.moves >= EXAM_MOVES) return `This exam has already moved ${EXAM_MOVES} times`;
	if (slot && !illness && daysBetween(localDate(event.firstStartsAt, timeZone), localDate(slot.startsAt, timeZone)) > EXAM_DAYS)
		return `An exam can move ${EXAM_DAYS} days at most, unless you are ill`;
	return null;
}

export interface BusyInput {
	from: LocalDate;
	to: LocalDate;
	/** Only these hours on each day. Without it, the days are busy from midnight to midnight. */
	hours?: { from: ClockTime; to: ClockTime } | null;
	/** Repeat every week until this date. */
	repeatUntil?: LocalDate | null;
}

export class RuleError extends Error {
	override name = 'RuleError';
}

/** Turns "every Thursday from 18:00 to 22:00 until March" into single periods. */
export function busyPeriods({ from, to, hours, repeatUntil }: BusyInput, timeZone: string): Slot[] {
	if (!isLocalDate(from) || !isLocalDate(to)) throw new RuleError('Use dates like 2027-01-21');
	if (to < from) throw new RuleError('The last day is before the first day');
	if (daysBetween(from, to) > 92) throw new RuleError('Mark three months at most in one go');
	if (hours && (!isClockTime(hours.from) || !isClockTime(hours.to) || hours.to <= hours.from)) throw new RuleError('Use hours like 18:00 to 21:00');
	if (repeatUntil && !isLocalDate(repeatUntil)) throw new RuleError('Use a date like 2027-03-04 for the last repeat');
	if (repeatUntil && repeatUntil < to) throw new RuleError('The last repeat is before the first busy day');
	if (repeatUntil && daysBetween(from, repeatUntil) > 366) throw new RuleError('Repeat for one year at most');
	if (repeatUntil && daysBetween(from, to) > 6) throw new RuleError('A repeat can cover 7 days at most');

	const periods: Slot[] = [];
	for (let shift = 0; shift === 0 || (repeatUntil && addDays(from, shift) <= repeatUntil); shift += 7) {
		const first = addDays(from, shift);
		const last = addDays(to, shift);
		if (!hours) {
			periods.push({ startsAt: toInstant(first, '00:00', timeZone), endsAt: toInstant(addDays(last, 1), '00:00', timeZone) });
			continue;
		}
		for (let day = first; day <= last; day = addDays(day, 1)) periods.push({ startsAt: toInstant(day, hours.from, timeZone), endsAt: toInstant(day, hours.to, timeZone) });
	}
	return periods;
}

export interface PlanInput {
	/** Every event of the term. */
	events: readonly CourseEvent[];
	/** Busy periods that were saved earlier. */
	busy: readonly Slot[];
	/** The new busy periods. */
	periods: readonly Slot[];
	reason: BusyReason;
	/** Slots I picked myself: event ID to start time. */
	choices?: Readonly<Record<string, Date>>;
	holidays: readonly Holiday[];
	termEndsOn: LocalDate;
	emergenciesUsed: number;
	now: Date;
	timeZone: string;
}

export interface FreeSlot extends Slot {
	/** The holiday on that day. */
	holiday: string | null;
}

export interface Move {
	eventId: string;
	title: string;
	kind: EventKind;
	from: Slot;
	to: FreeSlot;
	/** Other free slots. Empty for deadlines, because they follow their class. */
	alternatives: FreeSlot[];
	emergency: boolean;
}

export interface BusyPlan {
	moves: Move[];
	excusedCards: string[];
	/** Hit by the busy time, but it can't move. */
	kept: { eventId: string; title: string; kind: EventKind; at: Slot; why: string }[];
	/** The days have passed and nothing can move any more, so there is nothing to save. */
	over: boolean;
	lostDays: number;
	/** Class days moved this term, with the new ones, as a whole percentage. */
	lostPercent: number;
	size: 'nothing' | 'small' | 'week' | 'big';
	/** Classes I could drop, listed when a week or more is lost. */
	optional: { eventId: string; title: string }[];
	termEnd: { before: LocalDate; after: LocalDate; usesBreak: boolean };
	/** Changes when anything in this plan would change. */
	fingerprint: string;
}

/** Slots in the order I'd take them: Friday first, then the next weeks. Long classes only fit on Saturdays. */
function candidates(event: CourseEvent, timeZone: string): { slot: Slot; early: boolean }[] {
	const minutes = minutesIn(event);
	const monday = mondayOf(localDate(event.startsAt, timeZone));
	const at = (date: LocalDate, time: ClockTime, length = minutes): Slot => {
		const startsAt = toInstant(date, time, timeZone);
		return { startsAt, endsAt: addMinutes(startsAt, length) };
	};
	// Friday has room for an hour. An exam, or a class with graded work in it, keeps its full length
	const fridayMinutes = event.kind === 'exam' || event.workIds.length > 0 ? minutes : Math.min(minutes, FRIDAY.minutes);
	const early = (week: LocalDate) => [0, 1, 2, 3].map((day) => ({ slot: at(addDays(week, day), EARLY_EVENING.at), early: true }));

	const list: { slot: Slot; early: boolean }[] = [];
	for (let ahead = 0; ahead <= WEEKS_AHEAD; ahead++) {
		const week = addDays(monday, ahead * 7);
		if (minutes > LONGEST_EVENING_CLASS) {
			list.push(...SATURDAY.map((time) => ({ slot: at(addDays(week, 5), time), early: false })));
			continue;
		}
		list.push({ slot: at(addDays(week, 4), FRIDAY.at, fridayMinutes), early: false });
		if (ahead > 0) list.push(...early(week));
	}
	return list;
}

/** Works out everything a busy period changes, without saving anything. The preview and the save both use it. */
export function planBusy(input: PlanInput): BusyPlan {
	const { events, periods, now, timeZone } = input;
	const illness = input.reason === 'illness';
	const busy = [...input.busy, ...periods];
	const choices = input.choices ?? {};
	const day = (at: Date): LocalDate => localDate(at, timeZone);
	const holiday = (slot: Slot): string | null => holidayOn(day(slot.startsAt), input.holidays);
	const named = ({ startsAt, endsAt }: Slot): FreeSlot => ({ startsAt, endsAt, holiday: holiday({ startsAt, endsAt }) });

	const hit = events.filter((event) => event.status === 'planned' && periods.some((period) => touches(period, event)));
	const excusedCards = hit.filter((event) => event.kind === 'cards' && now < event.startsAt).map((event) => event.id);

	const kept: BusyPlan['kept'] = [];
	const keep = (event: CourseEvent, why: string): void => void kept.push({ eventId: event.id, title: event.title, kind: event.kind, at: { startsAt: event.startsAt, endsAt: event.endsAt }, why });

	let emergencies = input.emergenciesUsed;
	const waiting: { event: CourseEvent; emergency: boolean }[] = [];
	for (const event of hit.filter(isSession).toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime())) {
		const excuse = excuseRule(event, now, illness, emergencies);
		const problem = excuse.allowed ? examProblem(event, null, illness, timeZone) : excuse.why;
		if (problem || !excuse.allowed) {
			keep(event, problem ?? '');
			continue;
		}
		if (excuse.emergency) emergencies += 1;
		waiting.push({ event, emergency: excuse.emergency });
	}

	// Slots I picked go first, then exams, because they have the fewest free slots
	const rank = ({ event }: { event: CourseEvent }): number => (choices[event.id] ? 0 : event.kind === 'exam' ? 1 : 2);
	waiting.sort((a, b) => rank(a) - rank(b) || a.event.startsAt.getTime() - b.event.startsAt.getTime());

	const leaving = new Set(waiting.map(({ event }) => event.id));
	const calendar = events.filter((event) => !leaving.has(event.id) && !excusedCards.includes(event.id));
	const allowed = (event: CourseEvent, slot: Slot): string | null =>
		slot.startsAt <= now || slot.startsAt <= event.startsAt ? 'It is too early' : (examProblem(event, slot, illness, timeZone) ?? extraProblem(event, slot, calendar, busy, timeZone));
	const earlyThisWeek = (slot: Slot): number =>
		calendar.filter((event) => event.makeUp && clockTime(event.startsAt, timeZone) === EARLY_EVENING.at && mondayOf(day(event.startsAt)) === mondayOf(day(slot.startsAt))).length;

	const placed: { event: CourseEvent; to: Slot; emergency: boolean }[] = [];
	for (const { event, emergency } of waiting) {
		const options = candidates(event, timeZone);
		const chosen = choices[event.id];
		let to: Slot | undefined;
		if (chosen) {
			to = options.find(({ slot }) => slot.startsAt.getTime() === chosen.getTime())?.slot;
			const problem = to ? allowed(event, to) : 'It is not one of the free slots';
			if (!to || problem) throw new RuleError(`${event.title} can't move there. ${problem}`);
		} else {
			// Two evenings with a double class are enough for one week, and a holiday is only used if nothing else is free
			const free = options.filter(({ slot, early }) => !allowed(event, slot) && (!early || earlyThisWeek(slot) < EARLY_EVENING.perWeek)).map(({ slot }) => slot);
			to = free.find((slot) => !holiday(slot)) ?? free[0];
		}
		if (!to) {
			keep(event, event.kind === 'exam' ? `No free slot within ${EXAM_DAYS} days` : `No free slot in the next ${WEEKS_AHEAD} weeks`);
			calendar.push(event);
			continue;
		}
		placed.push({ event, to, emergency });
		calendar.push({ ...event, ...to, makeUp: true });
	}

	const moves: Move[] = placed.map(({ event, to, emergency }) => ({
		eventId: event.id,
		title: event.title,
		kind: event.kind,
		from: { startsAt: event.startsAt, endsAt: event.endsAt },
		to: named(to),
		alternatives: candidates(event, timeZone)
			.map(({ slot }) => named(slot))
			.filter((slot) => slot.startsAt.getTime() !== to.startsAt.getTime() && !allowed(event, slot))
			.toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
			.slice(0, 8),
		emergency
	}));

	const newDay = new Map(placed.map(({ event, to }) => [event.id, day(to.startsAt)]));
	for (const event of events) {
		if (event.kind !== 'deadline' || event.status !== 'planned') continue;
		const withClass = event.follows === null ? undefined : newDay.get(event.follows);
		if (!withClass && (!hit.includes(event) || now > event.startsAt)) continue;
		let date = withClass ?? addDays(day(event.startsAt), 1);
		const at = (on: LocalDate): Slot => ({ startsAt: toInstant(on, clockTime(event.startsAt, timeZone), timeZone), endsAt: toInstant(on, clockTime(event.startsAt, timeZone), timeZone) });
		while (!withClass && (dayOfWeek(date) === SUNDAY || holiday(at(date)) || busy.some((period) => touches(period, at(date))))) date = addDays(date, 1);
		moves.push({ eventId: event.id, title: event.title, kind: event.kind, from: { startsAt: event.startsAt, endsAt: event.endsAt }, to: named(at(date)), alternatives: [], emergency: false });
	}
	moves.sort((a, b) => a.from.startsAt.getTime() - b.from.startsAt.getTime() || a.eventId.localeCompare(b.eventId));

	const sessions = events.filter(isSession);
	const termDays = new Set(sessions.map((event) => day(event.firstStartsAt)));
	const lostNow = new Set(placed.map(({ event }) => day(event.startsAt)));
	const lostInTerm = new Set([...sessions.filter((event) => event.moves > 0).map((event) => day(event.firstStartsAt)), ...placed.map(({ event }) => day(event.firstStartsAt))]);
	const longest = Math.max(0, ...periods.map((period) => period.endsAt.getTime() - period.startsAt.getTime())) / DAY_MS;
	const size: BusyPlan['size'] = lostNow.size === 0 ? 'nothing' : longest >= 14 || lostInTerm.size * 5 > termDays.size ? 'big' : lostNow.size >= 3 ? 'week' : 'small';

	const lastDay = calendar.filter((event) => isSession(event) && event.status !== 'excused').reduce((last, event) => (day(event.startsAt) > last ? day(event.startsAt) : last), input.termEndsOn);
	const breakStart = addDays(input.termEndsOn, -6);
	const plan = {
		moves,
		excusedCards,
		kept,
		over: moves.length === 0 && periods.every(({ endsAt }) => endsAt <= now),
		lostDays: lostNow.size,
		lostPercent: termDays.size === 0 ? 0 : Math.floor((lostInTerm.size * 100) / termDays.size),
		size,
		optional: size === 'week' || size === 'big' ? sessions.filter((event) => event.optional && event.status === 'planned' && event.startsAt > now).map((event) => ({ eventId: event.id, title: event.title })) : [],
		termEnd: { before: input.termEndsOn, after: lastDay, usesBreak: placed.some(({ to }) => day(to.startsAt) >= breakStart) }
	};
	const versions = [...moves.map((move) => move.eventId), ...excusedCards].map((id) => [id, events.find((event) => event.id === id)?.sequence]);
	return { ...plan, fingerprint: createHash('sha256').update(JSON.stringify([plan, versions, periods])).digest('hex') };
}

/** The events as they look after the plan, only the changed ones. */
export function applyPlan(events: readonly CourseEvent[], plan: BusyPlan): CourseEvent[] {
	const moves = new Map(plan.moves.map((move) => [move.eventId, move]));
	return events.flatMap((event): CourseEvent[] => {
		const move = moves.get(event.id);
		if (move) return [{ ...event, startsAt: move.to.startsAt, endsAt: move.to.endsAt, moves: event.moves + 1, makeUp: event.kind !== 'deadline', sequence: event.sequence + 1 }];
		if (plan.excusedCards.includes(event.id)) return [{ ...event, status: 'excused', sequence: event.sequence + 1 }];
		return [];
	});
}

export interface Change {
	before: readonly CourseEvent[];
	after: readonly CourseEvent[];
}

/** Undo is only safe while nothing else has changed the same classes. */
export function undoProblem(change: Change, current: ReadonlyMap<string, CourseEvent>, now: Date, instead = 'Remove the busy time instead'): string | null {
	for (const after of change.after) {
		const event = current.get(after.id);
		if (!event || !sameEvent(event, after)) return `${after.title} has changed since then, so this can't be undone. ${instead}`;
	}
	const gone = change.before.find((event) => event.kind !== 'cards' && event.startsAt <= now);
	return gone ? `${gone.title} would go back to a time that has passed. ${instead}` : null;
}

/** The events as they were before. The version still goes up, or calendar apps would ignore it. */
export const undoChange = (change: Change, current: ReadonlyMap<string, CourseEvent>): CourseEvent[] => change.before.map((event) => ({ ...event, sequence: (current.get(event.id) ?? event).sequence + 1 }));
