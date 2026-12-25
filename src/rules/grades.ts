import { DAY_MS } from './time.ts';

/**
 * Scores are whole hundredths of a percent: 7499 means 74.99.
 * Every division rounds down, so 74.99 can never become 75.
 */
export type Score = number;

export const FULL: Score = 10_000;
export const PASS: Score = 7_500;

export type Part = 'quiz' | 'lab' | 'assignment' | 'midterm' | 'final';
export type Half = 'written' | 'handson';

export const WEIGHTS: Record<Part, number> = { quiz: 15, lab: 25, assignment: 15, midterm: 15, final: 30 };
export const PARTS = Object.keys(WEIGHTS) as Part[];

export const LATE_PER_DAY: Score = 1_000;
export const LAST_LATE_DAY = 3;
export const HINT_COST: Score = 500;
export const RETAKE_LIMIT: Score = 8_000;
export const GRADERS_MAY_DIFFER: Score = 1_000;

/** Grades in hundredths too: 125 means 1.25. */
const SCALE: readonly (readonly [from: Score, grade: number])[] = [
	[9_700, 100],
	[9_400, 125],
	[9_100, 150],
	[8_800, 175],
	[8_500, 200],
	[8_200, 225],
	[7_900, 250],
	[7_600, 275],
	[PASS, 300]
];
export const FAILED = 500;
/** An average worse than this means a lighter next term. */
export const LIGHTEN_ABOVE = 250;

export const gradeFor = (total: Score): number => SCALE.find(([from]) => total >= from)?.[1] ?? FAILED;

export const showHundredths = (value: number): string => `${Math.trunc(value / 100)}.${String(value % 100).padStart(2, '0')}`;

const hundredths = (value: number): number => Math.round(value * 100);

/** Points can have up to two decimals, such as 1.5 of 2. */
export function percent(points: number, max: number): Score {
	const top = hundredths(max);
	if (!(top > 0)) throw new RangeError('A piece of work needs at least one point');
	const got = Math.min(Math.max(hundredths(points), 0), top);
	return Math.floor((got * FULL) / top);
}

/** Part of a day counts as a full day. */
export function lateDays(dueAt: Date, handedInAt: Date): number {
	return Math.max(0, Math.ceil((handedInAt.getTime() - dueAt.getTime()) / DAY_MS));
}

export interface Penalties {
	lateDays?: number;
	hints?: number;
	retake?: boolean;
}

export interface Deduction {
	points: Score;
	reason: string;
}

export function applyPenalties(raw: Score, { lateDays: late = 0, hints = 0, retake = false }: Penalties): { score: Score; deductions: Deduction[] } {
	const deductions: Deduction[] = [];
	let score = raw;
	const takeOff = (points: Score, reason: string): void => {
		const taken = Math.min(points, score);
		score -= taken;
		if (taken > 0) deductions.push({ points: taken, reason });
	};

	if (hints > 0) takeOff(hints * HINT_COST, `${hints} ${hints === 1 ? 'hint' : 'hints'}, 5 points each`);
	if (late > LAST_LATE_DAY) takeOff(FULL, `More than ${LAST_LATE_DAY} days late counts as zero`);
	else if (late > 0) takeOff(late * LATE_PER_DAY, `${late} ${late === 1 ? 'day' : 'days'} late, 10 points each`);
	if (retake && score > RETAKE_LIMIT) takeOff(score - RETAKE_LIMIT, 'A retake can score 80 at most');
	return { score, deductions };
}

/** Two graders. If they differ by more than 10 points, a third one decides and the middle score counts. */
export function combineGraders(totals: readonly Score[]): { score: Score | null; needsThird: boolean } {
	const [first, second, third] = totals;
	if (first === undefined || second === undefined) return { score: null, needsThird: false };
	if (Math.abs(first - second) <= GRADERS_MAY_DIFFER) return { score: Math.floor((first + second) / 2), needsThird: false };
	if (third === undefined) return { score: null, needsThird: true };
	return { score: [first, second, third].toSorted((a, b) => a - b)[1] ?? null, needsThird: false };
}

/** One graded piece of work, or one half of an exam. */
export interface WorkScore {
	id: string;
	part: Part;
	half?: Half | undefined;
	/** unwritten: there are no questions yet, so it can't count against me. missed: too late to score anything. */
	state: 'unwritten' | 'open' | 'missed' | 'handedIn';
	/** null while it waits for a grade. */
	score: Score | null;
}

export interface PartResult {
	part: Part;
	weight: number;
	counted: number;
	planned: number;
	average: Score | null;
}

export interface SubjectResult {
	parts: PartResult[];
	/** Average of the parts that have a score so far. Null until something is graded. */
	total: Score | null;
	/** Set when the term has ended and nothing waits. */
	grade: number | null;
	passed: boolean | null;
	handsOn: Score | null;
	labsMissing: string[];
	/** Waits for a grade. After the term, also work that never got its questions. */
	waiting: string[];
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * The total is one exact fraction, rounded down once at the very end.
 * Rounding every part first could turn a true 75 into 74.99.
 */
export function subjectResult(works: readonly WorkScore[], termEnded: boolean): SubjectResult {
	const waiting = works.filter(({ state, score }) => (state === 'handedIn' && score === null) || (termEnded && state === 'unwritten')).map(({ id }) => id);
	const parts = PARTS.map((part) => {
		const planned = works.filter((work) => work.part === part);
		const counted = planned.filter(({ state, score }) => score !== null || state === 'missed' || (termEnded && state === 'open'));
		const sum = counted.reduce((all, work) => all + (work.score ?? 0), 0);
		return { part, weight: WEIGHTS[part], planned: planned.length, counted: counted.length, sum };
	});

	const used = parts.filter((part) => part.counted > 0);
	const common = used.reduce((all, { counted }) => (all * counted) / gcd(all, counted), 1);
	const top = used.reduce((all, { weight, sum, counted }) => all + weight * sum * (common / counted), 0);
	const bottom = common * used.reduce((all, { weight }) => all + weight, 0);
	const total = used.length === 0 ? null : Math.floor(top / bottom);

	const handsOn = works.find((work) => work.part === 'final' && work.half === 'handson')?.score ?? null;
	const labsMissing = works.filter(({ part, state }) => part === 'lab' && state !== 'handedIn').map(({ id }) => id);
	const final = termEnded && waiting.length === 0;
	const passed = final ? total !== null && total >= PASS && handsOn !== null && handsOn >= PASS && labsMissing.length === 0 : null;

	return {
		parts: parts.map(({ part, weight, counted, planned, sum }) => ({ part, weight, counted, planned, average: counted === 0 ? null : Math.floor(sum / counted) })),
		total,
		grade: passed === null ? null : passed ? gradeFor(total ?? 0) : FAILED,
		passed,
		handsOn,
		labsMissing,
		waiting
	};
}

export interface Standing {
	/** Weighted by units and rounded against me: 2.501 shows as 2.51. */
	average: number | null;
	failed: number;
	lightenNextTerm: boolean;
	stopNewMaterial: boolean;
}

export function standing(subjects: readonly { grade: number; units: number }[]): Standing {
	const units = subjects.reduce((all, subject) => all + subject.units, 0);
	const sum = subjects.reduce((all, subject) => all + subject.grade * subject.units, 0);
	const failed = subjects.filter((subject) => subject.grade === FAILED).length;
	return {
		average: units === 0 ? null : Math.ceil(sum / units),
		failed,
		lightenNextTerm: sum > LIGHTEN_ABOVE * units,
		stopNewMaterial: failed >= 2
	};
}
