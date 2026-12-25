import assert from 'node:assert/strict';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openDatabase } from '../src/db/client.ts';
import { differences, fingerprint } from '../src/db/hash.ts';
import { moveDatabase } from '../src/db/move.ts';
import { TEST_URI, testCampus } from './helpers.ts';

const { config, db, store, other } = await testCampus('moveback', { small: true });
const settings = `# My settings\nMONGODB_URI=${TEST_URI}\nDB_NAME=${db.databaseName}\nPORT=4321\n`;
await writeFile(config.envFile, settings);
await store.sessions.add({ id: 's1', at: new Date(), minutes: 75, eventId: null, topicIds: [], did: 'First class' });
const withoutMeta = (lines: string[]) => lines.filter((line) => !line.startsWith('meta'));

test('a move copies everything, switches the settings and locks the old database, and the same command moves back', async () => {
	const target = other('new');
	const { to } = await moveDatabase(config, db, { uri: TEST_URI, dbName: target.databaseName });
	assert.match(to, new RegExp(target.databaseName));
	assert.deepEqual(withoutMeta(differences(await fingerprint(db), await fingerprint(target))), []);

	const changed = await readFile(config.envFile, 'utf8');
	assert.equal(changed, settings.replace(`DB_NAME=${db.databaseName}`, `DB_NAME=${target.databaseName}`));
	assert.equal((await stat(config.envFile)).mode & 0o777, 0o600);
	await assert.rejects(openDatabase(config), /read-only copy/);

	const moved = { ...config, dbName: target.databaseName };
	const live = await openDatabase(moved);
	assert.ok((await live.store.meta.get('backup'))?.at, 'the new database knows its last backup');
	await live.store.sessions.add({ id: 's2', at: new Date(), minutes: 30, eventId: null, topicIds: [], did: 'Studied in the cloud' });

	await moveDatabase(moved, live.db, { uri: TEST_URI, dbName: db.databaseName });
	await live.close();
	const back = await openDatabase(config);
	assert.equal((await back.store.sessions.get('s2'))?.did, 'Studied in the cloud');
	await back.close();
	assert.equal(await readFile(config.envFile, 'utf8'), settings);
	assert.equal((await readdir(config.backupDir)).filter((name) => name.startsWith('old-copy-')).length, 1, 'the old copy was saved before it was replaced');
	await assert.rejects(openDatabase(moved), /read-only copy/);
});
