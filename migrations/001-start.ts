import type { IndexSpecification } from 'mongodb';
import type { Migration } from '../src/db/migrate.ts';

/** Every collection with the indexes its queries need. */
const collections: Record<string, IndexSpecification[]> = {
	topics: [{ order: 1 }],
	terms: [],
	events: [{ term: 1, startsAt: 1 }],
	busy: [{ term: 1 }],
	changes: [{ busyId: 1 }],
	cards: [{ deletedAt: 1, dueOn: 1 }],
	sessions: [{ at: 1 }],
	assessments: [{ term: 1, subject: 1 }],
	attempts: [{ assessmentId: 1, startedAt: 1 }],
	keys: [],
	grades: [{ term: 1 }],
	checks: [{ assessmentId: 1, at: 1 }],
	inbox: [{ doneAt: 1, at: 1 }],
	placements: [],
	meta: []
};

export default {
	async up(db) {
		const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name));
		for (const [name, indexes] of Object.entries(collections)) {
			if (!existing.has(name)) await db.createCollection(name);
			for (const index of indexes) await db.collection(name).createIndex(index);
		}
	}
} satisfies Migration;
