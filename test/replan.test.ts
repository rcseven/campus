import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CourseEvent } from '../src/rules/schedule.ts';
import { clockTime, dayOfWeek, localDate, showTime } from '../src/rules/time.ts';
import { confirmBusy, previewBusy, undoBusy, type BusyForm } from '../src/services/busy.ts';
import { calendarText } from '../src/services/calendar.ts';
import { createTerm } from '../src/services/course.ts';
import { daysView } from '../src/services/days.ts';
import { reportCard } from '../src/services/grades.ts';
import { previewReplan, saveReplan, undoReplan } from '../src/services/replan.ts';
import { todayView } from '../src/services/today.ts';
import { getWork, listWork, publish, startWork } from '../src/services/work.ts';
import { testCampus, withClock } from './helpers.ts';
import { termFixture, TZ } from './term-fixture.ts';

const campus = withClock(await testCampus('replan'), '2027-02-13T10:00:00Z');
const { store } = campus;
await createTerm(campus, termFixture());

const inPlan = async (): Promise<CourseEvent[]> => (await store.events.list({}, { sort: 'startsAt' })).filter(({ status }) => status !== 'dropped');
const schedule = async () => (await inPlan()).map(({ sequence: _, ...event }) => event).toSorted((a, b) => a.id.localeCompare(b.id));
const startOf = async (id: string) => showTime((await store.events.get(id))?.startsAt ?? new Date(0), TZ);
const term = async () => {
	const found = await store.terms.get('t1');
	assert.ok(found);
	return found;
};
const mark = async (form: BusyForm) => confirmBusy(campus, form, (await previewBusy(campus, form)).fingerprint);
const away: BusyForm = { from: '2027-02-15', to: '2027-02-27', reason: 'travel' };
const longer = { why: 'Two weeks away, so a longer term', shift: { from: '2027-02-15', weeks: 2 } };

function assertNoClash(events: CourseEvent[]): void {
	const timed = events.filter(({ kind, status }) => kind !== 'deadline' && status !== 'excused');
	for (const [index, event] of timed.entries()) assert.equal(timed.slice(index + 1).find((other) => event.startsAt < other.endsAt && other.startsAt < event.endsAt), undefined, event.id);
}

test('a longer term puts every lost class back on its normal evening, two weeks later', async () => {
	const { changeId } = await mark(away);
	const before = await schedule();
	assert.ok(before.some(({ makeUp }) => makeUp));

	const { plan, endsBefore } = await previewReplan(campus, longer);
	assert.deepEqual([endsBefore, plan.endsOn], ['2027-03-28', '2027-04-11']);
	assert.deepEqual(await schedule(), before, 'a preview saves nothing');

	assert.match(await saveReplan(campus, longer), /Two weeks away/);
	const after = await inPlan();
	assertNoClash(after);
	const sessions = after.filter(({ kind }) => kind !== 'cards' && kind !== 'deadline');
	assert.equal(sessions.some(({ makeUp }) => makeUp), false);
	assert.equal(await startOf('t1-w07-mon'), 'Mon 1 Mar, 20:30');
	assert.equal(await startOf('t1-w07-sat-lab'), 'Sat 6 Mar, 08:30');
	assert.equal(await startOf('t1-w11-sat-exam'), 'Sat 3 Apr, 08:00');
	assert.equal(await startOf('t1-w06-mon'), 'Mon 8 Feb, 20:30', 'what is over stays where it was');
	assert.ok(sessions.every(({ startsAt }) => localDate(startsAt, TZ) < '2027-02-15' || localDate(startsAt, TZ) > '2027-02-27'), 'nothing is left in the lost weeks');
	const friday = sessions.find(({ startsAt }) => dayOfWeek(localDate(startsAt, TZ)) === 5);
	assert.equal(friday, undefined, 'Fridays are free again');
	assert.equal((await store.events.get('t1-w07-mon'))?.endsAt.toISOString(), '2027-03-01T13:45:00.000Z', 'it has its full 75 minutes back');
	assert.equal(await startOf('t1-w13-cards-5'), 'Fri 2 Apr, 08:20', 'cards go on until the new end');
	assert.equal((await term()).endsOn, '2027-04-11');
	assert.equal((await todayView(campus)).weeks.length, 14);

	assert.match(await undoReplan(campus), /Two weeks away/);
	assert.deepEqual(await schedule(), before);
	assert.equal((await term()).endsOn, '2027-03-28');
	assert.match((await calendarText(campus)).text, /UID:t1-w13-cards-5@study\.campus(?:(?!END:VEVENT)[\s\S])*STATUS:CANCELLED/, 'calendar apps remove what was added');
	await assert.rejects(undoReplan(campus), /no new plan to undo/);
	await undoBusy(campus, changeId);
});

