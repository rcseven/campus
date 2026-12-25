import type { Campus } from './campus.ts';

/**
 * A readable copy of my progress for git. It never holds an answer key, and leaves out the questions
 * of any test I haven't handed in, because I read this file when I commit.
 */
export async function exportProgress(campus: Campus): Promise<string> {
	const { store } = campus;
	const [terms, topics, cards, sessions, events, busy, changes, assessments, attempts, grades, inbox, placements] = await Promise.all([
		store.terms.list({}, { sort: 'startsOn' }),
		store.topics.list({}, { sort: 'order' }),
		store.cards.list({}, { sort: 'createdAt' }),
		store.sessions.list({}, { sort: 'at' }),
		store.events.list({}, { sort: 'startsAt' }),
		store.busy.list({}, { sort: 'createdAt' }),
		store.changes.list({}, { sort: 'at' }),
		store.assessments.list(),
		store.attempts.list({}, { sort: 'startedAt' }),
		store.grades.list({}, { sort: 'gradedAt' }),
		store.inbox.list({}, { sort: 'at' }),
		store.placements.list()
	]);
	const handedIn = new Set(attempts.filter((attempt) => attempt.submittedAt).map((attempt) => attempt.assessmentId));
	const data = {
		note: 'Written by ./study export at the end of each session. The real data is in the database and its backups.',
		placements: placements.map(({ track, name, takenOn, score, startAt }) => ({ track, name, takenOn, score, startAt })),
		terms,
		topics: topics.filter((topic) => topic.level > 0 || topic.evidence.length > 0).map(({ id, title, level, target, assisted, redoOn, evidence }) => ({ id, title, level, target, assisted, redoOn, evidence })),
		grades: grades.map((grade) => ({ ...grade, title: assessments.find(({ id }) => id === grade.assessmentId)?.title })),
		handedIn: attempts
			.filter((attempt) => attempt.submittedAt)
			.map(({ assessmentId, startedAt, submittedAt, hints, shown, sha256, answers }) => ({ assessmentId, startedAt, submittedAt, hints, shown, sha256, answers })),
		questions: assessments.filter(({ id }) => handedIn.has(id)).map(({ id, title, items }) => ({ id, title, items: items.map(({ id: itemId, kind, points, prompt }) => ({ id: itemId, kind, points, prompt })) })),
		sessions,
		attendance: events.filter((event) => event.status !== 'planned' || event.moves > 0).map(({ id, title, startsAt, firstStartsAt, status, moves }) => ({ id, title, startsAt, firstStartsAt, status, moves })),
		busy,
		changes: changes.map(({ at, summary, undoneAt }) => ({ at, summary, undoneAt })),
		cards,
		inbox
	};
	return `${JSON.stringify(data, null, '\t')}\n`;
}
