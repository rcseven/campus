import type { Card, InboxItem, StudySession, Term, Topic } from '../db/types.ts';
import { attendanceOf, IN_PLAN, isSession, type Attendance as State } from '../rules/attendance.ts';
import type { Score } from '../rules/grades.ts';
import { showHundredths } from '../rules/grades.ts';
import { COVERED, nextTopic, redosDue } from '../rules/levels.ts';
import { overloadSigns } from '../rules/load.ts';
import type { CourseEvent } from '../rules/schedule.ts';
import { clockTime, DAY_MS, daysBetween, holidayOn, localDate, mondayOf, showDay, showTime, type LocalDate } from '../rules/time.ts';
import { CARDS_SUBJECT } from '../rules/timetable.ts';
import { termOn, today, type Campus } from './campus.ts';
import { dueCards } from './cards.ts';
import { reportCard, type SubjectCard } from './grades.ts';
import { minutesThisWeek, openInbox } from './journal.ts';
import { closeExpired, type WorkView } from './work.ts';

export const DUE_DAYS = 14;
/** Questions are written from what I know by then, so not too early. An assignment needs days to work on. */
const WRITE_DAYS = { quiz: 7, lab: 7, exam: 7, assignment: 14 } as const;
const BACKUP_DAYS = 2;

export interface TodayView {
	date: LocalDate;
	term: Term | null;
	week: number | null;
	startsInDays: number | null;
	holiday: string | null;
	events: { event: CourseEvent; state: State; works: WorkView[] }[];
	/** The first class, quiz, lab or exam after today. */
	upNext: CourseEvent | null;
	/** Every session of the term by week, to show how far I am. */
	weeks: { week: number; sessions: { event: CourseEvent; state: State }[] }[];
	cardsDue: number;
	deadlines: WorkView[];
	/** Work that needs its questions soon, or needed them already. The professor writes these first. */
	toWrite: WorkView[];
	average: Score | null;
	subjects: SubjectCard[];
	/** Waits for the professor. */
	inbox: InboxItem[];
	warnings: string[];
	minutesThisWeek: number;
	next: { subject: string; topic: Topic }[];
	redos: Topic[];
	weakest: Topic[];
	lastSession: StudySession | null;
}

export async function backupWarnings(campus: Campus): Promise<string[]> {
	const last = await campus.store.meta.get('backup');
	if (!last?.at) return ['There is no backup yet. Run: ./study backup'];
	const days = Math.floor((campus.now().getTime() - last.at.getTime()) / DAY_MS);
	if (days >= BACKUP_DAYS) return [`The last good backup is ${days} days old. Run: ./study backup`];
	return last.copyProblem ? [`The last backup has no second copy. ${last.copyProblem}`] : [];
}

/** Graded work that is due soon or already late, and not handed in. */
const isDue = ({ state, window }: WorkView, now: Date): boolean =>
	window.dueAt !== null && (['locked', 'open', 'late', 'running'].includes(state) || (state === 'planned' && window.dueAt > now)) && window.dueAt.getTime() - now.getTime() <= DUE_DAYS * DAY_MS;

const needsQuestions = ({ state, work, event }: WorkView, now: Date): boolean => state === 'planned' && event !== null && event.startsAt.getTime() - now.getTime() <= WRITE_DAYS[work.kind] * DAY_MS;

/** Topics I was already taught and still don't know: full answers shown, cards answered wrong, or no lab passed yet. */
export function weakestTopics(topics: readonly Topic[], taught: ReadonlySet<string>, cards: readonly Card[]): Topic[] {
	const wrongShare = (topic: Topic): number => {
		const answers = cards.filter((card) => card.topicId === topic.id).flatMap((card) => card.history.slice(-5));
		return answers.length < 3 ? 0 : answers.filter(({ right }) => !right).length / answers.length;
	};
	return topics
		.map((topic) => ({ topic, wrong: wrongShare(topic) }))
		.filter(({ topic, wrong }) => topic.assisted || wrong >= 0.4 || (taught.has(topic.id) && topic.level < COVERED))
		.toSorted((a, b) => Number(b.topic.assisted) - Number(a.topic.assisted) || b.wrong - a.wrong || a.topic.level - b.topic.level || a.topic.order - b.topic.order)
		.slice(0, 3)
		.map(({ topic }) => topic);
}

