import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { GraderSheet } from '../src/rules/scoring.ts';
import { createTerm } from '../src/services/course.ts';
import { exportProgress } from '../src/services/export.ts';
import { reportCard } from '../src/services/grades.ts';
import { appealGrade, closeExpired, getWork, listWork, noteHelp, publish, reviewWork, saveAnswer, scoreWork, startWork, submitWork } from '../src/services/work.ts';
import { testCampus, withClock } from './helpers.ts';
import { termFixture, topicFixture } from './term-fixture.ts';

const base = await testCampus('work');
const campus = withClock(base, '2027-01-04T00:00:00Z');
const { store, config } = campus;
await createTerm(campus, termFixture());
await store.topics.add(topicFixture('order'), topicFixture('errors', 2));

const SECRET = 'TOPSECRET';
const quiz = (id: string, extra: object = {}) => ({
	id,
	timeLimitMin: 30,
	items: [
		{ id: 'q1', kind: 'exact', points: 6, prompt: 'What does it print?', code: 'console.log(1)', answers: [`1 ${SECRET}`], why: `${SECRET} explanation` },
		{ id: 'q2', kind: 'open', points: 4, prompt: 'Why?', why: `${SECRET} model answer`, rubric: [{ id: 'a', points: 4, text: `${SECRET} rubric` }] }
	],
	...extra
});
const scriptQuiz = (id: string, extra: object = {}) => ({ ...quiz(id, extra), items: [quiz(id).items[0]] });
const sheet = (points: number): GraderSheet => ({ items: [{ id: 'q2', lines: [{ id: 'a', points, quote: 'my words' }] }] });
const everythingIsee = async (id: string) => JSON.stringify([await getWork(campus, id), await listWork(campus, 1), await exportProgress(campus)]);

test('a quiz from start to grade, without showing an answer too early', async () => {
	const id = 't1-node-quiz-1';
	assert.equal((await getWork(campus, id)).state, 'planned');
	await publish(campus, quiz(id));
	assert.equal((await getWork(campus, id)).state, 'locked');
	await assert.rejects(startWork(campus, id), /opens on Sat 9 Jan, 07:30/);

	campus.set('2027-01-09T00:00:00Z');
	const attempt = await startWork(campus, id);
	assert.equal(attempt.closesAt?.toISOString(), '2027-01-09T00:30:00.000Z');
	assert.equal((await startWork(campus, id)).id, attempt.id, 'a second tab gets the same attempt');
	await saveAnswer(campus, attempt.id, 'q1', `1, ${SECRET.toLowerCase()}`);
	await saveAnswer(campus, attempt.id, 'q2', 'Because of the queue');
	assert.doesNotMatch(await everythingIsee(id), new RegExp(SECRET));
	await assert.rejects(reviewWork(campus, id), /after you hand in/);

	campus.set('2027-01-09T00:20:00Z');
	const result = await submitWork(campus, id);
	assert.equal(result.waiting, 1);
	assert.equal(result.grade, null);
	assert.equal((await getWork(campus, id)).state, 'submitted');
	assert.equal((await store.events.get('t1-w01-sat-quiz'))?.status, 'attended');
	await assert.rejects(saveAnswer(campus, attempt.id, 'q1', 'changed'), /already handed in/);
	await assert.rejects(submitWork(campus, id), /already handed in/);
	await assert.rejects(startWork(campus, id), /already handed in/);
	const review = await reviewWork(campus, id);
	assert.deepEqual(review[0]?.right, [`1 ${SECRET}`]);
	assert.equal(review[1]?.why, '', 'the model answer waits for the grade');

	await assert.rejects(scoreWork(campus, id, { sheets: [sheet(3)] }), /two graders/);
	assert.equal((await scoreWork(campus, id, { sheets: [sheet(4), sheet(2)] })).needsThird, true);
	const { grade } = await scoreWork(campus, id, { sheets: [sheet(4), sheet(2), sheet(3)] });
	assert.equal(grade?.score, 9_000);
	assert.deepEqual(grade?.items[1]?.lost, [{ points: 1, rule: `${SECRET} rubric`, quote: 'my words' }]);
	assert.equal(await store.inbox.count({ doneAt: null }), 0);
	await assert.rejects(scoreWork(campus, id, { sheets: [sheet(4), sheet(4)] }), /Only an appeal/);
});

