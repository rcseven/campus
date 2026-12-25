import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const CAMPUS_DIR = resolve(import.meta.dirname, '..');
const COURSE_DIR = resolve(CAMPUS_DIR, '..');

/** A problem I can fix myself. The command line shows only the message, without a stack trace. */
export class UserError extends Error {
	override name = 'UserError';
}

export interface Config {
	mode: 'local' | 'cloud';
	mongoUri: string;
	dbName: string;
	port: number;
	timeZone: string;
	sessionSecret: string | null;
	ownerPasswordHash: string | null;
	/** The course folder with lessons, labs and grading. Only used on my Mac. */
	courseDir: string;
	envFile: string;
	/** mongodump and mongorestore. */
	toolsDir: string;
	backupDir: string;
	/** Second copy of every backup, outside this folder. */
	backupCopyDir: string | null;
	/** Where backups are restored to test them. Always on this Mac. */
	scratchUri: string;
}

const LOCAL_URI = 'mongodb://127.0.0.1:27027/?replicaSet=rs0';

const iCloudDir = (): string | null => {
	const drive = join(homedir(), 'Library/Mobile Documents/com~apple~CloudDocs');
	return existsSync(drive) ? join(drive, 'road-to-architect-backups') : null;
};

export function readConfig(env: Record<string, string | undefined>): Config {
	const mode = env['APP_MODE'] ?? 'local';
	if (mode !== 'local' && mode !== 'cloud') throw new UserError(`APP_MODE must be local or cloud, not "${mode}"`);

	const mongoUri = env['MONGODB_URI'] ?? '';
	if (!/^mongodb(\+srv)?:\/\//.test(mongoUri)) throw new UserError('MONGODB_URI is missing or is not a MongoDB address. Copy campus/.env.example to campus/.env');

	const dbName = env['DB_NAME'] ?? 'study';
	if (!/^[a-z][a-z0-9_]{0,60}$/.test(dbName)) throw new UserError('DB_NAME can only have small letters, digits and _');

	const port = Number(env['PORT'] ?? 4321);
	if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new UserError('PORT must be a number from 1 to 65535');

	const timeZone = env['TZ_NAME'] ?? 'Asia/Manila';
	try {
		new Intl.DateTimeFormat('en', { timeZone });
	} catch {
		throw new UserError(`TZ_NAME "${timeZone}" is not a time zone`);
	}

	const copyDir = env['BACKUP_COPY_DIR'];
	return {
		mode,
		mongoUri,
		dbName,
		port,
		timeZone,
		sessionSecret: env['SESSION_SECRET'] || null,
		ownerPasswordHash: env['OWNER_PASSWORD_HASH'] || null,
		courseDir: COURSE_DIR,
		envFile: join(CAMPUS_DIR, '.env'),
		toolsDir: env['MONGO_TOOLS_DIR'] ?? join(COURSE_DIR, 'tools/mongodb-tools/bin'),
		backupDir: env['BACKUP_DIR'] ?? join(COURSE_DIR, 'backups'),
		backupCopyDir: copyDir === undefined ? iCloudDir() : copyDir || null,
		scratchUri: env['SCRATCH_URI'] ?? LOCAL_URI
	};
}

/** Real environment variables win over campus/.env, so a cloud host needs no file. */
export function loadConfig(): Config {
	const envFile = join(CAMPUS_DIR, '.env');
	if (existsSync(envFile)) process.loadEnvFile(envFile);
	return readConfig(process.env);
}

/** The address without user name and password, safe to print and log. */
export function showAddress(uri: string): string {
	return uri.replace(/^(mongodb(?:\+srv)?:\/\/)(?:[^@/]*@)?([^/?]+).*$/, '$1$2');
}