test('a longer term can be made twice, and undone in the right order', async () => {
	const start = await schedule();
	await saveReplan(campus, { why: 'One week', shift: { from: '2027-02-15', weeks: 1 } });
	const once = await schedule();
	await saveReplan(campus, { why: 'Another week', shift: { from: '2027-02-22', weeks: 1 } });
	assert.equal(await startOf('t1-w07-tue'), 'Tue 2 Mar, 20:30');
	assert.equal((await term()).endsOn, '2027-04-11');
	assertNoClash(await inPlan());
	await undoReplan(campus);
	assert.deepEqual(await schedule(), once);
	await undoReplan(campus);
	assert.deepEqual(await schedule(), start);
	assert.equal((await term()).endsOn, '2027-03-28');
});

test('undo takes back the last plan, also if the clock was set back in between', async () => {
	const start = await schedule();
	await saveReplan(campus, longer);
	const once = await schedule();
	campus.set('2027-02-13T09:00:00Z');
	await saveReplan(campus, { why: 'One more', shift: { from: '2027-03-01', weeks: 1 } });
	await undoReplan(campus);
	assert.deepEqual(await schedule(), once);
	await undoReplan(campus);
	assert.deepEqual(await schedule(), start);
	campus.set('2027-02-13T10:00:00Z');
});

test('fewer topics: a dropped week leaves the grades, the pages and the calendar', async () => {
	const start = await schedule();
	const planned = async () => (await reportCard(campus, await term())).subjects[0]?.result;
	const quizzes = (await planned())?.parts[0]?.planned ?? 0;
	await saveReplan(campus, { why: 'Fewer topics', drop: ['t1-w09-mon', 't1-w09-sat-quiz', 't1-w09-sat-lab'], change: { 't1-w09-tue': { title: 'Both ideas in one evening' } } });

	assert.equal((await planned())?.parts[0]?.planned, quizzes - 1);
	assert.equal((await planned())?.labsMissing.includes('t1-node-lab-9'), false);
	assert.equal((await listWork(campus, 1)).some(({ work }) => work.id === 't1-node-lab-9'), false);
	await assert.rejects(getWork(campus, 't1-node-lab-9'), /no longer in the plan/);
	await assert.rejects(publish(campus, { id: 't1-node-lab-9', items: [{ id: 'q1', kind: 'exact', points: 1, prompt: 'x', answers: ['x'], why: 'x' }] }), /no longer in the plan/);
	const days = await daysView(campus, '2027-03-01', '2027-03-06');
	assert.deepEqual(days[0]?.events.map(({ event }) => event.kind), ['cards']);
	assert.equal(days[1]?.events[1]?.event.title, 'Both ideas in one evening');
	assert.equal((await todayView(campus)).weeks[8]?.sessions.length, 3);
	assert.match((await calendarText(campus)).text, /UID:t1-w09-mon@study\.campus(?:(?!END:VEVENT)[\s\S])*STATUS:CANCELLED/);

	await undoReplan(campus);
	assert.deepEqual(await schedule(), start);
	assert.equal((await planned())?.parts[0]?.planned, quizzes);
});

