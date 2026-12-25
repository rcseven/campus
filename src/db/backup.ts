import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import type { Db } from 'mongodb';
import { UserError, type Config } from '../config.ts';
import { backupName, isBackup, oldBackups } from '../rules/retention.ts';
import { localDate } from '../rules/time.ts';
import { connect, isEmpty } from './client.ts';
import { differences, fingerprint, type Fingerprint } from './hash.ts';
import { createStore } from './store.ts';

type BackupConfig = Pick<Config, 'mongoUri' | 'dbName' | 'timeZone' | 'toolsDir' | 'backupDir' | 'backupCopyDir' | 'scratchUri'>;

export interface BackupProof {
	dbName: string;
	file: string;
	at: Date;
}

export interface BackupResult extends BackupProof {
	sha256: string;
	/** The second copy, or why there is none. */
	copy: string | null;
	copyProblem: string | null;
	print: Fingerprint;
	/** Old backups that were cleaned up. */
	removed: string[];
}

const SCRATCH = /^study_(test|restore_test|move_test)(_[a-z0-9]+)*$/;
const HOUR_MS = 3_600_000;

/** The only place that can drop a database. Real data needs a tested backup from the past hour. */
export async function dropDatabase(db: Db, proof: BackupProof | null = null, now = new Date()): Promise<void> {
	const proven = proof !== null && proof.dbName === db.databaseName && now.getTime() - proof.at.getTime() < HOUR_MS && existsSync(proof.file);
	if (!SCRATCH.test(db.databaseName) && !proven) throw new Error(`Refusing to drop "${db.databaseName}" without a tested backup from the past hour`);
	await db.dropDatabase();
}

