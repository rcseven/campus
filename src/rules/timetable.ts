import type { Half, Part } from './grades.ts';
import { newEvent, slotProblem, type CourseEvent, type EventKind } from './schedule.ts';
import { addDays, dayOfWeek, localDate, overlaps, showTime, toInstant, type Holiday, type LocalDate, type Slot } from './time.ts';

export type Role = 'main' | 'side' | 'interview';

export interface SubjectPlan {
	key: string;
	name: string;
	role: Role;
	units: number;
}

export interface WorkPlan {
	id: string;
	part: Part;
	half?: Half;
	title: string;
	/** Due at the end of this class, with a deadline of its own in the calendar. */
	deadline?: boolean;
}

export interface SessionPlan {
	title: string;
	kind?: EventKind;
	topics?: string[];
	optional?: boolean;
	work?: WorkPlan[];
}

const BLOCKS = {
	mon: { day: 0, from: '20:30', to: '21:45', role: 'main', suffix: 'mon' },
	tue: { day: 1, from: '20:30', to: '21:45', role: 'main', suffix: 'tue' },
	wed: { day: 2, from: '20:30', to: '21:45', role: 'side', suffix: 'wed' },
	thu: { day: 3, from: '20:30', to: '21:45', role: 'interview', suffix: 'thu' },
	quiz: { day: 5, from: '08:00', to: '08:30', role: 'main', suffix: 'sat-quiz' },
	lab: { day: 5, from: '08:30', to: '10:30', role: 'main', suffix: 'sat-lab' },
	exam: { day: 5, from: '08:00', to: '10:30', role: 'main', suffix: 'sat-exam' }
} as const;
export type Block = keyof typeof BLOCKS;
export const CARDS = { days: [0, 1, 2, 3, 4], from: '08:20', to: '08:35' };
export const CARDS_SUBJECT = 'cards';

/** Quizzes and labs stay open until this time on their day. */
export const CLOSES = '21:59';

export interface TermPlan {
	term: number;
	startsOn: LocalDate;
	weeks: number;
	subjects: SubjectPlan[];
	holidays?: Holiday[];
	/** One entry per teaching or exam week. A break week has no entry. */
	plan: ({ week: number } & Partial<Record<Block, SessionPlan>>)[];
}

/** A graded piece of work, before its questions exist. Its due time comes from its event. */
export interface PlannedWork {
	id: string;
	term: number;
	subject: string;
	part: Part;
	half: Half | null;
	title: string;
	eventId: string;
}

export const termEndsOn = (plan: Pick<TermPlan, 'startsOn' | 'weeks'>): LocalDate => addDays(plan.startsOn, plan.weeks * 7 - 1);

const weekId = (term: number, week: number): string => `t${term}-w${String(week).padStart(2, '0')}`;

/** The review cards of one morning. Day 0 is Monday. */
export function cardsEvent({ term, startsOn }: Pick<TermPlan, 'term' | 'startsOn'>, week: number, day: number, timeZone: string): CourseEvent {
	const date = addDays(startsOn, (week - 1) * 7 + day);
	const title = day === 1 || day === 3 ? 'Review cards and a SQL problem' : 'Review cards';
	return newEvent({ id: `${weekId(term, week)}-cards-${day + 1}`, term, week, subject: CARDS_SUBJECT, kind: 'cards', title }, { startsAt: toInstant(date, CARDS.from, timeZone), endsAt: toInstant(date, CARDS.to, timeZone) });
}

/** Builds the whole term. Refuses it if any class overlaps work hours, a busy day or another class. */
export function buildTerm(plan: TermPlan, busy: readonly Slot[], timeZone: string): { events: CourseEvent[]; works: PlannedWork[]; problems: string[] } {
	const events: CourseEvent[] = [];
	const works: PlannedWork[] = [];
	const problems: string[] = [];
	if (dayOfWeek(plan.startsOn) !== 1) problems.push(`Term ${plan.term} must start on a Monday`);

	const add = (event: Pick<CourseEvent, 'id' | 'week' | 'subject' | 'kind' | 'title'> & Partial<CourseEvent>, slot: Slot): void => void events.push(newEvent({ term: plan.term, ...event }, slot));

	for (const week of plan.plan) {
		const monday = addDays(plan.startsOn, (week.week - 1) * 7);
		for (const day of CARDS.days) events.push(cardsEvent(plan, week.week, day, timeZone));
		for (const name of Object.keys(BLOCKS) as Block[]) {
			const session = week[name];
			if (!session) continue;
			const block = BLOCKS[name];
			const subject = plan.subjects.find(({ role }) => role === block.role)?.key;
			if (!subject) {
				problems.push(`Week ${week.week}: no ${block.role} subject for "${session.title}"`);
				continue;
			}
			const date = addDays(monday, block.day);
			const id = `${weekId(plan.term, week.week)}-${block.suffix}`;
			const endsAt = toInstant(date, block.to, timeZone);
			const inClass = (session.work ?? []).filter((work) => !work.deadline);
			add({ id, week: week.week, subject, kind: session.kind ?? 'class', title: session.title, topicIds: session.topics ?? [], workIds: inClass.map((work) => work.id), optional: session.optional ?? false }, { startsAt: toInstant(date, block.from, timeZone), endsAt });
			for (const work of session.work ?? []) {
				const eventId = work.deadline ? `${work.id}-due` : id;
				works.push({ id: work.id, term: plan.term, subject, part: work.part, half: work.half ?? null, title: work.title, eventId });
				if (work.deadline) add({ id: eventId, week: week.week, subject, kind: 'deadline', title: `Due: ${work.title}`, workIds: [work.id], follows: id }, { startsAt: endsAt, endsAt });
			}
		}
	}

	const timed = events.filter((event) => event.kind !== 'deadline');
	for (const [index, event] of timed.entries()) {
		const problem = slotProblem(event, timeZone) ?? (busy.some((period) => overlaps(period, event)) ? 'It is on a busy day' : null);
		if (problem) problems.push(`${event.title}, ${showTime(event.startsAt, timeZone)}: ${problem}`);
		const clash = timed.slice(index + 1).find((other) => overlaps(event, other));
		if (clash) problems.push(`${event.title}, ${showTime(event.startsAt, timeZone)}: it overlaps ${clash.title}`);
	}
	const twice = works.map((work) => work.id).filter((id, index, all) => all.indexOf(id) !== index);
	if (twice.length > 0) problems.push(`These IDs are used twice: ${twice.join(', ')}`);
	return { events, works, problems };
}

/** Assignments are due at their own time. Quizzes and labs stay open until 21:59 on their day. */
export const dueAt = (event: Pick<CourseEvent, 'kind' | 'startsAt'>, timeZone: string): Date => (event.kind === 'deadline' ? event.startsAt : toInstant(localDate(event.startsAt, timeZone), CLOSES, timeZone));
