import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPlan, busyPeriods, planBusy, RuleError, slotProblem, undoChange, undoProblem, type BusyInput, type BusyReason, type CourseEvent, type PlanInput } from '../src/rules/schedule.ts';
import { clockTime, localDate, overlaps, showTime, toInstant } from '../src/rules/time.ts';
import { buildTerm, dueAt, termEndsOn } from '../src/rules/timetable.ts';
import { termFixture, TZ } from './term-fixture.ts';

const term = termFixture();
const { events, works, problems } = buildTerm(term, [], TZ);
const NOW = toInstant('2027-01-03', '12:00', TZ);
const byId = (list: readonly CourseEvent[]) => new Map(list.map((event) => [event.id, event]));

const plan = (days: BusyInput | BusyInput[], extra: Partial<PlanInput> & { reason?: BusyReason } = {}) =>
	planBusy({ events, busy: [], periods: [days].flat().flatMap((input) => busyPeriods(input, TZ)), reason: 'travel', holidays: [], termEndsOn: termEndsOn(term), emergenciesUsed: 0, now: NOW, timeZone: TZ, ...extra });
const moved = (result: ReturnType<typeof plan>) => Object.fromEntries(result.moves.map((move) => [move.eventId, showTime(move.to.startsAt, TZ)]));
const oneDay = (date: string): BusyInput => ({ from: date, to: date });

test('the term has every class once and breaks no rule', () => {
	assert.deepEqual(problems, []);
	assert.equal(new Set(events.map((event) => event.id)).size, events.length);
	assert.equal(events.filter((event) => event.kind === 'cards').length, 55);
	assert.equal(works.filter((work) => work.subject === 'node' && work.part === 'quiz').length, 9);
	assert.equal(works.filter((work) => work.subject === 'node' && work.part === 'lab').length, 9);
	assert.equal(termEndsOn(term), '2027-03-28');
	assert.equal(events.filter((event) => localDate(event.startsAt, TZ) > '2027-03-21').length, 0, 'the break week is empty');
});

test('a timetable that overlaps work hours, a busy day or another class is refused', () => {
	assert.equal(slotProblem({ startsAt: toInstant('2027-01-04', '17:30', TZ), endsAt: toInstant('2027-01-04', '18:30', TZ) }, TZ), 'It overlaps work hours');
	assert.equal(slotProblem({ startsAt: toInstant('2027-01-04', '18:00', TZ), endsAt: toInstant('2027-01-04', '19:00', TZ) }, TZ), null);
	assert.equal(slotProblem({ startsAt: toInstant('2027-01-09', '12:00', TZ), endsAt: toInstant('2027-01-09', '14:00', TZ) }, TZ), null, 'Saturday is not a work day');
	assert.equal(slotProblem({ startsAt: toInstant('2027-01-04', '21:00', TZ), endsAt: toInstant('2027-01-04', '22:01', TZ) }, TZ), 'It ends after 22:00');
	assert.equal(slotProblem({ startsAt: toInstant('2027-01-10', '10:00', TZ), endsAt: toInstant('2027-01-10', '11:00', TZ) }, TZ), 'Sunday is for rest');
	assert.match(buildTerm(term, busyPeriods(oneDay('2027-01-07'), TZ), TZ).problems.join(), /busy day/);
	assert.match(buildTerm({ ...term, startsOn: '2027-01-05' }, [], TZ).problems.join(), /Monday/);
});

test('one busy Thursday moves that class to Friday and excuses the cards', () => {
	const result = plan(oneDay('2027-01-21'));
	assert.deepEqual(moved(result), { 't1-w03-thu': 'Fri 22 Jan, 20:30' });
	assert.deepEqual(result.excusedCards, ['t1-w03-cards-4']);
	assert.equal(result.size, 'small');
	assert.equal(result.lostDays, 1);
	assert.equal((result.moves[0]?.to.endsAt.getTime() ?? 0) - (result.moves[0]?.to.startsAt.getTime() ?? 0), 60 * 60_000, 'Friday has room for an hour');
	assert.deepEqual(result.termEnd, { before: '2027-03-28', after: '2027-03-28', usesBreak: false });
});

