import { isSession } from './attendance.ts';
import { examProblem, extraProblem, freeProblem, FRIDAY, newEvent, sameEvent, slotProblem, touches, type CourseEvent } from './schedule.ts';
import { addDays, addMinutes, clockTime, daysBetween, dayOfWeek, holidayOn, isClockTime, isLocalDate, localDate, minutesIn, mondayOf, overlaps, showDay, showTime, toInstant, type Holiday, type LocalDate, type Slot } from './time.ts';
import { CARDS, cardsEvent, type SubjectPlan } from './timetable.ts';

/** What can change in a term that is already running. I approve it before it's saved. */
export interface PlanChange {
	/** What I chose and why, in one line. It stays in the history. */
	why: string;
	/** Everything planned from this Monday on moves by whole weeks, and the term ends later. */
	shift?: { from: LocalDate; weeks: number };
	/** Classes, quizzes and labs that are cancelled without a penalty. Their graded work leaves the plan. */
	drop?: string[];
	/** A subject that stops for this term. Never the main one. */
	dropSubject?: string;
	/** Another title or other topics for a class. */
	change?: Record<string, { title?: string; topics?: string[] }>;
	/** A new start, such as "2027-02-19 20:30". An assignment moves with its class. */
	move?: Record<string, string>;
	/** Extra classes without graded work. "weeks" repeats one every week. */
	add?: ExtraClass[];
	/** All holidays of the term. For a date that is proclaimed late, and for the new weeks of a longer term. */
	holidays?: Holiday[];
}

export interface ExtraClass {
	id: string;
	subject: string;
	title: string;
	topics?: string[];
	at: string;
	minutes: number;
	weeks?: number;
}

const MOST_WEEKS = 12;
const LONGEST_CLASS = 150;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
const isWeeks = (value: unknown, least: number): boolean => Number.isInteger(value) && value !== 0 && Number(value) >= least && Number(value) <= MOST_WEEKS;
const isStart = (value: unknown): boolean => {
	const [date = '', time = '', ...rest] = isText(value) ? value.split(' ') : [];
	return isLocalDate(date) && isClockTime(time) && rest.length === 0;
};

/** Checks the shape of a change that was written by hand. A typing mistake must not be ignored silently. */
export function readPlanChange(data: unknown): { change: PlanChange; problems: string[] } {
	const source = isObject(data) ? data : {};
	const problems: string[] = [];
	const check = (name: keyof PlanChange, isRight: (value: unknown) => boolean, shape: string): void => {
		if (source[name] !== undefined && !isRight(source[name])) problems.push(`"${name}" must be ${shape}`);
	};
	const known = ['why', 'shift', 'drop', 'dropSubject', 'change', 'move', 'add', 'holidays'];
	for (const name of Object.keys(source)) if (!known.includes(name)) problems.push(`"${name}" is not a known part. Use ${known.join(', ')}`);
	if (!isText(source['why'])) problems.push('"why" must say what was chosen');
	check('shift', (value) => isObject(value) && isLocalDate(String(value['from'])) && dayOfWeek(String(value['from'])) === 1 && isWeeks(value['weeks'], -MOST_WEEKS), `{ "from": a Monday, "weeks": -${MOST_WEEKS} to ${MOST_WEEKS} }`);
	check('drop', isTexts, 'a list of event IDs');
	check('dropSubject', isText, 'the key of a subject');
	check('change', (value) => isObject(value) && Object.values(value).every((entry) => isObject(entry) && (entry['title'] === undefined || isText(entry['title'])) && (entry['topics'] === undefined || isTexts(entry['topics']))), 'event IDs with a "title" or "topics"');
	check('move', (value) => isObject(value) && Object.values(value).every(isStart), 'event IDs with a start like "2027-02-19 20:30"');
	check(
		'add',
		(value) =>
			Array.isArray(value) &&
			value.every(
				(entry) =>
					isObject(entry) &&
					isText(entry['id']) &&
					isText(entry['subject']) &&
					isText(entry['title']) &&
					isStart(entry['at']) &&
					Number.isInteger(entry['minutes']) &&
					Number(entry['minutes']) >= 15 &&
					Number(entry['minutes']) <= LONGEST_CLASS &&
					(entry['topics'] === undefined || isTexts(entry['topics'])) &&
					(entry['weeks'] === undefined || isWeeks(entry['weeks'], 1))
			),
		`a list of classes with id, subject, title, at, minutes (15 to ${LONGEST_CLASS}), and maybe topics and weeks`
	);
	check('holidays', (value) => Array.isArray(value) && value.every((entry) => isObject(entry) && isLocalDate(String(entry['date'])) && isText(entry['name'])), 'the full list of holidays, each with a date and a name');
	return { change: source as unknown as PlanChange, problems };
}

