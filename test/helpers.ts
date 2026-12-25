import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import type { Db, MongoClient } from 'mongodb';
import { readConfig, type Config } from '../src/config.ts';
import { dropDatabase } from '../src/db/backup.ts';
import { connect, SCHEMA_VERSION } from '../src/db/client.ts';
import { migrate } from '../src/db/migrate.ts';
import { createStore, type Store } from '../src/db/store.ts';
import type { Campus } from '../src/services/campus.ts';

export const TEST_URI = process.env['TEST_MONGODB_URI'] ?? 'mongodb://127.0.0.1:27027/?replicaSet=rs0';

export interface TestCampus {
	config: Config;
	client: MongoClient;
	db: Db;
	store: Store;
	folder: string;
	/** Another scratch database, removed at the end. */
	other(name: string): Db;
}

/**
 * Every test file gets its own database and folder, so the files can run at the same time.
 * Restoring all 15 collections is slow, so the backup tests use a small database with three.
 */
export async function testCampus(name: string, { small = false } = {}): Promise<TestCampus> {
	const id = `${name}_${process.pid}`;
	const folder = await mkdtemp(join(tmpdir(), `campus-${id}-`));
	const client = await connect(TEST_URI, 3_000);
	const db = client.db(`study_test_${id}`);
	const used = [db];
	const other = (label: string): Db => {
		const extra = client.db(`study_move_test_${id}_${label}`);
		used.push(extra);
		return extra;
	};
	after(async () => {
		for (const database of used) await dropDatabase(database);
		await client.close();
		await rm(folder, { recursive: true, force: true });
	});
	const store = createStore(client, db);
	if (small) {
		await db.createCollection('sessions');
		await db.collection('cards').createIndex({ dueOn: 1 });
		await store.meta.save({ id: 'schema', version: SCHEMA_VERSION });
	} else {
		await migrate(db);
	}
	const config: Config = {
		...readConfig({ MONGODB_URI: TEST_URI, DB_NAME: db.databaseName, SCRATCH_URI: TEST_URI, BACKUP_DIR: join(folder, 'backups'), BACKUP_COPY_DIR: join(folder, 'copies') }),
		envFile: join(folder, '.env'),
		courseDir: join(folder, 'course')
	};
	return { config, client, db, store, folder, other };
}

/** A campus with a clock the test controls. */
export function withClock(base: TestCampus, start: string): Campus & { set(time: string): void } {
	let now = new Date(start);
	return {
		store: base.store,
		config: base.config,
		now: () => now,
		set(time) {
			now = new Date(time);
		}
	};
}
