import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from 'mongodb';
import { CAMPUS_DIR } from '../config.ts';
import { SCHEMA_VERSION } from './client.ts';

export interface Migration {
	/** Must be safe to run again, because a crash can stop it halfway. */
	up(db: Db): Promise<void>;
}

const FOLDER = join(CAMPUS_DIR, 'migrations');

async function migrations(): Promise<{ version: number; name: string }[]> {
	const files = (await readdir(FOLDER)).filter((name) => /^\d{3}-.+\.ts$/.test(name)).toSorted();
	const list = files.map((name) => ({ version: Number(name.slice(0, 3)), name }));
	list.forEach(({ version, name }, index) => {
		if (version !== index + 1) throw new Error(`${name} should have number ${index + 1}`);
	});
	if (list.length !== SCHEMA_VERSION) throw new Error(`There are ${list.length} migrations, but SCHEMA_VERSION is ${SCHEMA_VERSION}`);
	return list;
}

/** Runs the missing migrations in order and returns their names. Make a backup first. */
export async function migrate(db: Db): Promise<string[]> {
	const meta = db.collection<{ _id: string; version?: number }>('meta');
	const current = (await meta.findOne({ _id: 'schema' }))?.version ?? 0;
	const done: string[] = [];
	for (const { version, name } of await migrations()) {
		if (version <= current) continue;
		const { default: migration } = (await import(join(FOLDER, name))) as { default: Migration };
		await migration.up(db);
		await meta.updateOne({ _id: 'schema' }, { $set: { version, at: new Date() } }, { upsert: true });
		done.push(name);
	}
	return done;
}
