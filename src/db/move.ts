import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db, MongoClient } from 'mongodb';
import { showAddress, UserError, type Config } from '../config.ts';
import { backup, dropDatabase, dumpTested, runTool, type BackupResult } from './backup.ts';
import { connect, isEmpty } from './client.ts';
import { differences, fingerprint } from './hash.ts';
import { createStore } from './store.ts';

async function serverId(client: MongoClient): Promise<string> {
	const hello = await client.db('admin').command({ hello: 1 });
	return String(hello['topologyVersion']?.processId ?? hello['me']);
}

const versionOf = async (client: MongoClient): Promise<number[]> => String((await client.db('admin').command({ buildInfo: 1 }))['version']).split('.').map(Number);

/** Puts new values into .env and keeps every other line as it is. */
export async function changeSettings(envFile: string, values: Record<string, string>): Promise<{ apply(): Promise<void> }> {
	const lines = (await readFile(envFile, 'utf8')).split('\n');
	for (const [name, value] of Object.entries(values)) {
		const line = `${name}=${/[\s#"']/.test(value) ? JSON.stringify(value) : value}`;
		const index = lines.findIndex((text) => text.startsWith(`${name}=`));
		if (index === -1) lines.unshift(line);
		else lines[index] = line;
	}
	const next = `${envFile}.new`;
	await writeFile(next, lines.join('\n'), { mode: 0o600 });
	await chmod(next, 0o600);
	return { apply: () => rename(next, envFile) };
}

export interface MoveResult {
	backup: BackupResult;
	from: string;
	to: string;
}

/**
 * Copies everything to another server and switches only if every collection matches.
 * The old database stays as a read-only copy.
 */
export async function moveDatabase(config: Config, db: Db, target: { uri: string; dbName?: string }): Promise<MoveResult> {
	const targetName = target.dbName ?? config.dbName;
	const client = await connect(target.uri, 10_000);
	try {
		const targetDb = client.db(targetName);
		if (targetName === db.databaseName && (await serverId(client)) === (await serverId(db.client))) throw new UserError('That is the database you already use');

		const [from, to] = [await versionOf(db.client), await versionOf(client)];
		const older = (to[0] ?? 0) - (from[0] ?? 0) || (to[1] ?? 0) - (from[1] ?? 0);
		if (older < 0) throw new UserError(`The new server runs MongoDB ${to.join('.')}, which is older than ${from.join('.')}. Moving to an older version isn't supported`);

		const empty = await isEmpty(targetDb);
		if (!empty && !(await createStore(client, targetDb).meta.get('lock'))) throw new UserError(`"${targetName}" at ${showAddress(target.uri)} already holds data. Only an empty database, or an old copy of this one, can be replaced`);

		const saved = await backup(config, db);
		if (!empty) {
			// Another name than normal backups, so the 14-day clean-up never confuses the two
			const at = new Date();
			const file = join(config.backupDir, `old-copy-${at.toISOString().replaceAll(':', '')}.gz`);
			await dumpTested({ ...config, mongoUri: target.uri, dbName: targetName }, targetDb, file);
			await dropDatabase(targetDb, { dbName: targetName, file, at });
		}

		await runTool(config, 'mongorestore', target.uri, [`--archive=${saved.file}`, '--gzip', `--nsInclude=${db.databaseName}.*`, `--nsFrom=${db.databaseName}.*`, `--nsTo=${targetName}.*`]);
		const wrong = differences(saved.print, await fingerprint(targetDb));
		if (wrong.length > 0) throw new UserError(`Nothing was switched, because the copy differs: ${wrong.join('; ')}`);
		// The backup itself writes one line into meta, so everything else must be the same as before
		const live = await fingerprint(db);
		const changed = differences({ ...saved.print, meta: live['meta'] ?? { count: 0, sha256: '', indexes: [] } }, live);
		if (changed.length > 0) throw new UserError(`Nothing was switched, because the data changed during the move: ${changed.join('; ')}. Close the web app and try again`);

		const settings = await changeSettings(config.envFile, { MONGODB_URI: target.uri, DB_NAME: targetName });
		const { at, file, sha256, copy, copyProblem } = saved;
		await createStore(client, targetDb).meta.save({ id: 'backup', at, file, sha256, copy, copyProblem });
		await createStore(db.client, db).meta.save({ id: 'lock', movedTo: `"${targetName}" at ${showAddress(target.uri)}`, at: new Date() });
		await settings.apply();
		return { backup: saved, from: `"${db.databaseName}" at ${showAddress(config.mongoUri)}`, to: `"${targetName}" at ${showAddress(target.uri)}` };
	} finally {
		await client.close();
	}
}
