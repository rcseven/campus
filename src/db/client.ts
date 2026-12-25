import { MongoClient, MongoNetworkError, MongoNotConnectedError, MongoServerSelectionError, MongoTopologyClosedError, type Db } from 'mongodb';
import { showAddress, UserError, type Config } from '../config.ts';
import { createStore, type Store } from './store.ts';
import type { Meta } from './types.ts';

/** The data version this code works with. The last file in migrations/ has the same number. */
export const SCHEMA_VERSION = 1;

export class DatabaseDown extends UserError {
	override name = 'DatabaseDown';
}

const DOWN_ERRORS = [DatabaseDown, MongoServerSelectionError, MongoNetworkError, MongoNotConnectedError, MongoTopologyClosedError];
/** The driver lets these errors of Node through if the line breaks while it is writing. */
const DOWN_CODES = ['EPIPE', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT'];

/** True for every error that means the database is gone, so nothing was saved. */
export const isDatabaseDown = (error: unknown): boolean => DOWN_ERRORS.some((type) => error instanceof type) || (error instanceof Error && 'code' in error && DOWN_CODES.includes(String(error.code)));

export async function connect(uri: string, timeoutMs = 5_000): Promise<MongoClient> {
	const client = new MongoClient(uri, {
		appName: 'campus',
		serverSelectionTimeoutMS: timeoutMs,
		connectTimeoutMS: timeoutMs,
		// A write only counts as saved once it's on disk
		writeConcern: { w: 'majority', journal: true },
		readConcern: { level: 'majority' },
		ignoreUndefined: true
	});
	try {
		await client.connect();
		await client.db('admin').command({ ping: 1 });
		return client;
	} catch (error) {
		await client.close().catch(() => {});
		throw new DatabaseDown(`Can't reach the database at ${showAddress(uri)}. Nothing was saved`, { cause: error });
	}
}

export interface Database {
	store: Store;
	client: MongoClient;
	db: Db;
	close(): Promise<void>;
}

export const isEmpty = async (db: Db): Promise<boolean> => (await db.listCollections({}, { nameOnly: true }).toArray()).length === 0;

export interface OpenOptions {
	timeoutMs?: number;
	anyVersion?: boolean;
	/** Only for a restore on a new Mac. */
	mayBeEmpty?: boolean;
}

/** Opens the live database, and refuses an empty one, an old copy, or data from another version of the app. */
export async function openDatabase(config: Pick<Config, 'mongoUri' | 'dbName'>, options: OpenOptions = {}): Promise<Database> {
	const client = await connect(config.mongoUri, options.timeoutMs);
	try {
		const db = client.db(config.dbName);
		const where = `"${config.dbName}" at ${showAddress(config.mongoUri)}`;
		const store = createStore(client, db);
		const database = { store, client, db, close: () => client.close() };
		if (await isEmpty(db)) {
			if (options.mayBeEmpty) return database;
			throw new UserError(`The database ${where} is empty. An empty database usually means a wrong address, so check MONGODB_URI and DB_NAME first.\nTo put a backup back, run: ./study restore --replace. To start a new course on purpose, run: ./study setup`);
		}
		const [schema, lock] = await Promise.all([store.meta.get('schema'), store.meta.get('lock')]);
		if (lock) throw new UserError(`The database ${where} is a read-only copy. The live one moved to ${lock.movedTo}`);
		checkVersion(schema, options.anyVersion ?? false);
		return database;
	} catch (error) {
		await client.close();
		throw error;
	}
}

function checkVersion(schema: Meta | null, anyVersion: boolean): void {
	const version = schema?.version ?? 0;
	if (version > SCHEMA_VERSION) throw new UserError(`The data has version ${version}, but this app only knows version ${SCHEMA_VERSION}. Update the app`);
	if (version < SCHEMA_VERSION && !anyVersion) throw new UserError(`The data has version ${version} and the app needs version ${SCHEMA_VERSION}. Run: ./study migrate`);
}