/** The next topic of each subject this term. The timetable of the term decides which topics belong to which subject. */
function nextTopics(term: Term | null, events: readonly CourseEvent[], topics: readonly Topic[]): TodayView['next'] {
	const levels = new Map(topics.map((topic) => [topic.id, topic.level]));
	return (term?.subjects ?? []).flatMap((subject) => {
		const planned = events.filter((event) => event.subject === subject.key).flatMap((event) => event.topicIds);
		const topic = nextTopic(topics.filter(({ id }) => planned.includes(id)), levels);
		return topic ? [{ subject: subject.name, topic }] : [];
	});
}

function weeksOf(term: Term | null, sessions: readonly CourseEvent[], now: Date): TodayView['weeks'] {
	const count = term ? Math.ceil((daysBetween(term.startsOn, term.endsOn) + 1) / 7) : 0;
	return Array.from({ length: count }, (_, index) => ({ week: index + 1, sessions: sessions.filter(({ week }) => week === index + 1).map((event) => ({ event, state: attendanceOf(event, now) })) }));
}

export async function todayView(campus: Campus): Promise<TodayView> {
	const { problems } = await closeExpired(campus);
	const { store, config } = campus;
	const now = campus.now();
	const date = today(campus);
	const term = await termOn(store, date);
	const [card, events, topics, cards, allCards, inbox, warnings, minutes, logged] = await Promise.all([
		term ? reportCard(campus, term) : null,
		term ? store.events.list({ term: term.term, status: { in: IN_PLAN } }, { sort: 'startsAt' }) : [],
		store.topics.list({}, { sort: 'order' }),
		dueCards(campus),
		store.cards.list({ deletedAt: null }),
		openInbox(campus),
		backupWarnings(campus),
		minutesThisWeek(campus),
		store.sessions.list({}, { sort: 'at', newestFirst: true })
	]);
	const works = (card?.subjects.flatMap((subject) => subject.works) ?? []).toSorted((a, b) => (a.window.dueAt?.getTime() ?? 0) - (b.window.dueAt?.getTime() ?? 0));
	const running = term !== null && date >= term.startsOn && date <= term.endsOn;
	const sessions = events.filter(isSession);
	const recent = sessions.filter((event) => now.getTime() - event.endsAt.getTime() < 14 * DAY_MS);
	const signs = overloadSigns({
		minutesThisWeek: minutes,
		absences: recent.filter((event) => attendanceOf(event, now) === 'absent').length,
		late: works.filter(({ grade }) => grade && now.getTime() - grade.gradedAt.getTime() < 14 * DAY_MS && grade.deductions.some(({ reason }) => reason.includes('late'))).length
	});
	const unwritten = works.filter(({ state, event }) => state === 'planned' && event !== null && event.endsAt < now).map(({ work }) => work.title);
	if (unwritten.length > 0) warnings.unshift(`The questions are missing for ${unwritten.join(' and ')}. That costs you nothing. You get a week from the day they are there`);
	warnings.unshift(...problems);
	if (signs.length > 0) warnings.push(`This looks like too much: ${signs.join(', ')}. Sleep and family come first. /replan can make the plan lighter`);

	return {
		date,
		term,
		week: running ? Math.floor(daysBetween(term.startsOn, mondayOf(date)) / 7) + 1 : null,
		startsInDays: term && date < term.startsOn ? daysBetween(date, term.startsOn) : null,
		holiday: holidayOn(date, term?.holidays),
		events: events.filter((event) => localDate(event.startsAt, config.timeZone) === date).map((event) => ({ event, state: attendanceOf(event, now), works: works.filter(({ work }) => event.workIds.includes(work.id)) })),
		upNext: sessions.find((event) => localDate(event.startsAt, config.timeZone) > date && event.status === 'planned') ?? null,
		weeks: weeksOf(term, sessions, now),
		cardsDue: cards.length,
		deadlines: works.filter((view) => isDue(view, now)),
		toWrite: works.filter((view) => needsQuestions(view, now)),
		average: card?.average ?? null,
		subjects: card?.subjects ?? [],
		inbox,
		warnings,
		minutesThisWeek: minutes,
		next: nextTopics(term, events, topics),
		redos: redosDue(topics, date),
		weakest: weakestTopics(topics, new Set(logged.flatMap(({ topicIds }) => topicIds)), allCards),
		lastSession: logged[0] ?? null
	};
}

