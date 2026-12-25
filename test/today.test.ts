import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Card } from '../src/db/types.ts';
import { overloadSigns } from '../src/rules/load.ts';
import { confirmBusy, previewBusy } from '../src/services/busy.ts';
import { alertsFor, buildCalendar } from '../src/services/calendar.ts';
import { addCard, answerCard, dueCards } from '../src/services/cards.ts';
import { createTerm, gradeTopic } from '../src/services/course.ts';
import { reportCard } from '../src/services/grades.ts';
import { askQuestion, closeInbox, logSession } from '../src/services/journal.ts';
import { currentReminder } from '../src/services/remind.ts';
import { statusLines, todayView, weakestTopics } from '../src/services/today.ts';
import { testCampus, withClock } from './helpers.ts';
import { termFixture, topicFixture, TZ } from './term-fixture.ts';

const campus = withClock(await testCampus('today'), '2026-12-25T06:00:00Z');
const { store } = campus;
const plan = termFixture();
await createTerm(campus, plan);
await store.topics.add(topicFixture('node-1'), topicFixture('node-2', 2, { prerequisites: ['node-1'] }));
const status = async () => statusLines(await todayView(campus), campus.now(), TZ);

test('before the term, the status says when it starts and that there is no backup', async () => {
	const lines = await status();
	assert.ok(lines.length < 15);
	assert.equal(lines[0], 'Fri 25 Dec. Term 1 starts on Mon 4 Jan, in 10 days');
	assert.match(lines.join('\n'), /There is no backup yet/);
	assert.match(lines.join('\n'), /Next topics: Node and system design: Topic node-1/);
	assert.match(lines.join('\n'), /no grades yet/);
});

test('an old backup shows a warning after 2 days', async () => {
	await store.meta.save({ id: 'backup', at: new Date('2026-12-24T06:00:00Z'), copyProblem: null });
	assert.doesNotMatch((await status()).join('\n'), /backup/);
	campus.set('2026-12-26T06:00:00Z');
	assert.match((await status()).join('\n'), /2 days old/);
});

test('a class is logged on its day, and an absence shows after 24 hours', async () => {
	campus.set('2027-01-04T00:35:00Z');
	assert.equal((await logSession(campus, { minutes: 10, did: 'Review cards' })).event, null, 'the morning is not the evening class');
	assert.equal((await store.events.get('t1-w01-mon'))?.status, 'planned');
	campus.set('2027-01-04T13:50:00Z');
	const { event } = await logSession(campus, { minutes: 75, did: 'Call stack and heap' });
	assert.equal(event?.id, 't1-w01-mon');
	assert.equal((await store.events.get('t1-w01-mon'))?.status, 'attended');
	await assert.rejects(logSession(campus, { minutes: 75, did: 'Cheating', eventId: 't1-w01-tue' }), /Attendance can only/);
	await assert.rejects(logSession(campus, { minutes: 0, did: 'Nothing much' }), /Minutes/);

	campus.set('2027-01-06T14:00:00Z');
	const term = await store.terms.get('t1');
	assert.ok(term);
	const card = await reportCard(campus, term);
	assert.deepEqual(card.subjects.map(({ attendance }) => [attendance.attended, attendance.missed, attendance.absent]), [[1, 0, 1], [0, 1, 0], [0, 0, 0]]);
});

test('a level needs evidence, opens the next topic, and an assisted topic comes back in a week', async () => {
	await assert.rejects(gradeTopic(campus, 'node-1', { level: 2, evidence: '' }), /evidence/);
	await assert.rejects(gradeTopic(campus, 'node-9', { level: 2, evidence: 'passed the lab' }), /There is no topic/);
	await assert.rejects(gradeTopic(campus, 'node', { level: 2, evidence: 'passed the lab' }), /Did you mean node-1, node-2/);
	const first = await gradeTopic(campus, 'node-1', { level: 2, evidence: 'Lab passed, one full answer shown', assisted: true });
	assert.equal(first.redoOn, '2027-01-13');
	assert.match((await status()).join('\n'), /Topic node-2/);
	await assert.rejects(gradeTopic(campus, 'node-1', { level: 3, evidence: 'Lab passed with no hints' }), /redo/);
	const redone = await gradeTopic(campus, 'node-1', { level: 3, evidence: 'Redo passed with no hints', redoPassed: true });
	assert.deepEqual([redone.level, redone.assisted, redone.redoOn, redone.evidence.length], [3, false, null, 2]);
});