test('a second lost class the same week goes to the next week, never two extra classes on one day', () => {
	const result = plan({ from: '2027-01-20', to: '2027-01-21' });
	assert.deepEqual(moved(result), { 't1-w03-wed': 'Fri 22 Jan, 20:30', 't1-w03-thu': 'Fri 29 Jan, 20:30' });
	const quizClass = result.moves.find((move) => move.eventId === 't1-w03-wed');
	assert.equal(clockTime(quizClass?.to.endsAt ?? NOW, TZ), '21:45', 'a class with a quiz in it keeps its full length');
});

test('a busy Saturday moves the quiz to Friday and the lab to a later Saturday', () => {
	assert.deepEqual(moved(plan(oneDay('2027-01-23'))), { 't1-w03-sat-quiz': 'Fri 29 Jan, 20:30', 't1-w03-sat-lab': 'Sat 30 Jan, 10:45' });
});

test('a holiday is only used if nothing else is free, and the plan names it', () => {
	const holidays = [
		{ date: '2027-01-22', name: 'A free Friday' },
		{ date: '2027-03-27', name: 'Black Saturday' }
	];
	const result = plan(oneDay('2027-01-21'), { holidays });
	assert.deepEqual(moved(result), { 't1-w03-thu': 'Fri 29 Jan, 20:30' });
	assert.equal(result.moves[0]?.to.holiday, null);
	const friday = result.moves[0]?.alternatives.find(({ holiday }) => holiday);
	assert.ok(friday);
	assert.deepEqual([showTime(friday.startsAt, TZ), friday.holiday], ['Fri 22 Jan, 20:30', 'A free Friday']);
	const picked = plan(oneDay('2027-01-21'), { holidays, choices: { 't1-w03-thu': friday.startsAt } });
	assert.deepEqual([moved(picked), picked.moves[0]?.to.holiday], [{ 't1-w03-thu': 'Fri 22 Jan, 20:30' }, 'A free Friday'], 'I can still pick it');
	assert.equal(applyPlan(events, picked).some((event) => 'holiday' in event), false, 'the class itself stays as it was');

	const exam = plan(oneDay('2027-03-20'), { holidays });
	assert.deepEqual([moved(exam), exam.moves[0]?.to.holiday], [{ 't1-w11-sat-exam': 'Sat 27 Mar, 08:00' }, 'Black Saturday'], 'an exam has 7 days, so this is the only day left');
});

test('only the classes inside the busy hours move', () => {
	assert.deepEqual(moved(plan({ from: '2027-01-18', to: '2027-01-18', hours: { from: '18:00', to: '20:30' } })), {});
	assert.deepEqual(Object.keys(moved(plan({ from: '2027-01-18', to: '2027-01-18', hours: { from: '18:00', to: '20:31' } }))), ['t1-w03-mon']);
});

test('a deadline moves with its class and keeps its clock time', () => {
	const result = plan(oneDay('2027-02-02'));
	assert.deepEqual(moved(result), { 't1-w05-tue': 'Fri 5 Feb, 20:30', 't1-node-assignment-1-due': 'Fri 5 Feb, 21:45' });
	const due = byId(applyPlan(events, result)).get('t1-node-assignment-1-due');
	assert.ok(due);
	assert.equal(dueAt(due, TZ).toISOString(), '2027-02-05T13:45:00.000Z');
});

