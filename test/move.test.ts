import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { showAddress } from '../src/config.ts';
import { openDatabase } from '../src/db/client.ts';
import { differences, fingerprint } from '../src/db/hash.ts';
import { moveDatabase } from '../src/db/move.ts';
import { createStore } from '../src/db/store.ts';
import { TEST_URI, testCampus } from './helpers.ts';

const { config, client, db, store, other } = await testCampus('move', { small: true });
const settings = `# My settings\nMONGODB_URI=${TEST_URI}\nDB_NAME=${db.databaseName}\nPORT=4321\n`;
await writeFile(config.envFile, settings);
await store.sessions.add({ id: 's1', at: new Date(), minutes: 75, eventId: null, topicIds: [], did: 'First class' });

test('a database that already holds data is refused, and nothing changes', async () => {
	const full = other('full');
	await full.collection('sessions').insertOne({ did: 'Someone else' });
	const before = await fingerprint(db);
	await assert.rejects(moveDatabase(config, db, { uri: TEST_URI, dbName: full.databaseName }), /already holds data/);
	await assert.rejects(moveDatabase(config, db, { uri: TEST_URI }), /already use/);
	assert.deepEqual(differences(before, await fingerprint(db)), []);
	assert.equal(await readFile(config.envFile, 'utf8'), settings);
	assert.equal(await full.collection('sessions').countDocuments(), 1);
});

test('an address is shown without its password', () => {
	assert.equal(showAddress('mongodb+srv://study_app:s3cret%21@cluster0.abc.mongodb.net/?retryWrites=true'), 'mongodb+srv://cluster0.abc.mongodb.net');
	assert.equal(showAddress(TEST_URI), 'mongodb://127.0.0.1:27027');
});

test('an empty database, old data and a stopped server each give a clear message', async () => {
	await assert.rejects(openDatabase({ ...config, dbName: 'study_test_empty' }), /is empty.*study setup/s);
	await assert.rejects(openDatabase({ ...config, mongoUri: 'mongodb://127.0.0.1:27999/?directConnection=true' }, { timeoutMs: 300 }), /Can't reach the database.*Nothing was saved/s);
	const old = other('old');
	await createStore(client, old).meta.save({ id: 'schema', version: 0 });
	await assert.rejects(openDatabase({ ...config, dbName: old.databaseName }), /study migrate/);
	await createStore(client, old).meta.save({ id: 'schema', version: 99 });
	await assert.rejects(openDatabase({ ...config, dbName: old.databaseName }), /Update the app/);
});