test('weak topics are ones I was taught and still get wrong, not ones I have not reached', () => {
	const topics = [topicFixture('new', 1), topicFixture('taught', 2), { ...topicFixture('known', 3), level: 3 }, { ...topicFixture('forgotten', 4), level: 3 }, { ...topicFixture('assisted', 5), level: 2, assisted: true }];
	const card = (topicId: string, answers: boolean[]) => ({ topicId, history: answers.map((right) => ({ right, step: 0, at: new Date() })) }) as Card;
	const cards = [card('known', [false, true, true, true]), card('forgotten', [true, false, false]), card('new', [false])];
	assert.deepEqual(weakestTopics(topics, new Set(['taught', 'known', 'forgotten', 'assisted']), cards).map(({ id }) => id), ['assisted', 'forgotten', 'taught']);
	assert.deepEqual(weakestTopics(topics.slice(0, 1), new Set(), []), []);
});

test('cards come back on their day, count once, and SQL problems only on Tuesday and Thursday', async () => {
	campus.set('2027-01-06T00:20:00Z');
	const card = await addCard(campus, { front: 'What is the event loop?', back: 'A loop', topicId: 'node-1' });
	await addCard(campus, { front: 'Count the orders', back: 'SELECT count(*)', kind: 'sql' });
	await assert.rejects(addCard(campus, { front: 'What is the event loop?', back: 'Again' }), /already have/);
	assert.equal((await dueCards(campus)).length, 0);
	campus.set('2027-01-07T00:20:00Z');
	assert.deepEqual((await dueCards(campus)).map(({ kind }) => kind), ['card', 'sql']);
	const answers = await Promise.allSettled([answerCard(campus, card.id, true), answerCard(campus, card.id, true)]);
	assert.equal(answers.filter(({ status: state }) => state === 'fulfilled').length, 1, 'a double click counts once');
	assert.equal((await store.cards.get(card.id))?.dueOn, '2027-01-10');
	campus.set('2027-01-08T00:20:00Z');
	assert.equal((await dueCards(campus)).length, 0, 'Friday has no SQL problem');
});

test('reminders are quiet on Sundays, in work hours, late at night, and when nothing is due', async () => {
	const at = async (time: string) => {
		campus.set(time);
		return currentReminder(campus);
	};
	assert.equal(await at('2027-01-11T10:30:00Z'), '20:30 Node lesson 2. 1 review card', 'Monday 18:30');
	assert.match((await at('2027-01-11T12:35:00Z')) ?? '', /Node lesson 2 has started/);
	assert.equal(await at('2027-01-11T02:00:00Z'), null, 'Monday 10:00, when the Mac woke up late');
	assert.equal(await at('2027-01-10T10:30:00Z'), null, 'Sunday');
	assert.equal(await at('2027-01-11T14:30:00Z'), null, 'Monday 22:30');
	assert.match((await at('2027-02-02T10:30:00Z')) ?? '', /Two requests at once is due at 21:45/);
	for (const card of await dueCards(campus)) await answerCard(campus, card.id, true);
	assert.equal(await at('2027-02-05T10:30:00Z'), null, 'a free Friday');
});

