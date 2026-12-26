import { applyPenalties, LAST_LATE_DAY, lateDays, percent, type Deduction, type Score } from './grades.ts';
import type { CourseEvent } from './schedule.ts';
import type { Item, ItemScore } from './scoring.ts';
import { addMinutes, DAY_MS, localDate, toInstant } from './time.ts';
import { dueAt } from './timetable.ts';

export type WorkKind = 'quiz' | 'lab' | 'exam' | 'assignment';

export interface WorkWindow {
	opensAt: Date | null;
	/** After this, every day costs 10 points. */
	dueAt: Date | null;
	/** After this it counts as zero and can't be handed in. A lab never closes, because I need all of them to pass. */
	closesAt: Date | null;
}

export const EARLY_MINUTES = 30;
/** Questions that came after their slot had started are not my fault, so I get this long to do them. */
export const LATE_QUESTIONS_DAYS = 7;

export function workWindow({ kind, publishedAt }: { kind: WorkKind; publishedAt: Date | null }, event: Pick<CourseEvent, 'kind' | 'startsAt'> | null, timeZone: string): WorkWindow {
	if (!event) return { opensAt: null, dueAt: null, closesAt: null };
	const due = publishedAt && publishedAt > event.startsAt ? dueAt({ kind: 'lab', startsAt: new Date(publishedAt.getTime() + LATE_QUESTIONS_DAYS * DAY_MS) }, timeZone) : dueAt(event, timeZone);
	const lastLateDay = new Date(due.getTime() + LAST_LATE_DAY * DAY_MS);
	switch (kind) {
		case 'exam':
			return { opensAt: addMinutes(event.startsAt, -EARLY_MINUTES), dueAt: due, closesAt: due };
		case 'quiz':
			return { opensAt: addMinutes(event.startsAt, -EARLY_MINUTES), dueAt: due, closesAt: lastLateDay };
		case 'lab':
			return { opensAt: toInstant(localDate(event.startsAt, timeZone), '00:00', timeZone), dueAt: due, closesAt: null };
		case 'assignment':
			return { opensAt: null, dueAt: due, closesAt: lastLateDay };
	}
}

/** planned: no questions yet. locked: not open yet. late: open, but it costs points. submitted: waits for a grade. */
export type WorkState = 'planned' | 'locked' | 'open' | 'late' | 'running' | 'submitted' | 'graded' | 'missed';

export function workState(work: { published: boolean; started: boolean; submitted: boolean; graded: boolean }, window: WorkWindow, now: Date): WorkState {
	if (work.graded) return 'graded';
	if (work.submitted) return 'submitted';
	if (work.started) return 'running';
	if (!work.published) return 'planned';
	if (window.closesAt && now > window.closesAt) return 'missed';
	if (window.opensAt && now < window.opensAt) return 'locked';
	return window.dueAt && now > window.dueAt ? 'late' : 'open';
}

/** Too late to score anything. A lab is still open then, because I need all of them to pass. */
export const scoresZero = ({ dueAt: due, closesAt }: WorkWindow, now: Date): boolean => due !== null && now > (closesAt ?? new Date(due.getTime() + LAST_LATE_DAY * DAY_MS));

export interface FinalScore {
	raw: Score;
	score: Score;
	halves: { written: Score; handson: Score } | null;
	deductions: Deduction[];
}

/** Adds up the points and applies the penalties. A timed test is on time if I started it on time. */
export function finalScore(
	work: { kind: WorkKind; timed: boolean; retake: boolean; items: readonly Item[] },
	attempt: { startedAt: Date; submittedAt: Date; hints: number },
	scores: readonly ItemScore[],
	due: Date | null
): FinalScore {
	const total = (list: readonly ItemScore[]): Score => percent(list.reduce((sum, { points }) => sum + points, 0), list.reduce((sum, { max }) => sum + max, 0));
	const penalties = {
		lateDays: due && work.kind !== 'exam' ? lateDays(due, work.timed ? attempt.startedAt : attempt.submittedAt) : 0,
		hints: work.kind === 'lab' ? attempt.hints : 0,
		retake: work.retake
	};
	const raw = total(scores);
	const half = (name: 'written' | 'handson'): ItemScore[] => scores.filter(({ itemId }) => work.items.find(({ id }) => id === itemId)?.half === name);
	const [written, handson] = [half('written'), half('handson')];
	if (written.length === 0 || handson.length === 0) return { raw, ...applyPenalties(raw, penalties), halves: null };
	// Each half of the exam counts the same, however many points it has
	const [one, two] = [total(written), total(handson)];
	const both = Math.floor((one + two) / 2);
	return { raw: both, ...applyPenalties(both, penalties), halves: { written: applyPenalties(one, penalties).score, handson: applyPenalties(two, penalties).score } };
}
