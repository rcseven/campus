import { showHundredths } from '../rules/grades.ts';
import { showTime } from '../rules/time.ts';
import type { Campus } from './campus.ts';
import { listWork, reviewWork, type ReviewItem, type WorkView } from './work.ts';

/** A code block with a fence that is longer than any in the text. */
function block(text: string, language = ''): string {
	const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([ticks]) => ticks.length));
	const fence = '`'.repeat(longest + 1);
	return `${fence}${language}\n${text.trimEnd()}\n${fence}`;
}

const points = (value: number): string => `${value} ${value === 1 ? 'point' : 'points'}`;

function question(view: WorkView, { id, answer, right, why, score }: ReviewItem): string {
	const item = view.work.items.find((entry) => entry.id === id);
	const lost = (score?.lost ?? []).map((line) => `- **${points(line.points)}:** ${line.rule}. My answer: "${line.quote.replace(/\s+/g, ' ')}"`);
	return [
		`## ${id}: ${score?.points ?? 0} of ${points(item?.points ?? 0)}`,
		item?.prompt ?? '',
		...(item?.code ? [block(item.code)] : []),
		...(item?.kind === 'check' ? [] : [`My answer:\n\n${block(answer || '(no answer)')}`]),
		...(lost.length > 0 ? [`Lost points:\n\n${lost.join('\n')}`] : []),
		...(lost.length > 0 && right.length > 0 ? [`Right: ${right.join(' or ')}`] : []),
		...(why ? [`Why: ${why}`] : [])
	].join('\n\n');
}

/** One readable file for each grade, by its path in grading/results/. Only graded work is in here. */
export async function resultFiles(campus: Campus): Promise<Map<string, string>> {
	const { timeZone } = campus.config;
	const files = new Map<string, string>();
	for (const term of await campus.store.terms.list({}, { sort: 'startsOn' }))
		for (const view of await listWork(campus, term.term)) {
			const { work, attempt, grade } = view;
			if (!grade || !attempt?.submittedAt || work.practice) continue;
			const review = await reviewWork(campus, work.id);
			const facts = [
				`**Score: ${showHundredths(grade.score)}**`,
				`Handed in ${showTime(attempt.submittedAt, timeZone)}, graded ${showTime(grade.gradedAt, timeZone)}.`,
				...grade.deductions.map((line) => `Penalty: ${line.reason}, ${showHundredths(line.points)} points. Before penalties: ${showHundredths(grade.raw)}.`),
				...grade.history.map((entry) => `Before the appeal: ${showHundredths(entry.score)}. ${entry.why}`)
			];
			files.set(`term-${term.term}/${work.id}.md`, `${[`# ${work.title}`, ...facts, ...review.map((entry) => question(view, entry))].join('\n\n')}\n`);
		}
	return files;
}