test('no moved class breaks a rule, whatever I mark as busy', () => {
	const cases: BusyInput[] = [
		{ from: '2027-01-11', to: '2027-01-16' },
		{ from: '2027-02-08', to: '2027-02-13' },
		{ from: '2027-01-07', to: '2027-01-07', repeatUntil: '2027-03-18' },
		{ from: '2027-02-15', to: '2027-03-06' },
		{ from: '2027-03-15', to: '2027-03-20' },
		{ from: '2027-01-04', to: '2027-01-08', hours: { from: '19:00', to: '22:00' }, repeatUntil: '2027-02-12' }
	];
	for (const input of cases) {
		for (const reason of ['travel', 'illness'] as const) {
			const result = plan(input, { reason });
			const changes = byId(applyPlan(events, result));
			const after = events.map((event) => changes.get(event.id) ?? event).filter((event) => event.kind !== 'deadline' && event.status !== 'excused');
			const busy = busyPeriods(input, TZ);
			const label = `${input.from} ${reason}`;
			const extraDays = after.filter((event) => event.makeUp).map((event) => localDate(event.startsAt, TZ));
			assert.equal(new Set(extraDays).size, extraDays.length, `${label}: two extra classes on one day`);
			for (const event of after) {
				assert.equal(slotProblem(event, TZ), null, `${label}: ${event.id}`);
				if (event.makeUp) assert.ok(!busy.some((period) => overlaps(period, event)), `${label}: ${event.id} is on a busy day`);
				assert.equal(after.find((other) => other.id !== event.id && overlaps(other, event)), undefined, `${label}: ${event.id} overlaps`);
			}
			for (const move of result.moves) for (const slot of move.alternatives) assert.equal(slotProblem(slot, TZ), null);
		}
	}
});

test('a lost week asks for a review, and two weeks ask for a new plan', () => {
	const week = plan({ from: '2027-01-11', to: '2027-01-16' });
	assert.equal(week.size, 'week');
	assert.equal(week.lostDays, 5);
	assert.deepEqual(week.optional, [{ eventId: 't1-w09-mon', title: 'Node lesson 9' }]);
	assert.equal(plan({ from: '2027-01-11', to: '2027-01-24' }).size, 'big');
	assert.deepEqual(plan(oneDay('2027-01-21')).optional, []);
});

test('more than 20% of the classes counts as big, also when it adds up over the term', () => {
	const thursdays = plan({ from: '2027-01-07', to: '2027-01-07', repeatUntil: '2027-03-18' });
	assert.equal(thursdays.lostDays, 11);
	assert.equal(thursdays.lostPercent, 20);
	assert.equal(thursdays.size, 'week', 'exactly 20% is not over 20%');
	const changes = byId(applyPlan(events, thursdays));
	const later = events.map((event) => changes.get(event.id) ?? event);
	assert.equal(plan(oneDay('2027-01-11'), { events: later }).size, 'big');
});

test('an exam moves twice at most, and 7 days at most unless I am ill', () => {
	const first = plan(oneDay('2027-02-10'));
	assert.deepEqual(moved(first), { 't1-w06-wed': 'Fri 12 Feb, 20:30' });
	const exam = events.map((event) => (event.id === 't1-w06-wed' ? { ...event, moves: 2 } : event));
	const twice = plan(oneDay('2027-02-10'), { events: exam });
	assert.match(twice.kept[0]?.why ?? '', /already moved 2 times/);

	const away = { from: '2027-02-10', to: '2027-02-18' };
	assert.match(plan(away).kept.find((item) => item.eventId === 't1-w06-wed')?.why ?? '', /within 7 days/);
	assert.ok(moved(plan(away, { reason: 'illness' }))['t1-w06-wed']);
});

test('exams get a slot before normal classes do', () => {
	const result = plan({ from: '2027-02-09', to: '2027-02-10' });
	assert.equal(moved(result)['t1-w06-wed'], 'Fri 12 Feb, 20:30');
	assert.equal(moved(result)['t1-w06-tue'], 'Fri 19 Feb, 20:30');
});

test('I can pick another free slot, but not a taken or forbidden one', () => {
	const first = plan(oneDay('2027-01-21'));
	const other = first.moves[0]?.alternatives[0];
	assert.ok(other);
	const picked = plan(oneDay('2027-01-21'), { choices: { 't1-w03-thu': other.startsAt } });
	assert.equal(picked.moves[0]?.to.startsAt.getTime(), other.startsAt.getTime());
	assert.notEqual(picked.fingerprint, first.fingerprint);
	for (const wrong of ['2027-01-24T10:00:00Z', '2027-01-25T04:00:00Z', '2027-01-21T12:30:00Z']) {
		assert.throws(() => plan(oneDay('2027-01-21'), { choices: { 't1-w03-thu': new Date(wrong) } }), RuleError);
	}
});