export interface ReplanInput {
	change: PlanChange;
	term: { term: number; startsOn: LocalDate; endsOn: LocalDate; subjects: readonly SubjectPlan[]; holidays: readonly Holiday[] };
	/** Every event of the term, dropped ones too. */
	events: readonly CourseEvent[];
	works: readonly { id: string; subject: string }[];
	/** Work that was started or handed in. */
	started: ReadonlySet<string>;
	/** Where a make-up class was before it had to move. */
	normal: ReadonlyMap<string, Slot>;
	busy: readonly Slot[];
	topics: ReadonlySet<string>;
	/** The next term, if it's planned already. */
	next: { term: number; startsOn: LocalDate } | null;
	now: Date;
	timeZone: string;
}

export interface Replan {
	/** The changed events as they are now. An added one is only in "after". */
	before: CourseEvent[];
	after: CourseEvent[];
	droppedWorks: string[];
	endsOn: LocalDate;
	subjects: SubjectPlan[];
	holidays: Holiday[];
	/** Everything that is still to come and falls on a holiday. */
	onHoliday: { title: string; startsAt: Date; holiday: string }[];
	problems: string[];
}

/** Works out a new plan for the rest of the term, without saving anything. Nothing that has started can change. */
export function replan(input: ReplanInput): Replan {
	const { change, term, events, busy, now, timeZone } = input;
	const problems: string[] = [];
	const plan = new Map(events.map((event) => [event.id, event]));
	const put = (event: CourseEvent): void => void plan.set(event.id, event);

	const day = (slot: Slot): LocalDate => localDate(slot.startsAt, timeZone);
	const starting = (date: LocalDate, time: string, minutes: number): Slot => ({ startsAt: toInstant(date, time, timeZone), endsAt: addMinutes(toInstant(date, time, timeZone), minutes) });
	/** The same clock time on another day. */
	const sameTime = (date: LocalDate, slot: Slot): Slot => starting(date, clockTime(slot.startsAt, timeZone), minutesIn(slot));
	const isOpen = (event: CourseEvent): boolean => event.status === 'planned' && event.startsAt > now;
	const open = (): CourseEvent[] => [...plan.values()].filter(isOpen);
	const find = (id: string): CourseEvent | null => {
		const event = plan.get(id);
		if (event && isOpen(event)) return event;
		const holder = events.find(({ workIds }) => workIds.includes(id));
		problems.push(event ? `${event.title} is over or was cancelled, so it can't change` : `There is no class "${id}"${holder ? `. That work belongs to the class "${holder.id}"` : ''}`);
		return null;
	};
	const checkTopics = (title: string, topics: readonly string[] = []): void => {
		for (const id of topics.filter((topic) => !input.topics.has(topic))) problems.push(`${title}: there is no topic "${id}"`);
	};

	const droppedWorks = new Set<string>();
	for (const id of change.drop ?? []) {
		const event = find(id);
		if (!event) continue;
		if (event.kind === 'exam' || event.kind === 'deadline') problems.push(`${event.title} can't be dropped on its own. Move it, or drop the whole subject`);
		else if (event.workIds.some((work) => input.started.has(work))) problems.push(`${event.title} has work that you already started`);
		else {
			put({ ...event, status: 'dropped' });
			for (const work of event.workIds) droppedWorks.add(work);
		}
	}

	const leaving = term.subjects.find(({ key }) => key === change.dropSubject);
	if (change.dropSubject && !leaving) problems.push(`This term has no subject "${change.dropSubject}". The subjects are ${term.subjects.map(({ key }) => key).join(', ')}`);
	else if (leaving?.role === 'main') problems.push(`${leaving.name} is the main subject. Drop single classes, or make the term longer`);
	else if (leaving) {
		for (const event of open().filter(({ subject }) => subject === leaving.key)) put({ ...event, status: 'dropped' });
		for (const work of input.works) if (work.subject === leaving.key && !input.started.has(work.id)) droppedWorks.add(work.id);
	}
	const subjects = term.subjects.filter((subject) => subject !== leaving);

	if (change.shift) {
		const { from, weeks } = change.shift;
		const movedTo = new Map<string, LocalDate>();
		// A make-up class goes back to its normal evening. Week 0 is a retake, which has a date of its own
		for (const event of open().filter((entry) => isSession(entry) && entry.week > 0)) {
			const normal = input.normal.get(event.id) ?? event;
			if (day(normal) < from) continue;
			const to = sameTime(addDays(day(normal), weeks * 7), normal);
			movedTo.set(event.id, day(to));
			put({ ...event, ...to, week: event.week + weeks, moves: event.kind === 'exam' ? event.moves : 0, makeUp: false, firstStartsAt: to.startsAt });
		}
		for (const event of open().filter(({ kind }) => kind === 'deadline')) {
			const date = movedTo.get(event.follows ?? '') ?? (day(event) < from ? null : addDays(day(event), weeks * 7));
			if (!date) continue;
			const to = sameTime(date, event);
			put({ ...event, ...to, week: event.week + weeks, moves: 0, firstStartsAt: to.startsAt });
		}
		// Review cards stay on every morning. Only the end of the term changes
		const cards = [...plan.values()].filter(({ kind, status }) => kind === 'cards' && status !== 'dropped');
		const last = Math.max(0, ...cards.map(({ week }) => week));
		for (const event of cards.filter((entry) => isOpen(entry) && entry.week > last + weeks)) put({ ...event, status: 'dropped' });
		for (let week = last + 1; week <= last + weeks; week++)
			for (const event of CARDS.days.map((index) => cardsEvent(term, week, index, timeZone))) if (!busy.some((period) => overlaps(period, event))) put(event);
	}

	for (const [id, start] of Object.entries(change.move ?? {})) {
		const event = find(id);
		if (!event) continue;
		const [date = '', time = ''] = start.split(' ');
		const full = minutesIn(input.normal.get(id) ?? event);
		const to = starting(date, time, dayOfWeek(date) === 5 && event.kind === 'class' && event.workIds.length === 0 ? Math.min(full, FRIDAY.minutes) : full);
		const problem = examProblem(event, to, false, timeZone);
		if (problem) problems.push(`${event.title}: ${problem}`);
		put({ ...event, ...to, makeUp: event.kind !== 'deadline', ...(event.kind === 'exam' ? { moves: event.moves + 1 } : { moves: 0, firstStartsAt: to.startsAt }) });
		for (const deadline of open().filter(({ follows }) => follows === id)) {
			const due = sameTime(date, deadline);
			put({ ...deadline, ...due, moves: 0, firstStartsAt: due.startsAt });
		}
	}

	for (const [id, { title, topics }] of Object.entries(change.change ?? {})) {
		const event = find(id);
		if (!event) continue;
		if (event.kind !== 'class') problems.push(`${event.title} is not a class, so only its date can change`);
		checkTopics(event.title, topics);
		put({ ...event, title: title ?? event.title, topicIds: topics ?? event.topicIds });
	}

	for (const extra of change.add ?? []) {
		if (!subjects.some(({ key }) => key === extra.subject)) problems.push(`${extra.title}: this term has no subject "${extra.subject}"`);
		if (!new RegExp(`^t${term.term}-[a-z0-9-]+$`).test(extra.id)) problems.push(`${extra.title}: the ID must start with t${term.term}- and have only small letters, digits and dashes`);
		checkTopics(extra.title, extra.topics);
		const [date = '', time = ''] = extra.at.split(' ');
		for (let index = 0; index < (extra.weeks ?? 1); index++) {
			const id = extra.weeks ? `${extra.id}-${index + 1}` : extra.id;
			const on = addDays(date, index * 7);
			const known = plan.get(id);
			if (known && known.status !== 'dropped') problems.push(`${id} is already there. Use another ID`);
			else put(newEvent({ id, term: term.term, week: Math.floor(daysBetween(term.startsOn, on) / 7) + 1, subject: extra.subject, kind: 'class', title: extra.title, topicIds: extra.topics ?? [] }, starting(on, time, extra.minutes)));
		}
	}

	const known = new Map(events.map((event) => [event.id, event]));
	const all = [...plan.values()];
	const after = all.flatMap((event): CourseEvent[] => {
		const old = known.get(event.id);
		if (old && sameEvent(event, old)) return [];
		return [{ ...event, sequence: old ? old.sequence + 1 : 0 }];
	});
	for (const event of after.filter(({ status }) => status === 'planned')) {
		const old = known.get(event.id);
		if (old?.status === 'planned' && old.startsAt.getTime() === event.startsAt.getTime()) continue;
		const problem = event.startsAt <= now ? 'That time has passed' : event.kind === 'deadline' ? (slotProblem(event, timeZone) ?? (busy.some((period) => touches(period, event)) ? 'You are busy then' : null)) : (event.makeUp ? extraProblem : freeProblem)(event, event, all, busy, timeZone);
		if (problem) problems.push(`${event.title}, ${showTime(event.startsAt, timeZone)}: ${problem}`);
	}

	const planned = addDays(term.endsOn, (change.shift?.weeks ?? 0) * 7);
	const lastDay = all.filter((event) => isSession(event) && event.week > 0 && (event.status === 'planned' || event.status === 'attended')).reduce((last, event) => (day(event) > last ? day(event) : last), planned);
	const endsOn = lastDay > planned ? addDays(mondayOf(lastDay), 6) : planned;
	if (input.next && endsOn >= input.next.startsOn) problems.push(`Term ${term.term} would end on ${showDay(endsOn)}, but term ${input.next.term} starts on ${showDay(input.next.startsOn)}. Plan term ${input.next.term} again first`);

	const holidays = change.holidays ?? [...term.holidays];
	const onHoliday = open()
		.filter(({ kind }) => kind !== 'cards')
		.flatMap((event) => {
			const holiday = holidayOn(day(event), holidays);
			return holiday ? [{ title: event.title, startsAt: event.startsAt, holiday }] : [];
		})
		.toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
	return { before: after.flatMap(({ id }) => known.get(id) ?? []), after, droppedWorks: [...droppedWorks], endsOn, subjects, holidays, onHoliday, problems: [...new Set(problems)] };
}
