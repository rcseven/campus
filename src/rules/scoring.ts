import { combineGraders, percent, type Half, type Score } from './grades.ts';

export type ItemKind = 'choice' | 'exact' | 'number' | 'check' | 'open';

/** A question as I see it. The answer is in KeyItem. */
export interface Item {
	id: string;
	kind: ItemKind;
	points: number;
	prompt: string;
	code: string | null;
	choices: string[];
	half: Half | null;
}

export interface RubricLine {
	id: string;
	points: number;
	text: string;
}

export interface KeyItem {
	id: string;
	answers: string[];
	tolerance: number | null;
	why: string;
	rubric: RubricLine[];
}

export interface CheckLine {
	ok: boolean;
	name: string;
}

export interface LostPoints {
	points: number;
	/** The rubric line, or what the script checked. */
	rule: string;
	/** The part of my answer that missed it. */
	quote: string;
}

export interface ItemScore {
	itemId: string;
	points: number;
	max: number;
	by: 'script' | 'graders';
	lost: LostPoints[];
}

/** What one grader returns. Points per rubric line, with the words from my answer that missed it. */
export interface GraderSheet {
	items: { id: string; lines: { id: string; points: number; quote: string }[] }[];
}

export const NOTHING = '(no answer)';

const tidy = (text: string): string => text.normalize('NFKC').replace(/[\s,;]+/g, ' ').trim().toLowerCase();

/** Accepts 1,500 and 1_500 and "1500 ms". The question says which unit it wants. */
export function readNumber(text: string): number | null {
	const match = /^[~≈]?\s*(-?\d[\d,_ ]*(?:\.\d+)?|-?\.\d+)/.exec(text.trim());
	if (!match?.[1]) return null;
	const value = Number(match[1].replace(/[,_ ]/g, ''));
	return Number.isFinite(value) ? value : null;
}

/** What the script makes of a typed number. The page shows it at once, so a slip like "100 / 2 = 50" costs no points. */
export function howRead(item: Item, answer: string): { text: string; isNumber: boolean } | null {
	if (item.kind !== 'number' || answer.trim() === '') return null;
	const value = readNumber(answer);
	return value === null ? { text: 'but this is not a number', isNumber: false } : { text: `read as ${value}`, isNumber: true };
}

function isRight(item: Item, key: KeyItem, answer: string, checks: readonly CheckLine[]): boolean {
	switch (item.kind) {
		case 'choice':
			return key.answers.includes(answer);
		case 'exact':
			return key.answers.some((right) => tidy(right) === tidy(answer));
		case 'number': {
			const given = readNumber(answer);
			return given !== null && key.answers.some((right) => Math.abs(given - Number(right)) <= (key.tolerance ?? 0));
		}
		case 'check':
			return key.answers.every((name) => checks.some((line) => line.ok && line.name === name));
		case 'open':
			return false;
	}
}

/** Scores everything a script can check. Open answers are left out, because they need graders. */
export function scoreByScript(items: readonly Item[], key: readonly KeyItem[], answers: Readonly<Record<string, string>>, checks: readonly CheckLine[], shown: readonly string[]): ItemScore[] {
	const keys = new Map(key.map((entry) => [entry.id, entry]));
	return items.flatMap((item): ItemScore[] => {
		const entry = keys.get(item.id);
		if (!entry) throw new Error(`Question ${item.id} has no answer key`);
		if (shown.includes(item.id)) return [{ itemId: item.id, points: 0, max: item.points, by: 'script', lost: [{ points: item.points, rule: 'The full answer was shown', quote: 'show me' }] }];
		if (item.kind === 'open') return [];
		const answer = answers[item.id]?.trim() ?? '';
		const right = (item.kind === 'check' || answer !== '') && isRight(item, entry, answer, checks);
		if (right) return [{ itemId: item.id, points: item.points, max: item.points, by: 'script', lost: [] }];
		const failed = entry.answers.filter((name) => !checks.some((line) => line.ok && line.name === name));
		const lost = item.kind === 'check' ? { rule: `Check: ${failed.join(', ')}`, quote: 'The check failed' } : { rule: 'Not the right answer', quote: answer || NOTHING };
		return [{ itemId: item.id, points: 0, max: item.points, by: 'script', lost: [{ points: item.points, ...lost }] }];
	});
}

const isHalfPoint = (value: number): boolean => Number.isInteger(value * 2);

/** Returns what is wrong with a grader's sheet. A grader can't skip a line or take points off without a quote. */
export function sheetProblems(sheet: GraderSheet, items: readonly Item[], key: readonly KeyItem[], answers: Readonly<Record<string, string>>): string[] {
	const problems: string[] = [];
	for (const item of items) {
		const given = sheet.items?.find(({ id }) => id === item.id);
		if (!given) {
			problems.push(`${item.id} is missing`);
			continue;
		}
		for (const line of key.find(({ id }) => id === item.id)?.rubric ?? []) {
			const score = given.lines?.find(({ id }) => id === line.id);
			if (!score) problems.push(`${item.id}, line ${line.id} is missing`);
			else if (typeof score.points !== 'number' || !isHalfPoint(score.points) || score.points < 0 || score.points > line.points) problems.push(`${item.id}, line ${line.id}: points must be 0 to ${line.points}, in steps of 0.5`);
			else if (score.points < line.points && !score.quote?.trim()) problems.push(`${item.id}, line ${line.id}: points were taken off without a quote`);
			else if (score.points > 0 && !(answers[item.id] ?? '').trim()) problems.push(`${item.id}, line ${line.id}: points for an empty answer`);
		}
	}
	return problems;
}

export interface GradedOpen {
	needsThird: boolean;
	/** Each grader's total out of 100. */
	totals: Score[];
	scores: ItemScore[];
}

/** Two graders: the average of each rubric line. Three graders: the sheet with the middle total. */
export function gradeOpen(sheets: readonly GraderSheet[], items: readonly Item[], key: readonly KeyItem[]): GradedOpen {
	const max = items.reduce((sum, item) => sum + item.points, 0);
	const given = (sheet: GraderSheet, itemId: string, lineId: string) => sheet.items.find(({ id }) => id === itemId)?.lines.find(({ id }) => id === lineId) ?? { points: 0, quote: NOTHING };
	const rubric = (itemId: string): RubricLine[] => key.find(({ id }) => id === itemId)?.rubric ?? [];
	const totals = sheets.map((sheet) => percent(items.reduce((sum, item) => sum + rubric(item.id).reduce((all, line) => all + given(sheet, item.id, line.id).points, 0), 0), max));

	const { score, needsThird } = combineGraders(totals);
	if (score === null) return { needsThird, totals, scores: [] };
	const used = totals.length >= 3 && Math.abs((totals[0] ?? 0) - (totals[1] ?? 0)) > 1_000 ? sheets.filter((_, index) => totals[index] === score).slice(0, 1) : sheets.slice(0, 2);

	const scores = items.map((item): ItemScore => {
		const lost: LostPoints[] = [];
		let points = 0;
		for (const line of rubric(item.id)) {
			const marks = used.map((sheet) => given(sheet, item.id, line.id));
			const average = marks.reduce((sum, mark) => sum + mark.points, 0) / marks.length;
			const strictest = marks.toSorted((a, b) => a.points - b.points)[0];
			points += average;
			if (average < line.points) lost.push({ points: line.points - average, rule: line.text, quote: strictest?.quote || NOTHING });
		}
		return { itemId: item.id, points, max: item.points, by: 'graders', lost };
	});
	return { needsThird: false, totals, scores };
}