test('the calendar keeps its event IDs, moves a class instead of copying it, and cancels excused cards', async () => {
	campus.set('2027-01-11T10:00:00Z');
	const before = buildCalendar(await store.events.list({ term: 1 }), plan.subjects, TZ);
	assert.equal(buildCalendar((await store.events.list({ term: 1 })).toReversed(), plan.subjects, TZ), before, 'the same events give the same file');
	const form = { from: '2027-01-21', to: '2027-01-21', reason: 'travel' as const };
	await confirmBusy(campus, form, (await previewBusy(campus, form)).fingerprint);
	const after = buildCalendar(await store.events.list({ term: 1 }), plan.subjects, TZ);

	const ids = (text: string) => [...text.matchAll(/^UID:(.+)\r$/gm)].map((match) => match[1]).toSorted();
	assert.deepEqual(ids(after), ids(before));
	assert.equal(new Set(ids(after)).size, ids(after).length);
	const entry = (text: string, id: string) => text.split('BEGIN:VEVENT').find((part) => part.includes(`UID:${id}@`)) ?? '';
	assert.match(entry(before, 't1-w03-thu'), /SEQUENCE:0\r\nDTSTART:20270121T123000Z/);
	assert.match(entry(after, 't1-w03-thu'), /SEQUENCE:1\r\nDTSTART:20270122T123000Z\r\nDTEND:20270122T133000Z/);
	assert.match(entry(after, 't1-w03-cards-4'), /STATUS:CANCELLED/);
	assert.doesNotMatch(entry(after, 't1-w03-cards-4'), /VALARM/);
	const changed = [...before.matchAll(/^UID:(.+)@/gm)].map((match) => match[1] ?? '').filter((id) => entry(before, id) !== entry(after, id));
	assert.deepEqual(changed.toSorted(), ['t1-w03-cards-4', 't1-w03-thu'], 'everything else stays the same, down to the last letter');
	for (const line of after.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
	assert.doesNotMatch(after.replaceAll('\r\n', ''), /[\r\n]/);
});

test('alerts come 10 minutes before a class, and never on a Sunday for a deadline', () => {
	const deadline = (date: string) => alertsFor({ kind: 'deadline', startsAt: new Date(`${date}T13:45:00Z`) }, TZ).map((minutes) => minutes / 1_440);
	assert.deepEqual(alertsFor({ kind: 'class', startsAt: new Date() }, TZ), [10]);
	assert.deepEqual(deadline('2027-02-05'), [3, 1]);
	assert.deepEqual(deadline('2027-02-17'), [4, 1], '3 days before a Wednesday is a Sunday');
	assert.deepEqual(deadline('2027-02-08'), [3, 2], '1 day before a Monday is a Sunday');
});

test('questions wait in the inbox until they have an answer', async () => {
	await assert.rejects(askQuestion(campus, ' ', null), /Write your question/);
	const item = await askQuestion(campus, 'Why is the thread pool 4 by default?', 'Node lesson 2');
	assert.match((await status()).join('\n'), /Inbox: 1 to handle first/);
	await assert.rejects(closeInbox(campus, item.id, ''), /Add the answer/);
	await closeInbox(campus, item.id.slice(0, 8), 'Read the libuv docs on UV_THREADPOOL_SIZE');
	assert.equal((await store.inbox.get(item.id))?.answer, 'Read the libuv docs on UV_THREADPOOL_SIZE');
});

test('every session starts with the questions that have to be written, and says so when they came too late', async () => {
	campus.set('2027-01-01T06:00:00Z');
	assert.doesNotMatch((await status()).join('\n'), /To write/);
	campus.set('2027-01-05T06:00:00Z');
	assert.match((await status()).join('\n'), /To write: Node quiz 1, Sat 9 Jan, 08:00; Node lab 1, Sat 9 Jan, 08:30/);
	campus.set('2027-01-11T06:00:00Z');
	const lines = await status();
	assert.ok(lines.length < 15);
	assert.match(lines.join('\n'), /! The questions are missing for Node quiz 1 and Node lab 1\. That costs you nothing/);
	assert.doesNotMatch(lines.find((line) => line.startsWith('Due next')) ?? '', /Node quiz 1/);
	assert.match(lines.join('\n'), /no grades yet/);
});

test('too many hours, absences or late work ask for a lighter plan', () => {
	assert.deepEqual(overloadSigns({ minutesThisWeek: 525, absences: 2, late: 2 }), []);
	assert.equal(overloadSigns({ minutesThisWeek: 800, absences: 3, late: 3 }).length, 3);
});