/** The address can hold a password, so it goes through a private file. Other programs can read a command line. */
export async function runTool(config: Pick<Config, 'toolsDir'>, tool: 'mongodump' | 'mongorestore', uri: string, args: string[]): Promise<void> {
	const path = join(config.toolsDir, tool);
	if (!existsSync(path)) throw new UserError(`${tool} is missing in ${config.toolsDir}. Set MONGO_TOOLS_DIR to its folder`);
	const folder = await mkdtemp(join(tmpdir(), 'campus-'));
	try {
		const settings = join(folder, 'tool.yaml');
		await writeFile(settings, `uri: ${JSON.stringify(uri)}\n`, { mode: 0o600 });
		await promisify(execFile)(path, [`--config=${settings}`, ...args], { maxBuffer: 10_000_000 });
	} catch (error) {
		const lines = String((error as { stderr?: string }).stderr ?? error).trim().split('\n');
		throw new Error(`${tool} failed: ${lines.slice(-5).join('\n')}`);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

export async function hashFile(path: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk as Uint8Array);
	return hash.digest('hex');
}

/** Restores a file into a scratch database, hands it to `use`, and always removes it again. */
export async function withRestored<T>(config: Pick<Config, 'toolsDir' | 'scratchUri'>, file: string, fromDb: string, use: (db: Db) => Promise<T>): Promise<T> {
	const client = await connect(config.scratchUri);
	const scratch = client.db(`study_restore_test_${randomBytes(6).toString('hex')}`);
	try {
		await runTool(config, 'mongorestore', config.scratchUri, [`--archive=${file}`, '--gzip', `--nsInclude=${fromDb}.*`, `--nsFrom=${fromDb}.*`, `--nsTo=${scratch.databaseName}.*`]);
		return await use(scratch);
	} finally {
		await dropDatabase(scratch);
		await client.close();
	}
}

export const totalDocuments = (print: Fingerprint): number => Object.values(print).reduce((sum, { count }) => sum + count, 0);

const TRIES = 3;

/** Dumps a database, restores the dump into a scratch database, and keeps the file only if every collection matches. */
export async function dumpTested(config: BackupConfig, db: Db, file: string): Promise<Fingerprint> {
	const partial = `${file}.partial`;
	try {
		let print: Fingerprint | null = null;
		for (let attempt = 1; !print; attempt++) {
			const before = await fingerprint(db);
			await runTool(config, 'mongodump', config.mongoUri, [`--db=${db.databaseName}`, `--archive=${partial}`, '--gzip']);
			// Someone saved an answer during the dump. That's fine, but then this dump proves nothing
			if (differences(before, await fingerprint(db)).length === 0) print = before;
			else if (attempt === TRIES) throw new UserError('The data kept changing during the backup. Close the web app and try again');
		}
		const expected = print;
		const wrong = await withRestored(config, partial, db.databaseName, async (restored) => differences(expected, await fingerprint(restored)));
		if (wrong.length > 0) throw new Error(`The backup was thrown away because the restored copy differs: ${wrong.join('; ')}`);
		await rename(partial, file);
		return expected;
	} finally {
		await rm(partial, { force: true });
	}
}

/** Two backups in the same second must not overwrite each other. */
function freeName(folder: string, now: Date, timeZone: string): string {
	for (let at = now; ; at = new Date(at.getTime() + 1_000)) {
		const file = join(folder, backupName(localDate(at, timeZone), at.toLocaleTimeString('en-GB', { timeZone })));
		if (!existsSync(file)) return file;
	}
}

/** The normal backup: tested, copied to a second place, and old files cleaned up. */
export async function backup(config: BackupConfig, db: Db, now = new Date()): Promise<BackupResult> {
	await mkdir(config.backupDir, { recursive: true });
	const file = freeName(config.backupDir, now, config.timeZone);
	const print = await dumpTested(config, db, file);
	const sha256 = await hashFile(file);
	const folders = [config.backupDir];
	let copy: string | null = null;
	let copyProblem: string | null = null;
	if (config.backupCopyDir) {
		try {
			copy = await copyBackup(file, config.backupCopyDir, sha256);
			folders.push(config.backupCopyDir);
		} catch (error) {
			// The first copy is good, so this is a warning and not a failed backup
			copyProblem = error instanceof Error ? error.message : String(error);
		}
	}
	const removed = await prune(folders, now, config.timeZone);
	const line = { at: now, file, sha256, copy, copyProblem };
	await createStore(db.client, db).meta.save({ id: 'backup', ...line });
	return { dbName: db.databaseName, print, removed, ...line };
}

async function copyBackup(file: string, folder: string, sha256: string): Promise<string> {
	await mkdir(folder, { recursive: true });
	const copy = join(folder, basename(file));
	await copyFile(file, copy);
	if ((await hashFile(copy)) !== sha256) throw new Error(`The second copy in ${folder} is damaged`);
	return copy;
}

async function prune(folders: string[], now: Date, timeZone: string): Promise<string[]> {
	const removed: string[] = [];
	for (const folder of folders) {
		for (const name of oldBackups(await readdir(folder), now, timeZone)) {
			await rm(join(folder, name));
			removed.push(join(folder, name));
		}
	}
	return removed;
}

/** The newest backup here, or else the newest second copy. A new Mac only has those. */
export async function newestBackup({ backupDir, backupCopyDir }: Pick<Config, 'backupDir' | 'backupCopyDir'>): Promise<string | null> {
	for (const folder of [backupDir, backupCopyDir]) {
		const newest = folder && existsSync(folder) ? (await readdir(folder)).filter(isBackup).toSorted().at(-1) : undefined;
		if (folder && newest) return join(folder, newest);
	}
	return null;
}

export interface BackupCheck {
	print: Fingerprint;
	/** How it differs from the live data. */
	changes: string[];
}

/** Restores a backup next to the live data and compares the two. Changes nothing. */
export async function checkBackup(config: BackupConfig, db: Db, file: string): Promise<BackupCheck> {
	await stat(file).catch(() => {
		throw new UserError(`There is no backup at ${file}`);
	});
	const print = await withRestored(config, file, config.dbName, fingerprint);
	if (Object.keys(print).length === 0) throw new UserError(`${file} has no data for the database "${config.dbName}"`);
	// The note about a backup is written after it, so "meta" always differs
	return { print, changes: differences(await fingerprint(db), print).filter((line) => !line.startsWith('meta ')) };
}

/** Replaces the live data with a backup. The live data gets its own tested backup first, and is returned as `safety`. An empty database has nothing to save. */
export async function restoreLive(config: BackupConfig, db: Db, file: string): Promise<{ safety: BackupResult | null; fresh: BackupResult }> {
	const { print } = await checkBackup(config, db, file);
	const safety = (await isEmpty(db)) ? null : await backup(config, db);
	if (safety) await dropDatabase(db, safety);
	await runTool(config, 'mongorestore', config.mongoUri, [`--archive=${file}`, '--gzip', `--nsInclude=${config.dbName}.*`]);
	const wrong = differences(print, await fingerprint(db));
	if (wrong.length > 0) throw new Error(`The restored data differs from the backup: ${wrong.join('; ')}.${safety ? ` The data from before is in ${safety.file}` : ''}`);
	return { safety, fresh: await backup(config, db) };
}