test('no side subject: it stops, and its grades count for nothing', async () => {
	const start = await schedule();
	await saveReplan(campus, { why: 'No side subject', dropSubject: 'sql' });
	const left = await inPlan();
	assert.equal(left.some((event) => event.subject === 'sql' && event.startsAt > campus.now()), false);
	assert.deepEqual((await reportCard(campus, await term())).subjects.map(({ subject }) => subject.key), ['node', 'interview']);
	assert.equal((await listWork(campus, 1)).some(({ work }) => work.subject === 'sql'), false);
	await undoReplan(campus);
	assert.deepEqual(await schedule(), start);
	assert.equal((await reportCard(campus, await term())).subjects.length, 3);
	await assert.rejects(previewReplan(campus, { why: 'x', dropSubject: 'node' }), /is the main subject/);
	await assert.rejects(previewReplan(campus, { why: 'x', dropSubject: 'art' }), /The subjects are node, sql, interview/);
});

test('a job hunt: extra interview classes for four weeks, then back early', async () => {
	const start = await schedule();
	const extra = (id: string, subject: string, at: string, minutes = 75) => ({ id: `t1-job-${id}`, subject, title: `Job hunt ${id}`, at, minutes, weeks: 4 });
	await saveReplan(campus, {
		why: 'Job hunt',
		shift: { from: '2027-02-15', weeks: 4 },
		add: [extra('mon', 'interview', '2027-02-15 20:30'), extra('tue', 'node', '2027-02-16 20:30'), extra('wed', 'interview', '2027-02-17 20:30'), extra('thu', 'interview', '2027-02-18 20:30'), extra('sat', 'interview', '2027-02-20 08:00', 150)]
	});
	assert.equal(await startOf('t1-job-sat-4'), 'Sat 13 Mar, 08:00');
	assert.equal(await startOf('t1-w07-mon'), 'Mon 15 Mar, 20:30');
	assert.equal((await todayView(campus)).weeks[6]?.sessions.length, 5);
	assertNoClash(await inPlan());

	const gone = ['mon', 'tue', 'wed', 'thu', 'sat'].flatMap((day) => [3, 4].map((week) => `t1-job-${day}-${week}`));
	await saveReplan(campus, { why: 'Hired after two weeks', drop: gone, shift: { from: '2027-03-15', weeks: -2 } });
	assert.equal(await startOf('t1-w07-mon'), 'Mon 1 Mar, 20:30');
	assert.equal((await term()).endsOn, '2027-04-11');
	assertNoClash(await inPlan());
	await undoReplan(campus);
	await undoReplan(campus);
	assert.deepEqual(await schedule(), start);
});

test('a new plan names everything that falls on a holiday, and the list of holidays can change', async () => {
	const start = await term();
	const onHoliday = async (change: object) => (await previewReplan(campus, { why: 'A test', ...change })).plan.onHoliday.map(({ title, startsAt, holiday }) => `${title}, ${showTime(startsAt, TZ)}: ${holiday}`);
	const holidays = [
		{ date: '2027-02-06', name: 'Chinese New Year' },
		{ date: '2027-03-25', name: 'Maundy Thursday' },
		{ date: '2027-03-27', name: 'Black Saturday' }
	];
	assert.match(await saveReplan(campus, { why: 'The list is there', holidays }), /The list is there/);
	assert.deepEqual((await term()).holidays, holidays);
	assert.equal((await daysView(campus, '2027-03-25', '2027-03-25'))[0]?.holiday, 'Maundy Thursday');
	assert.deepEqual(await onHoliday({ change: { 't1-w07-mon': { title: 'Other title' } } }), [], 'Chinese New Year is over, and cards are not worth a line');
	assert.deepEqual(await onHoliday({ shift: { from: '2027-02-15', weeks: 1 } }), ['Interview final, Thu 25 Mar, 20:30: Maundy Thursday', 'Node final, hands-on, Sat 27 Mar, 08:00: Black Saturday']);
	assert.deepEqual(await onHoliday({ holidays: [{ date: '2027-03-18', name: 'Proclaimed late' }] }), ['Interview final, Thu 18 Mar, 20:30: Proclaimed late']);
	await assert.rejects(previewReplan(campus, { why: 'Same list', holidays }), /change nothing/);
	await assert.rejects(previewReplan(campus, { why: 'Wrong', holidays: [{ date: '27 March', name: 'Black Saturday' }] }), /"holidays" must be/);
	await undoReplan(campus);
	assert.deepEqual(await term(), start);
});

