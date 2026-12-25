import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstReview, INTERVALS, nextReview, reviewDay } from '../src/rules/cards.ts';

test('a new card comes back the next day', () => {
	assert.deepEqual(firstReview('2027-01-04'), { step: 0, dueOn: '2027-01-05' });
});

test('right answers walk through 1, 3, 7, 16, 35 and 90 days and stay at 90', () => {
	let card = firstReview('2027-01-04');
	const waits: number[] = [];
	for (let i = 0; i < 7; i++) {
		const today = card.dueOn;
		card = nextReview(card.step, true, today);
		waits.push((Date.parse(card.dueOn) - Date.parse(today)) / 86_400_000);
	}
	assert.deepEqual([INTERVALS[0], ...waits], [1, 3, 7, 16, 35, 90, 90, 90]);
});

test('a wrong answer goes back to 1 day from any step', () => {
	for (const step of INTERVALS.keys()) assert.deepEqual(nextReview(step, false, '2027-02-27'), { step: 0, dueOn: '2027-02-28' });
});

test('a card that is due on a weekend waits for Monday, and a SQL problem for Tuesday or Thursday', () => {
	const days = (kind: 'card' | 'sql') => ['2027-01-21', '2027-01-22', '2027-01-23', '2027-01-24', '2027-01-25'].map((dueOn) => reviewDay({ kind, dueOn }).slice(8));
	assert.deepEqual(days('card'), ['21', '22', '25', '25', '25']);
	assert.deepEqual(days('sql'), ['21', '26', '26', '26', '26']);
});

test('a late review counts from the day I answer, not from the day it was due', () => {
	assert.equal(nextReview(1, true, '2027-01-20').dueOn, '2027-01-27');
});
