import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, symlink } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import type { Config } from '../src/config.ts';
import { backup, newestBackup, restoreLive } from '../src/db/backup.ts';
import { openDatabase } from '../src/db/client.ts';
import { differences, fingerprint } from '../src/db/hash.ts';
import { isOnThisMac, serverState, startServer, stopServer } from '../src/db/server.ts';
import { testCampus } from './helpers.ts';

const TOOLS = resolve(import.meta.dirname, '../../tools');
const { config, db, store, folder } = await testCampus('server', { small: true });

async function freePort(): Promise<number> {
	const server = createServer().listen(0, '127.0.0.1');
	await new Promise((ready) => server.once('listening', ready));
	const { port } = server.address() as AddressInfo;
	await new Promise((closed) => server.close(closed));
	return port;
}

test('a new Mac: the first start makes an empty database, and the second copy of a backup fills it', { skip: !existsSync(TOOLS) && 'MongoDB is in the course folder, which is not here' }, async (t) => {
	await store.sessions.add({ id: 's1', at: new Date(), minutes: 75, eventId: null, topicIds: [], did: 'Before the Mac broke' });
	const saved = await backup(config, db);

	const mongoUri = `mongodb://127.0.0.1:${await freePort()}/?replicaSet=rs0`;
	const fresh: Config = { ...config, mongoUri, scratchUri: mongoUri, courseDir: join(folder, 'new mac'), backupDir: join(folder, 'new mac/backups') };
	await mkdir(fresh.courseDir);
	await symlink(TOOLS, join(fresh.courseDir, 'tools'));
	t.after(() => stopServer(fresh));
	assert.match(await startServer(fresh), /is running: MongoDB 8\.0/);
	const settings = await readFile(join(fresh.courseDir, 'data/mongod.conf'), 'utf8');
	assert.match(settings, /bindIp: 127\.0\.0\.1/);
	assert.match(await startServer(fresh), /is running/, 'a second start changes nothing');

	await assert.rejects(openDatabase(fresh), /is empty[\s\S]*restore --replace/);
	const { db: live, close } = await openDatabase(fresh, { mayBeEmpty: true });
	const file = await newestBackup(fresh);
	assert.equal(file, saved.copy, 'there is no backup on this Mac yet, so it takes the second copy');
	const { safety } = await restoreLive(fresh, live, file ?? '');
	assert.equal(safety, null, 'an empty database has nothing to save');
	assert.deepEqual(differences(saved.print, await fingerprint(live)).filter((line) => !line.startsWith('meta ')), []);
	await close();
	await (await openDatabase(fresh)).close();

	assert.equal(await stopServer(fresh), 'The study database is stopped');
	assert.match(await serverState(fresh), /not running/);
	assert.equal(await stopServer(fresh), 'The study database was not running');
});

test('the MongoDB for work is never taken for ours', async () => {
	const work = { ...config, mongoUri: 'mongodb://127.0.0.1:27017/?replicaSet=rs0' };
	assert.equal(isOnThisMac(work), false);
	for (const action of [startServer, stopServer, serverState]) await assert.rejects(action(work), /not the study database on this Mac/);
	assert.equal(isOnThisMac({ ...config, mongoUri: 'mongodb+srv://user@cluster.example/' }), false);
});
