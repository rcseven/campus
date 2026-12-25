import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmBusy, previewBusy, type BusyForm } from '../src/services/busy.ts';
import { createTerm } from '../src/services/course.ts';
import { daysView } from '../src/services/days.ts';
import { testCampus, withClock } from './helpers.ts';
import { termFixture } from './term-fixture.ts';

const campus = withClock(await testCampus('days'), '2027-01-18T03:00:00Z');
await createTerm(campus, { ...termFixture(), holidays: [{ date: '2027-03-10', name: 'Eid' }] });
const mark = async (form: BusyForm) => confirmBusy(campus, form, (await previewBusy(campus, form)).fingerprint);

test('the calendar shows every day with its events, holidays and busy hours', async () => {
	await mark({ from: '2027-03-02', to: '2027-03-04', reason: 'overtime', hours: { from: '19:00', to: '21:00' } });
	await mark({ from: '2027-03-05', to: '2027-03-06', reason: 'family' });
	const days = await daysView(campus, '2027-02-28', '2027-03-10');
	assert.equal(days.length, 11);
	const at = (date: string) => days.find((entry) => entry.date === date);
	assert.deepEqual([at('2027-02-28')?.week, at('2027-03-01')?.week, at('2027-03-07')?.week, at('2027-03-08')?.week], [8, 9, 9, 10], 'a week starts on Monday');
	assert.deepEqual([at('2027-02-28')?.events, at('2027-02-28')?.busy], [[], []]);
	assert.deepEqual(at('2027-03-03')?.busy, [{ reason: 'overtime', hours: '19:00 to 21:00' }]);
	assert.deepEqual([at('2027-03-05')?.busy, at('2027-03-06')?.busy], [[{ reason: 'family', hours: null }], [{ reason: 'family', hours: null }]]);
	assert.equal(at('2027-03-10')?.holiday, 'Eid');
	assert.ok(!at('2027-03-03')?.events.some(({ event }) => event.kind === 'class'), 'its class moved away');
	assert.ok(at('2027-03-01')?.events.some(({ event, state }) => event.id === 't1-w09-mon' && state === 'planned'));
	const [outside] = await daysView(campus, '2026-12-25', '2026-12-25');
	assert.deepEqual(outside, { date: '2026-12-25', week: null, holiday: null, busy: [], events: [] });
});
