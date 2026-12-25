// Starts and stops the study database on this Mac. It never touches another MongoDB, such as the one for work.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { showAddress, UserError, type Config } from '../config.ts';
import { writeWhole } from '../files.ts';
import { connect } from './client.ts';

const run = promisify(execFile);
/** MongoDB's normal port. On this Mac, the server there belongs to my job. */
const WORK_PORT = 27017;
const BIG_LOG = 20_000_000;
const ALREADY_INITIALIZED = 23;

/** The port of the study database, or null if the app uses a database somewhere else. */
function localPort({ mongoUri }: Config): number | null {
	const port = Number(/^mongodb:\/\/127\.0\.0\.1:(\d+)\//.exec(mongoUri)?.[1] ?? WORK_PORT);
	return port === WORK_PORT ? null : port;
}

export const isOnThisMac = (config: Config): boolean => localPort(config) !== null;

function places(config: Config) {
	const port = localPort(config);
	if (port === null) throw new UserError(`The app uses ${showAddress(config.mongoUri)}, which is not the study database on this Mac`);
	const mongod = join(config.courseDir, 'tools/mongodb-8.0/bin/mongod');
	if (!existsSync(mongod)) throw new UserError(`${mongod} is missing. DEPLOY.md, step 1.1, explains how to get it`);
	const folder = join(config.courseDir, 'data');
	return { port, mongod, settings: join(folder, 'mongod.conf'), log: join(folder, 'mongod.log'), data: join(folder, 'mongodb'), pidFile: join(folder, 'mongod.pid') };
}

const settingsText = ({ port, log, data }: ReturnType<typeof places>): string => `# Written by ./study db start. A change in this file is lost at the next start.
systemLog:
  destination: file
  path: ${JSON.stringify(log)}
  logAppend: true
storage:
  dbPath: ${JSON.stringify(data)}
  wiredTiger:
    engineConfig:
      # Leaves the memory for labs
      cacheSizeGB: 0.25
net:
  port: ${port}
  bindIp: 127.0.0.1
replication:
  # Transactions need a replica set, even with one server
  replSetName: rs0
setParameter:
  # No other server has to take over, so there is nothing to wait for when it stops
  shutdownTimeoutMillisForSignaledShutdown: 100
`;

/** The process, but only if it really is our mongod with our settings. */
async function findProcess(config: Config): Promise<number | null> {
	const { settings } = places(config);
	const { stdout } = await run('ps', ['-axo', 'pid=,command=']);
	const line = stdout.split('\n').find((text) => /\/mongod\s/.test(text) && text.includes(settings));
	return line ? Number.parseInt(line, 10) : null;
}

export async function serverState(config: Config): Promise<string> {
	const pid = await findProcess(config);
	if (pid === null) return 'The study database is not running. Start it with: ./study db start';
	const client = await connect(config.mongoUri, 3_000);
	const { version } = await client.db('admin').command({ buildInfo: 1 });
	await client.close();
	return `The study database is running: MongoDB ${version} at ${showAddress(config.mongoUri)}, process ${pid}`;
}

/** A new data folder has no replica set yet. */
async function needReplicaSet(port: number): Promise<void> {
	const client = await connect(`mongodb://127.0.0.1:${port}/?directConnection=true`);
	try {
		const admin = client.db('admin');
		if ((await admin.command({ hello: 1 }))['setName']) return;
		await admin.command({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: `127.0.0.1:${port}` }] } }).catch((error: { code?: number }) => {
			// It was only still loading
			if (error.code !== ALREADY_INITIALIZED) throw error;
		});
		// It takes a moment until it accepts writes
		for (let tries = 0; tries < 50 && !(await admin.command({ hello: 1 }))['isWritablePrimary']; tries++) await new Promise((done) => setTimeout(done, 200));
	} finally {
		await client.close();
	}
}

/** Starts it if it isn't running. The first time, this also makes the settings and an empty database. */
export async function startServer(config: Config): Promise<string> {
	const place = places(config);
	const { port, mongod, settings, log, data, pidFile } = place;
	if ((await findProcess(config)) === null) {
		await mkdir(data, { recursive: true });
		await writeWhole(settings, settingsText(place));
		// One old log is enough to look something up, and together they can't fill the disk
		if (existsSync(log) && (await stat(log)).size > BIG_LOG) await rename(log, `${log}.old`);
		await run(mongod, ['--config', settings, '--fork', '--pidfilepath', pidFile]).catch(async () => {
			const text = await readFile(log, 'utf8').catch(() => '');
			throw new UserError(`The study database did not start. The last log line:\n${text.trim().split('\n').at(-1)?.slice(0, 500) ?? ''}`);
		});
	}
	await needReplicaSet(port);
	return serverState(config);
}

export async function stopServer(config: Config): Promise<string> {
	const pid = await findProcess(config);
	if (pid === null) return 'The study database was not running';
	process.kill(pid, 'SIGTERM');
	for (let waited = 0; waited < 30_000; waited += 200) {
		await new Promise((done) => setTimeout(done, 200));
		if ((await findProcess(config)) === null) return 'The study database is stopped';
	}
	throw new UserError(`Process ${pid} is still stopping. Look at data/mongod.log`);
}