test('the fingerprint changes when the schedule changes between preview and save', () => {
	const before = plan(oneDay('2027-01-21'));
	assert.equal(plan(oneDay('2027-01-21')).fingerprint, before.fingerprint);
	const changed = events.map((event) => (event.id === 't1-w03-thu' ? { ...event, sequence: 1 } : event));
	assert.notEqual(plan(oneDay('2027-01-21'), { events: changed }).fingerprint, before.fingerprint);
});

test('a class I missed can still move within 24 hours, three times a term', () => {
	const morningAfter = toInstant('2027-01-22', '07:00', TZ);
	const result = plan(oneDay('2027-01-21'), { now: morningAfter, reason: 'overtime' });
	assert.equal(result.moves[0]?.emergency, true);
	assert.equal(moved(result)['t1-w03-thu'], 'Fri 22 Jan, 20:30');
	assert.match(plan(oneDay('2027-01-21'), { now: morningAfter, reason: 'overtime', emergenciesUsed: 3 }).kept[0]?.why ?? '', /emergencies/);
	assert.equal(plan(oneDay('2027-01-21'), { now: morningAfter, reason: 'illness', emergenciesUsed: 3 }).moves.length, 1);
	assert.match(plan(oneDay('2027-01-21'), { now: toInstant('2027-01-23', '07:00', TZ) }).kept[0]?.why ?? '', /24 hours/);
});

test('undo brings back the exact schedule and gives calendar apps a new version', () => {
	const result = plan({ from: '2027-01-20', to: '2027-01-23' });
	const after = applyPlan(events, result);
	const before = after.map((changed) => byId(events).get(changed.id) as CourseEvent);
	assert.equal(undoProblem({ before, after }, byId(after), NOW), null);
	const restored = undoChange({ before, after }, byId(after));
	assert.deepEqual(restored.map(({ sequence: _, ...event }) => event), before.map(({ sequence: _, ...event }) => event));
	for (const event of restored) assert.equal(event.sequence, 2);
});

test('undo is refused after another change, or when the old time has passed', () => {
	const result = plan(oneDay('2027-01-21'));
	const after = applyPlan(events, result);
	const before = after.map((changed) => byId(events).get(changed.id) as CourseEvent);
	const now = (patch: Partial<CourseEvent>) => byId(after.map((event) => ({ ...event, ...patch })));
	assert.match(undoProblem({ before, after }, now({ status: 'attended' }), NOW) ?? '', /changed since then/);
	assert.match(undoProblem({ before, after }, now({ endsAt: toInstant('2027-01-22', '21:00', TZ) }), NOW) ?? '', /changed since then/);
	assert.equal(undoProblem({ before, after }, now({ sequence: 9 }), NOW), null, 'a newer version of the same plan is fine');
	assert.ok(undoChange({ before, after }, now({ sequence: 9 })).every(({ sequence }) => sequence === 10));
	assert.match(undoProblem({ before, after }, byId(after), toInstant('2027-01-22', '08:00', TZ)) ?? '', /has passed/);
});

test('busy input is checked', () => {
	assert.equal(busyPeriods({ from: '2027-01-07', to: '2027-01-07', repeatUntil: '2027-01-28' }, TZ).length, 4);
	assert.equal(busyPeriods({ from: '2027-01-04', to: '2027-01-06', hours: { from: '18:00', to: '21:00' } }, TZ).length, 3);
	const wrong: BusyInput[] = [
		{ from: '2027-02-30', to: '2027-03-01' },
		{ from: '2027-01-08', to: '2027-01-07' },
		{ from: '2027-01-07', to: '2027-01-07', hours: { from: '21:00', to: '18:00' } },
		{ from: '2027-01-07', to: '2027-01-07', repeatUntil: '2029-01-07' },
		{ from: '2027-01-07', to: '2027-01-20', repeatUntil: '2027-02-20' },
		{ from: '2027-01-07', to: '2028-01-07' }
	];
	for (const input of wrong) assert.throws(() => busyPeriods(input, TZ), RuleError, JSON.stringify(input));
});