test('an appeal can raise or lower the score, and the old score stays on record', async () => {
	const id = 't1-node-quiz-1';
	await assert.rejects(appealGrade(campus, id, 'unfair'), /at least 20/);
	await appealGrade(campus, id, 'Rubric line a: I named the queue in my first sentence.');
	await assert.rejects(appealGrade(campus, id, 'Rubric line a: I named the queue in my first sentence.'), /already waiting/);
	const { grade } = await scoreWork(campus, id, { sheets: [sheet(2), sheet(2)], appeal: 'Fresh graders', overrides: { q1: { points: 5, why: 'Format was unclear' } } });
	assert.equal(grade?.score, 7_000);
	assert.deepEqual(grade?.history.map(({ score }) => score), [9_000]);
	assert.equal(await store.inbox.count({ doneAt: null }), 0);
});

test('questions and answers are frozen as soon as I have started', async () => {
	await assert.rejects(publish(campus, quiz('t1-node-quiz-1')), /can't change any more/);
	const id = 't1-node-quiz-2';
	campus.set('2027-01-16T00:00:00Z');
	const sealed = scriptQuiz(id);
	await publish(campus, sealed);
	const folder = join(config.courseDir, 'grading/sealed');
	await mkdir(folder, { recursive: true });
	await writeFile(join(folder, `${id}.json`), JSON.stringify({ ...sealed, items: [{ ...sealed.items[0], answers: ['something easier'] }] }));
	await startWork(campus, id);
	await assert.rejects(submitWork(campus, id), /changed after it was published/);
	await writeFile(join(folder, `${id}.json`), JSON.stringify(sealed));
	const key = await store.keys.get(id);
	await store.keys.change(id, {}, { items: key?.items.map((item) => ({ ...item, answers: ['easier'] })) ?? [] });
	await assert.rejects(submitWork(campus, id), /answer key of t1-node-quiz-2 changed/);
	await store.keys.change(id, {}, { items: key?.items ?? [] });
	assert.equal((await submitWork(campus, id)).grade?.score, 0, 'an empty answer is zero');
});

test('when the time is up, answers are refused and the quiz hands itself in', async () => {
	const id = 't1-node-quiz-3';
	campus.set('2027-01-23T00:00:00Z');
	await publish(campus, scriptQuiz(id));
	const { id: attempt } = await startWork(campus, id);
	campus.set('2027-01-23T00:29:59Z');
	await saveAnswer(campus, attempt, 'q1', `1 ${SECRET}`);
	campus.set('2027-01-23T00:30:06Z');
	await assert.rejects(saveAnswer(campus, attempt, 'q1', 'too late'), /time is up.*not saved/);
	assert.deepEqual(await closeExpired(campus), { closed: 1, problems: [] });
	const { grade, attempt: closed } = await getWork(campus, id);
	assert.equal(closed?.submittedAt?.toISOString(), '2027-01-23T00:30:00.000Z');
	assert.equal(grade?.score, 10_000);
	assert.deepEqual(await closeExpired(campus), { closed: 0, problems: [] });
});

test('a practice test needs a subject that exists', async () => {
	await assert.rejects(publish(campus, { ...quiz('practice-typo'), practice: true, kind: 'quiz', subject: 'nodee', title: 'Typo' }), /no subject "nodee"\. The subjects are node, sql, interview/);
	assert.equal(await store.assessments.get('practice-typo'), null);
});

test('two tabs that save different answers at once keep both', async () => {
	await publish(campus, { ...quiz('practice-tabs'), practice: true, kind: 'quiz', subject: 'node', title: 'Tabs', timeLimitMin: null });
	const { id } = await startWork(campus, 'practice-tabs');
	await Promise.all([saveAnswer(campus, id, 'q1', 'one'), saveAnswer(campus, id, 'q2', 'two'), saveAnswer(campus, id, 'q1', 'one')]);
	assert.deepEqual((await store.attempts.get(id))?.answers, { q1: 'one', q2: 'two' });
	await assert.rejects(saveAnswer(campus, id, 'q9', 'x'), /does not exist/);
	await assert.rejects(saveAnswer(campus, id, 'q1', 'x'.repeat(60_001)), /at most/);
});

test('practice can be repeated and never counts', async () => {
	const id = 'practice-loop';
	await publish(campus, { ...scriptQuiz(id), practice: true, kind: 'quiz', subject: 'node', title: 'Loop' });
	for (const run of [1, 2]) {
		const attempt = await startWork(campus, id);
		assert.equal(attempt.id, `${id}--${run}`);
		assert.equal((await submitWork(campus, id)).grade, null);
		assert.equal((await getWork(campus, id)).state, 'graded');
	}
	const term = await store.terms.get('t1');
	assert.ok(term);
	const card = await reportCard(campus, term);
	assert.ok(card.subjects.every(({ works }) => works.every(({ work }) => !work.practice)));
});

test('late work loses 10 points a day, and a quiz closes after 3 days', async () => {
	const id = 't1-node-quiz-4';
	campus.set('2027-01-30T00:00:00Z');
	await publish(campus, scriptQuiz(id));
	campus.set('2027-02-01T10:00:00Z');
	assert.equal((await getWork(campus, id)).state, 'late');
	const attempt = await startWork(campus, id);
	await saveAnswer(campus, attempt.id, 'q1', `1 ${SECRET}`);
	const { grade } = await submitWork(campus, id);
	assert.equal(grade?.raw, 10_000);
	assert.equal(grade?.score, 8_000);
	campus.set('2027-02-06T00:00:00Z');
	await publish(campus, scriptQuiz('t1-node-quiz-5'));
	campus.set('2027-02-09T14:00:00Z');
	assert.equal((await getWork(campus, 't1-node-quiz-5')).state, 'missed');
	await assert.rejects(startWork(campus, 't1-node-quiz-5'), /is closed/);
});

test('questions that come after their slot cost me nothing, and I get a week for them', async () => {
	const id = 't1-node-quiz-7';
	const nodeQuizzes = async () => {
		const term = await store.terms.get('t1');
		assert.ok(term);
		const node = (await reportCard(campus, term)).subjects[0];
		return { counted: node?.result.parts.find(({ part }) => part === 'quiz')?.counted, zeros: node?.zeros.map(({ work }) => work.id) };
	};
	campus.set('2027-02-19T00:00:00Z');
	const before = await nodeQuizzes();
	assert.ok(before.zeros?.includes('t1-node-quiz-5'), 'this one had questions and was not handed in');
	campus.set('2027-02-25T00:00:00Z');
	assert.equal((await getWork(campus, id)).state, 'planned');
	assert.deepEqual(await nodeQuizzes(), before);

	await publish(campus, scriptQuiz(id));
	const { state, window } = await getWork(campus, id);
	assert.equal(state, 'open');
	assert.equal(window.dueAt?.toISOString(), '2027-03-04T13:59:00.000Z');
	campus.set('2027-03-04T13:00:00Z');
	const attempt = await startWork(campus, id);
	await saveAnswer(campus, attempt.id, 'q1', `1 ${SECRET}`);
	assert.equal((await submitWork(campus, id)).grade?.score, 10_000);
});

const lab = (id: string, folder: string, topics = ['order']) => ({
	id,
	folder,
	topics,
	items: [
		{ id: 'order', kind: 'check', points: 50, prompt: 'Keep the order', answers: ['order kept'], why: 'One queue' },
		{ id: 'errors', kind: 'check', points: 50, prompt: 'Lose no error', answers: ['no lost errors'], why: 'Await it' }
	]
});
const writeCheck = async (folder: string, script: string) => {
	await mkdir(join(config.courseDir, 'labs', folder), { recursive: true });
	await writeFile(join(config.courseDir, 'labs', folder, 'check.sh'), script);
};

test('a lab runs its own check, and hints and "show me" cost points', async () => {
	const id = 't1-node-lab-1';
	campus.set('2027-01-09T01:00:00Z');
	await publish(campus, lab(id, 'node/order'));
	await startWork(campus, id);
	await assert.rejects(submitWork(campus, id), /check.sh is missing/);
	await writeCheck('node/order', 'echo "starting"; echo "PASS order kept"; echo "FAIL no lost errors"; echo "$MONGODB_URI$SECRET_FOR_TEST" >&2; exit 1');
	await noteHelp(campus, id, null);
	const result = await submitWork(campus, id);
	assert.deepEqual(result.check?.lines, [{ ok: true, name: 'order kept' }, { ok: false, name: 'no lost errors' }]);
	assert.equal(result.grade?.raw, 5_000);
	assert.equal(result.grade?.score, 4_500);
	assert.equal(result.grade?.items[1]?.lost[0]?.rule, 'Check: no lost errors');

	campus.set('2027-01-16T01:00:00Z');
	await publish(campus, lab('t1-node-lab-2', 'node/shown'));
	await writeCheck('node/shown', 'echo "PASS order kept"; echo "PASS no lost errors"');
	await startWork(campus, 't1-node-lab-2');
	await noteHelp(campus, 't1-node-lab-2', 'errors');
	assert.equal((await submitWork(campus, 't1-node-lab-2')).grade?.score, 5_000);
	const topic = await store.topics.get('order');
	assert.deepEqual([topic?.level, topic?.assisted, topic?.redoOn], [0, true, '2027-01-23'], 'not passed, and a full answer was shown');
});

test('a passed lab raises its topics, and doing it alone counts as the redo', async () => {
	const levels = async () => (await store.topics.list({ id: { in: ['order', 'errors'] } }, { sort: 'order' })).map(({ level, assisted }) => [level, assisted]);
	const pass = async (id: string, help: boolean) => {
		await publish(campus, lab(id, 'node/shown', ['order', 'errors']));
		await startWork(campus, id);
		if (help) await noteHelp(campus, id, null);
		return submitWork(campus, id);
	};
	campus.set('2027-01-30T01:00:00Z');
	await pass('t1-node-lab-4', true);
	assert.deepEqual(await levels(), [[2, true], [2, false]], 'a hint is not enough for the redo');
	campus.set('2027-02-06T01:00:00Z');
	await pass('t1-node-lab-5', false);
	assert.deepEqual(await levels(), [[3, false], [3, false]]);
	assert.deepEqual((await store.topics.get('errors'))?.evidence.map(({ level, text }) => `${level} ${text}`), ['2 Node lab 4: 100.00, 1 hint', '3 Node lab 5: 100.00, no hints']);
	await assert.rejects(publish(campus, lab('t1-node-lab-8', 'node/shown', ['magic'])), /no topic magic/);
	await assert.rejects(publish(campus, lab('t1-node-lab-8', 'node/shown', [])), /must name its "topics"/);
});

test('a lab can still be handed in weeks later, for zero points, because I need all of them to pass', async () => {
	campus.set('2027-01-23T01:00:00Z');
	await publish(campus, lab('t1-node-lab-3', 'node/shown'));
	campus.set('2027-02-20T01:00:00Z');
	await startWork(campus, 't1-node-lab-3');
	const { grade } = await submitWork(campus, 't1-node-lab-3');
	assert.equal(grade?.raw, 10_000);
	assert.equal(grade?.score, 0);
	const term = await store.terms.get('t1');
	assert.ok(term);
	const node = (await reportCard(campus, term)).subjects[0];
	assert.ok(!node?.result.labsMissing.includes('t1-node-lab-3'));
	assert.ok(node?.result.labsMissing.includes('t1-node-lab-7'));
});

test('graded tests need 60% script points and a time limit, and unknown work is refused', async () => {
	const items = quiz('x').items;
	await assert.rejects(publish(campus, quiz('t1-node-quiz-8', { items: [{ ...items[0], points: 5 }, { ...items[1], points: 5, rubric: [{ id: 'a', points: 5, text: 'x' }] }] })), /50% of the points/);
	await assert.rejects(publish(campus, quiz('t1-node-quiz-8', { timeLimitMin: null })), /time limit/);
	await assert.rejects(publish(campus, quiz('t1-node-quiz-99')), /not in the timetable/);
	await assert.rejects(publish(campus, scriptQuiz('t1-sql-final')), /which half/);
	await assert.rejects(getWork(campus, 'nothing'), /There is no quiz/);
	await assert.rejects(noteHelp(campus, 't1-node-quiz-8', null), /only for labs/);
});

test('a one-sitting final scores both halves, and a retake comes 7 days later and stops at 80', async () => {
	const halves = (id: string, extra: object = {}) => ({
		...scriptQuiz(id, extra),
		items: [
			{ ...quiz(id).items[0], id: 'w', half: 'written' },
			{ ...quiz(id).items[0], id: 'h', points: 2, half: 'handson' }
		]
	});
	campus.set('2027-03-17T12:30:00Z');
	await publish(campus, halves('t1-sql-final'));
	const first = await startWork(campus, 't1-sql-final');
	await saveAnswer(campus, first.id, 'w', `1 ${SECRET}`);
	const { grade } = await submitWork(campus, 't1-sql-final');
	assert.deepEqual(grade?.halves, { written: 10_000, handson: 0 });
	assert.equal(grade?.score, 5_000, 'both halves count the same');

	const retake = halves('t1-sql-final-retake', { retakeOf: 't1-sql-final' });
	await assert.rejects(publish(campus, retake, new Date('2027-03-22T12:30:00Z')), /on or after/);
	await assert.rejects(publish(campus, retake, new Date('2027-03-28T02:00:00Z')), /Sunday/);
	await publish(campus, retake, new Date('2027-03-29T12:30:00Z'));
	campus.set('2027-03-29T12:30:00Z');
	const second = await startWork(campus, 't1-sql-final-retake');
	await saveAnswer(campus, second.id, 'w', `1 ${SECRET}`);
	await saveAnswer(campus, second.id, 'h', `1 ${SECRET}`);
	assert.deepEqual((await submitWork(campus, 't1-sql-final-retake')).grade?.halves, { written: 8_000, handson: 8_000 });
	const term = await store.terms.get('t1');
	assert.ok(term);
	const sql = (await reportCard(campus, term)).subjects[1];
	assert.equal(sql?.result.handsOn, 8_000);
	assert.equal(sql?.result.parts.find(({ part }) => part === 'final')?.average, 8_000);
});