test('one class can go to another evening, and its assignment goes along', async () => {
	campus.set('2027-02-01T03:00:00Z');
	const start = await schedule();
	await saveReplan(campus, { why: 'Swap', move: { 't1-w05-tue': '2027-02-05 20:30' } });
	assert.equal(await startOf('t1-w05-tue'), 'Fri 5 Feb, 20:30');
	assert.equal(clockTime((await store.events.get('t1-w05-tue'))?.endsAt ?? new Date(0), TZ), '21:30', 'Friday has room for an hour');
	assert.equal(await startOf('t1-node-assignment-1-due'), 'Fri 5 Feb, 21:45');
	await undoReplan(campus);
	assert.deepEqual(await schedule(), start);
	campus.set('2027-02-13T10:00:00Z');
});

test('what the rules forbid is refused, with every reason', async () => {
	const refused = (change: object, reason: RegExp) => assert.rejects(previewReplan(campus, { why: 'A test', ...change }), reason);
	await refused({ drop: ['t1-w11-mon'] }, /can't be dropped on its own/);
	await refused({ drop: ['t1-w01-mon', 't1-w99-mon'] }, /is over or was cancelled[\s\S]*There is no class "t1-w99-mon"/);
	await refused({ drop: ['t1-node-lab-9'] }, /There is no class "t1-node-lab-9"\. That work belongs to the class "t1-w09-sat-lab"/);
	await refused({ move: { 't1-w07-mon': '2027-02-16 20:30' } }, /It overlaps Node workshop 7/);
	await refused({ move: { 't1-w07-mon': '2027-02-16 10:00' } }, /work hours/);
	await refused({ move: { 't1-w07-mon': '2027-02-21 10:00' } }, /Sunday/);
	await refused({ move: { 't1-w07-mon': '2027-02-12 20:30' } }, /That time has passed/);
	await refused({ move: { 't1-w11-mon': '2027-03-24 18:45' } }, /7 days at most/);
	await refused({ change: { 't1-w07-mon': { topics: ['node.magic'] } } }, /no topic "node\.magic"/);
	await refused({ change: { 't1-w07-sat-lab': { title: 'Other lab' } } }, /is not a class/);
	await refused({ add: [{ id: 't1-w08-mon', subject: 'node', title: 'Twice', at: '2027-02-19 20:30', minutes: 60 }] }, /already there/);
	await refused({ add: [{ id: 'extra', subject: 'art', title: 'Painting', at: '2027-02-19 20:30', minutes: 60 }] }, /no subject "art"[\s\S]*must start with t1-/);
	await refused({ shift: { from: '2027-02-16', weeks: 1 } }, /a Monday/);
	await refused({ shift: { from: '2027-02-15', weeks: -1 } }, /It overlaps|That time has passed/);
	await refused({ dorp: ['t1-w09-mon'] }, /"dorp" is not a known part/);
	await refused({}, /change nothing/);
	await assert.rejects(previewReplan(campus, { drop: ['t1-w09-mon'] }), /"why"/);

	await store.terms.save({ ...(await term()), id: 't2', term: 2, startsOn: '2027-04-05', endsOn: '2027-06-27' });
	await refused({ shift: { from: '2027-02-15', weeks: 2 } }, /term 2 starts on Mon 5 Apr/);
	await store.terms.save({ ...(await term()), id: 't2', term: 2, startsOn: '2028-04-05', endsOn: '2028-06-27' });

	await publish(campus, { id: 't1-node-quiz-7', timeLimitMin: 30, items: [{ id: 'q1', kind: 'exact', points: 1, prompt: 'x', answers: ['x'], why: 'x' }] });
	campus.set('2027-02-19T23:40:00Z');
	await startWork(campus, 't1-node-quiz-7');
	await refused({ drop: ['t1-w07-sat-quiz'] }, /already started/);
});