export const showMinutes = (minutes: number): string => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`);

export function whereInTerm(view: Pick<TodayView, 'date' | 'term' | 'week' | 'startsInDays'>): string {
	if (!view.term) return 'No term is planned yet';
	if (view.startsInDays !== null) return `Term ${view.term.term} starts on ${showDay(view.term.startsOn)}, in ${view.startsInDays} ${view.startsInDays === 1 ? 'day' : 'days'}`;
	return view.week === null ? `Term ${view.term.term} has ended` : `Term ${view.term.term}, week ${view.week}`;
}

/** Always under 15 lines, because every Claude Code session starts with it. */
export function statusLines(view: TodayView, now: Date, timeZone: string): string[] {
	const list = (items: string[], most: number): string => `${items.slice(0, most).join('; ')}${items.length > most ? `; and ${items.length - most} more` : ''}`;
	const planned = view.events.filter(({ event }) => event.subject !== CARDS_SUBJECT && event.kind !== 'deadline').map(({ event, state }) => `${clockTime(event.startsAt, timeZone)} ${event.title}${state === 'planned' ? '' : ` (${state})`}`);
	const lines = [
		`${showDay(view.date)}. ${whereInTerm(view)}${view.holiday ? `. Holiday: ${view.holiday}` : ''}`,
		...view.warnings.slice(0, 3).map((warning) => `! ${warning}`),
		`Inbox: ${view.inbox.length === 0 ? 'empty' : `${view.inbox.length} to handle first with /inbox. ${list(view.inbox.map(({ title }) => title), 3)}`}`,
		`Today: ${planned.length === 0 ? 'no class' : planned.join('; ')}`,
		`Cards due: ${view.cardsDue}`,
		`Due next: ${view.deadlines.length === 0 ? `nothing in the next ${DUE_DAYS} days` : list(view.deadlines.map(({ work, window }) => `${work.title}, ${window.dueAt ? showTime(window.dueAt, timeZone) : ''}${window.dueAt && window.dueAt < now ? ' (late)' : ''}`), 3)}`,
		...(view.toWrite.length > 0 ? [`To write: ${list(view.toWrite.map(({ work, event }) => `${work.title}, ${event ? showTime(event.startsAt, timeZone) : ''}`), 3)}`] : []),
		`Next topics: ${view.next.length === 0 ? 'none' : view.next.map(({ subject, topic }) => `${subject}: ${topic.title}`).join('; ')}`,
		...(view.redos.length > 0 ? [`Redo: ${list(view.redos.map(({ title }) => title), 3)}`] : []),
		`This week: ${showMinutes(view.minutesThisWeek)}. Average so far: ${view.average === null ? 'no grades yet' : showHundredths(view.average)}`,
		`Weakest topics: ${view.weakest.length === 0 ? 'none yet' : view.weakest.map(({ title, level }) => `${title} (level ${level})`).join('; ')}`,
		`Last session: ${view.lastSession ? `${showTime(view.lastSession.at, timeZone)}, ${view.lastSession.did.slice(0, 120)}` : 'none yet'}`
	];
	return lines.slice(0, 14);
}
