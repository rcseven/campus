import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { backup, dropDatabase, hashFile, withRestored } from '../src/db/backup.ts';
import { differences, fingerprint } from '../src/db/hash.ts';
import { backupName, DAILY, isBackup, MONTHLY, oldBackups } from '../src/rules/retention.ts';
import { testCampus } from './helpers.ts';

const { config, client, db, store } = await testCampus('backup', { small: true });
const NOW = new Date('2027-01-04T14:00:00Z');
const sample = (id: string, did: string) => ({ id, at: NOW, minutes: 75, eventId: null, topicIds: ['node'], did });
await store.sessions.add(...Array.from({ length: 200 }, (_, i) => sample(`s${i}`, `Session ${i} with ñ, 日本 and "quotes"`)));

test('a backup is restored, compared and copied to a second place', async () => {
	const result = await backup(config, db, NOW);
	assert.equal(result.file, join(config.backupDir, 'study-2027-01-04T220000.gz'));
	assert.equal(result.print['sessions']?.count, 200);
	assert.ok(result.copy);
	assert.equal(await hashFile(result.copy), await hashFile(result.file));
	assert.deepEqual((await store.meta.get('backup'))?.at, NOW);
	assert.deepEqual((await readdir(config.backupDir)).filter((name) => name.endsWith('.partial')), []);
	assert.deepEqual((await client.db('admin').admin().listDatabases()).databases.filter(({ name }) => name.startsWith('study_restore_test_') && name.includes(String(process.pid))), []);
});

test('two backups in the same second keep both files', async () => {
	const again = await backup(config, db, NOW);
	assert.equal(again.file, join(config.backupDir, 'study-2027-01-04T220001.gz'));
	assert.ok(existsSync(join(config.backupDir, 'study-2027-01-04T220000.gz')));
});

test('one changed document in the copy is noticed, and so are a missing document and a lost index', async () => {
	const { file, print } = await backup(config, db, NOW);
	const change = (edit: (copy: typeof db) => Promise<unknown>) =>
		withRestored(config, file, db.databaseName, async (copy) => {
			assert.deepEqual(differences(print, await fingerprint(copy)), [], 'the copy starts equal');
			await edit(copy);
			return differences(print, await fingerprint(copy));
		});
	const [edited, deleted, index, extra] = await Promise.all([
		change((copy) => copy.collection<{ _id: string }>('sessions').updateOne({ _id: 's7' }, { $set: { minutes: 74 } })),
		change((copy) => copy.collection<{ _id: string }>('sessions').deleteOne({ _id: 's7' })),
		change((copy) => copy.collection('cards').dropIndexes()),
		change((copy) => copy.createCollection('surprise'))
	]);
	assert.deepEqual(edited, ['sessions has the same number of documents, but different content']);
	assert.deepEqual(deleted, ['sessions has 199 documents instead of 200']);
	assert.deepEqual(index, ['cards has other indexes']);
	assert.deepEqual(extra, ['surprise should not be there']);
});

test('real data can only be dropped with a tested backup from the past hour', async () => {
	const real = client.db('study_that_does_not_exist');
	const file = join(config.backupDir, 'proof.gz');
	await mkdir(config.backupDir, { recursive: true });
	await writeFile(file, '');
	const now = new Date('2027-01-04T14:00:00Z');
	const proof = { dbName: real.databaseName, file, at: new Date('2027-01-04T13:30:00Z') };
	await assert.rejects(dropDatabase(real), /Refusing/);
	await assert.rejects(dropDatabase(real, { ...proof, at: new Date('2027-01-04T13:00:00Z') }, now), /Refusing/);
	await assert.rejects(dropDatabase(real, { ...proof, dbName: 'study' }, now), /Refusing/);
	await assert.rejects(dropDatabase(real, { ...proof, file: `${file}.missing` }, now), /Refusing/);
	await dropDatabase(real, proof, now);
	for (const name of ['study', 'study_tests', 'admin', 'study_restore_testing']) await assert.rejects(dropDatabase(client.db(name)), /Refusing/, name);
});

test('the clean-up keeps 2 full days, 14 days and 12 months, and never touches other files', () => {
	const names: string[] = [];
	for (let time = Date.UTC(2026, 0, 1); time <= Date.UTC(2027, 5, 30); time += 86_400_000) {
		const date = new Date(time).toISOString().slice(0, 10);
		names.push(backupName(date, '08:10:00'), backupName(date, '21:50:00'));
	}
	const others = ['notes.txt', 'study-2020-01-01.gz', 'old-copy-2020-01-01T000000.gz', '.DS_Store'];
	const old = new Set(oldBackups([...others, ...names], new Date('2027-06-30T14:00:00Z'), 'Asia/Manila'));
	const kept = names.filter((name) => !old.has(name));
	assert.ok(others.every((name) => !old.has(name) && !isBackup(name)));
	const mornings = kept.filter((name) => name.includes('T081000'));
	assert.deepEqual(mornings, ['study-2027-06-29T081000.gz', 'study-2027-06-30T081000.gz'], 'older days keep only their newest');
	assert.equal(kept.length, mornings.length + DAILY + MONTHLY - 1, 'the newest month is part of both lists');
	assert.ok(kept.includes('study-2026-07-31T215000.gz'));
	assert.ok(!kept.includes('study-2026-06-30T215000.gz'));
});

test('a new backup never pushes out the one from an hour ago', () => {
	const names = [backupName('2027-01-04', '20:00:00'), backupName('2027-01-04', '21:00:00')];
	assert.deepEqual(oldBackups(names, new Date('2027-01-04T13:00:00Z'), 'Asia/Manila'), []);
	assert.deepEqual(oldBackups(names, new Date('2027-01-08T13:00:00Z'), 'Asia/Manila'), [names[0]]);
});
