import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { backup, checkBackup, dumpTested, restoreLive, withRestored } from '../src/db/backup.ts';
import { differences, fingerprint } from '../src/db/hash.ts';
import { testCampus } from './helpers.ts';

const { config, db, store } = await testCampus('restore', { small: true });
await store.sessions.add(...Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, at: new Date('2027-01-04T14:00:00Z'), minutes: 75, eventId: null, topicIds: ['node'], did: `Session ${i} with ñ and 日本` })));
const original = await fingerprint(db);

test('restoring brings the old data back and keeps a backup of what was there', async () => {
	const saved = await backup(config, db);
	await store.sessions.change('s1', {}, { did: 'Changed by mistake' });
	assert.deepEqual((await checkBackup(config, db, saved.file)).changes, ['sessions has the same number of documents, but different content']);

	const { safety } = await restoreLive(config, db, saved.file);
	assert.ok(safety);
	assert.match((await store.sessions.get('s1'))?.did ?? '', /^Session 1 /);
	assert.equal((await fingerprint(db))['sessions']?.sha256, original['sessions']?.sha256);
	await withRestored(config, safety.file, db.databaseName, async (copy) => {
		assert.equal((await copy.collection<{ _id: string; did: string }>('sessions').findOne({ _id: 's1' }))?.did, 'Changed by mistake');
	});
});

test('a damaged or foreign file is refused, and the live data stays', async () => {
	const before = await fingerprint(db);
	const good = await readFile((await backup(config, db)).file);
	const damaged = join(config.backupDir, 'damaged.gz');
	await writeFile(damaged, good.subarray(0, good.length / 2));
	await assert.rejects(restoreLive(config, db, damaged));
	const foreign = join(config.backupDir, 'foreign.gz');
	await dumpTested(config, db, foreign);
	await assert.rejects(restoreLive({ ...config, dbName: 'study_test_someone_else' }, db, foreign), /has no data/);
	await assert.rejects(checkBackup(config, db, join(config.backupDir, 'nothing.gz')), /There is no backup/);
	assert.deepEqual(differences(before, await fingerprint(db)).filter((line) => !line.startsWith('meta')), []);
});

test('a second copy that fails is a warning, because the first copy is good', async () => {
	const blocked = join(config.backupDir, 'not-a-folder');
	await writeFile(blocked, '');
	const result = await backup({ ...config, backupCopyDir: blocked }, db);
	assert.equal(result.copy, null);
	assert.ok(result.copyProblem);
	assert.ok(existsSync(result.file));
});
