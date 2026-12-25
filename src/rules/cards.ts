import { addDays, dayOfWeek, type LocalDate } from './time.ts';

/** Days until the next review. A right answer moves one step up, a wrong answer goes back to the start. */
export const INTERVALS = [1, 3, 7, 16, 35, 90] as const;

export interface CardSchedule {
	step: number;
	dueOn: LocalDate;
}

/** Weekdays, and one SQL problem on Tuesday and Thursday. */
const REVIEW_DAYS = { card: [1, 2, 3, 4, 5], sql: [2, 4] } as const;
export type CardKind = keyof typeof REVIEW_DAYS;

/** The day I get to see a card that is due on this date. */
export function reviewDay({ kind, dueOn }: { kind: CardKind; dueOn: LocalDate }): LocalDate {
	let date = dueOn;
	while (!REVIEW_DAYS[kind].some((day) => day === dayOfWeek(date))) date = addDays(date, 1);
	return date;
}

export const firstReview = (today: LocalDate): CardSchedule => ({ step: 0, dueOn: addDays(today, INTERVALS[0]) });

export function nextReview(step: number, right: boolean, today: LocalDate): CardSchedule {
	const next = right ? Math.min(step + 1, INTERVALS.length - 1) : 0;
	return { step: next, dueOn: addDays(today, INTERVALS[next]) };
}
