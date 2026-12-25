// The only file the services use to reach the database. It says what the app needs, not how MongoDB does it.
import { randomUUID } from 'node:crypto';
import type { ClientSession, Collection, Db, Filter, MongoClient } from 'mongodb';
import type { CourseEvent } from '../rules/schedule.ts';
import type { Assessment, Attempt, Busy, Card, CheckRun, Grade, InboxItem, Meta, Placement, ScheduleChange, SealedKey, StudySession, Term, Topic } from './types.ts';

type Match<V> = V | { from: V; upTo?: V } | { upTo: V } | { in: readonly V[] };
export type Where<T> = { [K in keyof T]?: Match<T[K]> };

export interface Table<T extends { id: string }> {
	get(id: string): Promise<T | null>;
	list(where?: Where<T>, options?: { sort?: keyof T & string; newestFirst?: boolean; limit?: number }): Promise<T[]>;
	count(where?: Where<T>): Promise<number>;
	add(...rows: T[]): Promise<void>;
	/** Writes the whole row, new or not. */
	save(...rows: T[]): Promise<void>;
	/** Changes a row only if it still looks as expected. Returns false if someone else was faster. */
	change(id: string, expected: Partial<T>, patch: Partial<T>): Promise<boolean>;
}

export interface Store {
	topics: Table<Topic>;
	terms: Table<Term>;
	events: Table<CourseEvent>;
	busy: Table<Busy>;
	changes: Table<ScheduleChange>;
	cards: Table<Card>;
	sessions: Table<StudySession>;
	assessments: Table<Assessment>;
	attempts: Table<Attempt>;
	keys: Table<SealedKey>;
	grades: Table<Grade>;
	checks: Table<CheckRun>;
	inbox: Table<InboxItem>;
	placements: Table<Placement>;
	meta: Table<Meta>;
	/** All or nothing. Everything inside must use the store it is given. */
	tx<T>(work: (store: Store) => Promise<T>): Promise<T>;
}

export const TABLES = ['topics', 'terms', 'events', 'busy', 'changes', 'cards', 'sessions', 'assessments', 'attempts', 'keys', 'grades', 'checks', 'inbox', 'placements', 'meta'] as const;

export const newId = (): string => randomUUID();

type Doc = { _id: string };

const isMatch = (value: unknown): value is { from?: unknown; upTo?: unknown; in?: unknown } =>
	typeof value === 'object' && value !== null && !(value instanceof Date) && !Array.isArray(value) && ('from' in value || 'upTo' in value || 'in' in value);

function toFilter(where: Record<string, unknown>): Filter<Doc> {
	const filter: Record<string, unknown> = {};
	for (const [field, value] of Object.entries(where)) {
		if (value === undefined) continue;
		const key = field === 'id' ? '_id' : field;
		if (!isMatch(value)) filter[key] = { $eq: value };
		else if ('in' in value) filter[key] = { $in: value.in };
		else filter[key] = { ...('from' in value ? { $gte: value.from } : {}), ...('upTo' in value ? { $lte: value.upTo } : {}) };
	}
	return filter as Filter<Doc>;
}

/**
 * MongoDB can only do one thing at a time in a transaction. Calls that come together, such as in Promise.all,
 * wait in line here. After the transaction has ended, nothing that is still waiting may run.
 */
class Line {
	#last: Promise<unknown> = Promise.resolve();
	#ended = false;

	run<T>(work: () => Promise<T>): Promise<T> {
		const next = this.#last.then(() => {
			if (this.#ended) throw new Error('This transaction has already ended');
			return work();
		});
		this.#last = next.catch(() => {});
		return next;
	}

	async end(): Promise<void> {
		this.#ended = true;
		await this.#last;
	}
}

interface Transaction {
	session: ClientSession;
	line: Line;
}

function table<T extends { id: string }>(collection: Collection<Doc>, transaction: Transaction | undefined): Table<T> {
	const options = transaction ? { session: transaction.session } : {};
	const run = <R>(work: () => Promise<R>): Promise<R> => (transaction ? transaction.line.run(work) : work());
	const toRow = ({ _id, ...rest }: Doc): T => ({ id: _id, ...rest }) as unknown as T;
	const toDoc = ({ id, ...rest }: T): Doc => ({ _id: id, ...rest });
	return {
		async get(id) {
			const doc = await run(() => collection.findOne({ _id: id }, options));
			return doc ? toRow(doc) : null;
		},
		async list(where = {}, { sort = 'id', newestFirst = false, limit = 0 } = {}) {
			const order = newestFirst ? -1 : 1;
			const docs = await run(() =>
				collection
					.find(toFilter(where), options)
					.sort(sort === 'id' ? { _id: order } : { [sort]: order, _id: order })
					.limit(limit)
					.toArray()
			);
			return docs.map(toRow);
		},
		count: (where = {}) => run(() => collection.countDocuments(toFilter(where), options)),
		async add(...rows) {
			if (rows.length > 0) await run(() => collection.insertMany(rows.map(toDoc), options));
		},
		async save(...rows) {
			if (rows.length === 0) return;
			await run(() =>
				collection.bulkWrite(
					rows.map((row) => ({ replaceOne: { filter: { _id: row.id }, replacement: toDoc(row), upsert: true } })),
					options
				)
			);
		},
		async change(id, expected, patch) {
			const { matchedCount } = await run(() => collection.updateOne({ ...toFilter(expected), _id: id }, { $set: patch as Partial<Doc> }, options));
			return matchedCount === 1;
		}
	};
}

export function createStore(client: MongoClient, db: Db, transaction?: Transaction): Store {
	const tables = Object.fromEntries(TABLES.map((name) => [name, table(db.collection<Doc>(name), transaction)])) as unknown as Omit<Store, 'tx'>;
	return {
		...tables,
		tx(work) {
			// A transaction inside a transaction is the same one
			if (transaction) return work(createStore(client, db, transaction));
			return client.withSession((session) =>
				session.withTransaction(async () => {
					const line = new Line();
					try {
						return await work(createStore(client, db, { session, line }));
					} finally {
						await line.end();
					}
				})
			);
		}
	};
}
