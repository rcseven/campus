import assert from 'node:assert/strict';
import { test } from 'node:test';
import { showTime } from '../src/rules/time.ts';
import { confirmBusy, freeAgain, listBusy, PlanChanged, previewBusy, undoBusy, type BusyForm } from '../src/services/busy.ts';
import { createTerm } from '../src/services/course.ts';
import { testCampus, withClock } from './helpers.ts';
import { termFixture, TZ } from './term-fixture.ts';

const base = await testCampus('busy');
const campus = withClock(base, '2027-01-18T03:00:00Z');
const { store } = campus;
await createTerm(campus, termFixture());

const day = (from: string, to = from, extra: Partial<BusyForm> = {}): BusyForm => ({ from, to, reason: 'travel', ...extra });
const schedule = async () => (await store.events.list()).map(({ sequence: _, ...event }) => event);
const startOf = async (id: string) => showTime((await store.events.get(id))?.startsAt ?? new Date(0), TZ);
const mark = async (form: BusyForm) => confirmBusy(campus, form, (await previewBusy(campus, form)).fingerprint);

test('a preview saves nothing, a confirm moves the class, and undo restores the exact schedule', async () => {
	const before = await schedule();
	const plan = await previewBusy(campus, day('2027-01-21'));
	assert.deepEqual(await schedule(), before);
	assert.equal(await store.busy.count(), 0);

	const { changeId, summary } = await confirmBusy(campus, day('2027-01-21', '2027-01-21', { note: '  Trip to Cebu  ' }), plan.fingerprint);
	assert.equal(summary, 'Thu 21 Jan (travel): 1 date moved');
	assert.equal(await startOf('t1-w03-thu'), 'Fri 22 Jan, 20:30');
	assert.equal((await store.events.get('t1-w03-cards-4'))?.status, 'excused');
	assert.deepEqual((await listBusy(campus)).map(({ days, note }) => ({ days, note })), [{ days: 'Thu 21 Jan (travel)', note: 'Trip to Cebu' }]);

	await undoBusy(campus, changeId);
	assert.deepEqual(await schedule(), before);
	assert.equal((await store.events.get('t1-w03-thu'))?.sequence, 2, 'calendar apps see a newer version');
	assert.deepEqual(await listBusy(campus), []);
	await assert.rejects(undoBusy(campus, changeId), /already undone/);
});

test('if the schedule changed after the preview, nothing is saved and there is a new preview', async () => {
	const form = day('2027-01-28');
	const plan = await previewBusy(campus, form);
	const { changeId } = await mark(day('2027-01-29'));
	const before = await schedule();
	await assert.rejects(confirmBusy(campus, form, plan.fingerprint), (error) => error instanceof PlanChanged && error.plan.fingerprint !== plan.fingerprint);
	assert.deepEqual(await schedule(), before);
	await undoBusy(campus, changeId);
});

test('two windows that confirm at the same moment move the class once', async () => {
	const form = day('2027-01-28');
	const { fingerprint } = await previewBusy(campus, form);
	const results = await Promise.allSettled([1, 2, 3].map(() => confirmBusy(campus, form, fingerprint)));
	assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
	assert.ok(results.every((result) => result.status === 'fulfilled' || result.reason instanceof PlanChanged));
	assert.equal((await store.events.get('t1-w04-thu'))?.moves, 1);
	assert.equal(await store.busy.count({ removedAt: null }), 1);
	await freeAgain(campus, (await listBusy(campus))[0]?.id ?? '');
	assert.equal(await startOf('t1-w04-thu'), 'Thu 28 Jan, 20:30');
});

test('a lost week asks the professor for a review, and undo closes that request', async () => {
	const { changeId, plan } = await mark(day('2027-02-22', '2027-02-27', { reason: 'family' }));
	assert.equal(plan.size, 'week');
	const [request] = await store.inbox.list({ doneAt: null });
	assert.equal(request?.kind, 'review-plan');
	assert.match(request?.text ?? '', /5 class days moved/);
	await undoBusy(campus, changeId);
	assert.equal(await store.inbox.count({ doneAt: null }), 0);
});

test('a day that is over says why its class stays an absence, and there is nothing to save', async () => {
	const plan = await previewBusy(campus, day('2027-01-12'));
	assert.equal(plan.over, true);
	assert.match(plan.kept[0]?.why ?? '', /More than 24 hours ago/);
	await assert.rejects(confirmBusy(campus, day('2027-01-12'), plan.fingerprint), /nothing to save/);
	assert.equal((await previewBusy(campus, day('2027-01-18'))).over, false, 'today is not over');
});

test('free after all: the class goes back if it can, or else stays where it is', async () => {
	await mark(day('2027-02-04'));
	await store.events.change('t1-w05-thu', {}, { title: 'Another class' });
	const entry = (await listBusy(campus))[0];
	const result = await freeAgain(campus, entry?.id ?? '');
	assert.equal(result.movedBack, false);
	assert.match(result.why ?? '', /changed since then/);
	assert.equal(await startOf('t1-w05-thu'), 'Fri 5 Feb, 20:30');
	assert.deepEqual(await listBusy(campus), []);
	await assert.rejects(freeAgain(campus, entry?.id ?? ''), /already removed/);
});

test('the fourth emergency of a term is refused', async () => {
	// Missed on Monday to Wednesday and marked the next morning each time
	for (const date of ['2027-03-01', '2027-03-02', '2027-03-03']) {
		campus.set(new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString());
		const { plan } = await mark(day(date, date, { reason: 'overtime' }));
		assert.equal(plan.moves[0]?.emergency, true, date);
	}
	campus.set('2027-03-05T00:00:00Z');
	const fourth = await previewBusy(campus, day('2027-03-04', '2027-03-04', { reason: 'overtime' }));
	assert.match(fourth.kept[0]?.why ?? '', /All 3 emergencies/);
	assert.equal((await previewBusy(campus, day('2027-03-04', '2027-03-04', { reason: 'illness' }))).moves.length, 1);
	campus.set('2027-01-18T03:00:00Z');
});

test('a term that has started cannot be rebuilt', async () => {
	await assert.rejects(createTerm(campus, termFixture()), /already started/);
});

test('wrong input is refused with a clear message', async () => {
	await assert.rejects(previewBusy(campus, day('2027-13-01')), /Use dates like/);
	await assert.rejects(previewBusy(campus, day('2027-01-21', '2027-01-21', { reason: 'lazy' as never })), /The reason must be/);
	await assert.rejects(undoBusy(campus, 'nothing'), /does not exist/);
});
