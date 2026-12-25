import type { Half } from './grades.ts';
import type { Item, ItemKind, KeyItem } from './scoring.ts';

/** Script-checked points a graded test needs, in percent. */
export const SCRIPT_SHARE = 60;

export interface SealedTest {
	id: string;
	practice: boolean;
	/** Only a practice test names these. For graded work they come from the timetable. */
	subject: string | null;
	kind: 'quiz' | 'lab' | null;
	title: string | null;
	retakeOf: string | null;
	instructions: string;
	timeLimitMin: number | null;
	folder: string | null;
	/** What a lab tests. Passing it raises these topics. */
	topicIds: string[];
	/** Everything I can see. */
	items: Item[];
	/** Everything I can't see until I've handed it in. */
	key: KeyItem[];
	maxPoints: number;
}

const KINDS: readonly ItemKind[] = ['choice', 'exact', 'number', 'check', 'open'];
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Reads a file from grading/sealed/ and splits it into questions and answers. Error messages never contain an answer. */
export function readSealed(data: unknown): { test: SealedTest; problems: string[] } {
	const problems: string[] = [];
	const source = isObject(data) ? data : {};
	const text = (name: string): string | null => {
		const value = source[name];
		if (value === undefined || value === null) return null;
		if (!isText(value)) problems.push(`"${name}" must be text`);
		return String(value);
	};
	const id = text('id') ?? '';
	if (!/^[a-z0-9][a-z0-9-]{2,60}$/.test(id)) problems.push('"id" must be small letters, digits and dashes');
	const practice = source['practice'] === true;
	const kind = text('kind');
	if (practice && (!text('title') || !text('subject') || (kind !== 'quiz' && kind !== 'lab'))) problems.push('A practice test needs a title, a subject, and "quiz" or "lab" as its kind');
	const limit = source['timeLimitMin'] ?? null;
	if (limit !== null && (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 180)) problems.push('"timeLimitMin" must be 1 to 180 minutes');
	const folder = text('folder');
	if (folder && !/^[a-z0-9-]+(\/[a-z0-9-]+)+$/.test(folder)) problems.push('"folder" must look like node/call-stack');
	const topics = source['topics'] ?? [];
	if (!Array.isArray(topics) || !topics.every(isText)) problems.push('"topics" must be a list of topic IDs');

	const items: Item[] = [];
	const key: KeyItem[] = [];
	const list = Array.isArray(source['items']) ? source['items'] : [];
	if (list.length === 0) problems.push('There are no questions');
	for (const [index, value] of list.entries()) {
		const item = isObject(value) ? value : {};
		const itemId = isText(item['id']) ? item['id'] : `question ${index + 1}`;
		const problem = (message: string): void => void problems.push(`${itemId}: ${message}`);
		if (!/^[a-z0-9-]{1,30}$/.test(itemId)) problem('needs an id with small letters, digits and dashes');
		if (items.some((other) => other.id === itemId)) problem('this id is used twice');
		const itemKind = KINDS.find((name) => name === item['kind']);
		if (!itemKind) problem(`the kind must be one of ${KINDS.join(', ')}`);
		const points = Number(item['points']);
		if (!(points > 0) || !Number.isInteger(points * 2)) problem('points must be above 0, in steps of 0.5');
		if (!isText(item['prompt'])) problem('has no question text');
		if (!isText(item['why'])) problem('has no explanation');
		const half = item['half'] ?? null;
		if (half !== null && half !== 'written' && half !== 'handson') problem('half must be written or handson');

		const choices = Array.isArray(item['choices']) ? item['choices'].map(String) : [];
		const answers = Array.isArray(item['answers']) ? item['answers'].map(String) : [];
		const rubric = (Array.isArray(item['rubric']) ? item['rubric'] : []).map((line) => ({ id: String(isObject(line) ? line['id'] : ''), points: Number(isObject(line) ? line['points'] : 0), text: String(isObject(line) ? line['text'] : '') }));
		if (itemKind === 'open') {
			if (rubric.length === 0) problem('an open question needs a rubric');
			if (rubric.some((line) => !line.id || !line.text || !(line.points > 0) || !Number.isInteger(line.points * 2))) problem('every rubric line needs an id, a text and points in steps of 0.5');
			if (new Set(rubric.map((line) => line.id)).size !== rubric.length) problem('two rubric lines have the same id');
			if (rubric.reduce((sum, line) => sum + line.points, 0) !== points) problem('the rubric points must add up to the points of the question');
		} else if (itemKind) {
			if (answers.length === 0 || answers.some((answer) => answer.trim() === '')) problem('has no answer');
			if (itemKind === 'choice' && (choices.length < 2 || new Set(choices).size !== choices.length || answers.some((answer) => !choices.includes(answer)))) problem('needs at least two different choices, and the answer must be one of them');
			if (itemKind === 'number' && answers.some((answer) => !Number.isFinite(Number(answer)))) problem('the answer must be a plain number');
			if (itemKind === 'check' && !folder) problem('a check needs a lab folder');
		}
		const tolerance = item['tolerance'] === undefined || item['tolerance'] === null ? null : Number(item['tolerance']);
		if (tolerance !== null && !(tolerance >= 0)) problem('the tolerance must be 0 or more');
		items.push({ id: itemId, kind: itemKind ?? 'open', points, prompt: String(item['prompt'] ?? ''), code: isText(item['code']) ? item['code'] : null, choices, half: half as Half | null });
		key.push({ id: itemId, answers, tolerance, why: String(item['why'] ?? ''), rubric });
	}

	return {
		test: {
			id,
			practice,
			subject: text('subject'),
			kind: kind === 'quiz' || kind === 'lab' ? kind : null,
			title: text('title'),
			retakeOf: text('retakeOf'),
			instructions: text('instructions') ?? '',
			timeLimitMin: limit === null ? null : Number(limit),
			folder,
			topicIds: Array.isArray(topics) ? topics.map(String) : [],
			items,
			key,
			maxPoints: items.reduce((sum, item) => sum + item.points, 0)
		},
		problems: [...new Set(problems)]
	};
}

/** Share of the points that a script can check, rounded down. */
export function scriptShare(items: readonly Item[]): number {
	const all = items.reduce((sum, item) => sum + item.points, 0);
	return all === 0 ? 0 : Math.floor((items.filter((item) => item.kind !== 'open').reduce((sum, item) => sum + item.points, 0) * 100) / all);
}
