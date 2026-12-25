import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Card, InboxItem } from '../src/db/types.ts';
import { testCampus } from './helpers.ts';

const { store, db } = await testCampus('store');
const card = (id: string, dueOn: string, extra: Partial<Card> = {}): Card => ({ id, kind: 'card', front: `Front ${id}`, back: 'Back', topicId: null, step: 0, dueOn, history: [], createdAt: new Date('2027-01-04T00:00:00Z'), deletedAt: null, ...extra });
const note = (id: string): InboxItem => ({ id, at: new Date('2027-01-04T00:00:00Z'), kind: 'question', title: 'Why?', text: '', refId: null, doneAt: null, answer: null });

test('rows come back as they were saved, dates included', async () => {
	await store.cards.add(card('a', '2027-01-05'), card('b', '2027-01-07'), card('c', '2027-01-06', { deletedAt: new Date('2027-01-05T00:00:00Z') }));
	assert.deepEqual(await store.cards.get('a'), card('a', '2027-01-05'));
	assert.equal(await store.cards.get('nothing'), null);
	assert.equal((await db.collection('cards').findOne({ dueOn: '2027-01-05' }))?.['id'], undefined, 'the ID is stored once');
});

test('lists can filter, sort and stop early', async () => {
	assert.deepEqual((await store.cards.list({ deletedAt: null, dueOn: { upTo: '2027-01-06' } })).map(({ id }) => id), ['a']);
	assert.deepEqual((await store.cards.list({ dueOn: { from: '2027-01-06' } }, { sort: 'dueOn' })).map(({ id }) => id), ['c', 'b']);
	assert.deepEqual((await store.cards.list({ id: { in: ['a', 'b', 'x'] } }, { newestFirst: true, limit: 1 })).map(({ id }) => id), ['b']);
	assert.equal(await store.cards.count({ deletedAt: null }), 2);
});

test('a change only happens while the row still looks as expected', async () => {
	assert.equal(await store.cards.change('a', { step: 0 }, { step: 1 }), true);
	assert.equal(await store.cards.change('a', { step: 0 }, { step: 5 }), false);
	assert.equal((await store.cards.get('a'))?.step, 1);
	const wins = await Promise.all([1, 2, 3, 4, 5].map((step) => store.cards.change('b', { step: 0 }, { step })));
	assert.equal(wins.filter(Boolean).length, 1, 'only one of five wins');
});

test('a transaction saves everything or nothing', async () => {
	await assert.rejects(
		store.tx(async (tx) => {
			await tx.inbox.add(note('one'));
			await tx.cards.change('a', {}, { step: 4 });
			throw new Error('power cut');
		}),
		/power cut/
	);
	assert.equal(await store.inbox.get('one'), null);
	assert.equal((await store.cards.get('a'))?.step, 1);

	const result = await store.tx(async (tx) => {
		await tx.inbox.add(note('two'));
		await tx.tx((inner) => inner.inbox.add(note('three')));
		return 'done';
	});
	assert.equal(result, 'done');
	assert.equal(await store.inbox.count(), 2);
});

test('many calls at once inside a transaction wait in line', async () => {
	for (let round = 0; round < 10; round++) {
		const rows = await store.tx((tx) => Promise.all([tx.cards.list(), tx.inbox.list(), tx.cards.count(), tx.cards.change('a', {}, { step: round }), tx.inbox.get('two')]));
		assert.equal(rows[0].length, 3);
	}
	assert.equal((await store.cards.get('a'))?.step, 9);
});

test('when one of several calls fails, the ones behind it never run', async () => {
	await assert.rejects(
		store.tx((tx) => Promise.all([tx.inbox.add(note('two')), tx.cards.change('a', {}, { step: 77 }), tx.inbox.add(note('late'))])),
		/duplicate key/
	);
	assert.equal((await store.cards.get('a'))?.step, 9);
	assert.equal(await store.inbox.get('late'), null);
});

test('there is no way to delete a row', () => {
	assert.deepEqual(Object.keys(store.cards).toSorted(), ['add', 'change', 'count', 'get', 'list', 'save']);
});
