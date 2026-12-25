import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { GraderSheet } from '../src/rules/scoring.ts';
import { addCard } from '../src/services/cards.ts';
import { createTerm } from '../src/services/course.ts';
import { publish, scoreWork } from '../src/services/work.ts';
import { api } from '../src/web/api.ts';
import { pages } from '../src/web/pages/index.ts';
import { testCampus, withClock } from './helpers.ts';
import { termFixture, topicFixture } from './term-fixture.ts';
import { serve } from './web-helpers.ts';

const base = await testCampus('web');
const campus = withClock(base, '2027-01-08T10:00:00Z');
const { store, config } = campus;
await createTerm(campus, termFixture());
const { call, get, post, port } = await serve(campus);

const SECRET = 'TOPSECRET';
const QUIZ = 't1-node-quiz-1';
const LAB = 't1-node-lab-1';
const PRACTICE = 'practice-web';
const items = (right: string) => [
	{ id: 'q1', kind: 'exact', points: 4, prompt: 'What does it print?', code: '<b>1</b>', answers: [`1 ${SECRET}`], why: `${SECRET} explanation` },
	{ id: 'q2', kind: 'choice', points: 2, prompt: 'Which **one**?', choices: ['first', 'second'], answers: [right], why: `${SECRET} choice` },
	{ id: 'q3', kind: 'open', points: 2, prompt: 'Why?', why: `${SECRET} model answer`, rubric: [{ id: 'a', points: 2, text: `${SECRET} rubric` }] }
];
const quiz = (id: string, right = 'first') => ({ id, timeLimitMin: 30, instructions: 'No notes', items: items(right) });

test('only the app itself gets an answer, and other websites get nothing', async () => {
	assert.equal((await get('/')).status, 200);
	assert.equal((await call('GET', '/', { headers: { Host: `localhost:${port}` } })).status, 200);
	const readers: Record<string, string>[] = [{ Host: 'evil.example' }, { Host: `evil.example:${port}` }, { Host: '127.0.0.1' }, { 'Sec-Fetch-Site': 'cross-site' }];
	for (const headers of readers) {
		const answer = await call('GET', '/', { headers });
		assert.equal(answer.status, 403, JSON.stringify(headers));
		assert.doesNotMatch(answer.text, /Classes today/);
	}
	const body = { text: 'Is this from another website?' };
	const senders: Record<string, string>[] = [{ Origin: 'https://evil.example' }, { Origin: 'null' }, { Origin: '' }, { Origin: `http://localhost:${port}` }, { 'Sec-Fetch-Site': 'cross-site' }];
	for (const headers of senders) {
		assert.equal((await call('POST', '/api/questions', { body, headers })).status, 403, JSON.stringify(headers));
	}
	assert.equal(await store.inbox.count(), 0);
	assert.equal((await post('/api/questions', body)).json.success, true);
	assert.equal(await store.inbox.count(), 1);
});

test('only small JSON objects are read, and nothing else is saved', async () => {
	const send = async (body: string, type = 'application/json') => (await call('POST', '/api/questions', { body, headers: { 'Content-Type': type } })).status;
	const text = JSON.stringify({ text: 'A question from a form' });
	assert.equal(await send(text, 'text/plain'), 415);
	assert.equal(await send('text=hello', 'application/x-www-form-urlencoded'), 415);
	for (const broken of ['{', '[1]', 'null', '"text"', '']) assert.equal(await send(broken), 400, broken);
	assert.equal(await send(JSON.stringify({ text: 5 })), 400);
	assert.equal(await send(JSON.stringify({ text: { $ne: null } })), 400);
	assert.equal(await send(JSON.stringify({ text: 'x'.repeat(5_001) })), 400);
	assert.equal(await send(JSON.stringify({ text: 'x'.repeat(300_000) })), 413);
	assert.equal(await store.inbox.count(), 1);
});

test('unknown addresses, wrong methods and paths out of the folder are refused', async () => {
	for (const path of ['/nothing', '/public/server.ts', '/public/../server.ts', '/public/%2e%2e/server.ts', '/quizzes/%2e%2e/study.ts', '/quizzes/no-such-quiz', '/grading/sealed/x.json', '//evil.example/', '/study.ts']) assert.equal((await get(path)).status, 404, path);
	assert.equal((await get('/api/questions')).status, 405);
	assert.equal((await call('DELETE', '/api/questions')).status, 405);
	const { status, text } = await call('HEAD', '/');
	assert.deepEqual([status, text], [200, '']);
});

test('every answer has the security headers, and no page needs an inline script or style', async () => {
	for (const path of ['/', '/calendar', '/healthz', '/public/app.js', '/nothing', '/api/nothing']) {
		const { headers, text } = await get(path);
		assert.match(String(headers['content-security-policy']), /default-src 'none'; script-src 'self'.*frame-ancestors 'none'/, path);
		assert.equal(headers['x-content-type-options'], 'nosniff');
		assert.equal(headers['access-control-allow-origin'], undefined);
		if (headers['content-type']?.startsWith('text/html')) assert.doesNotMatch(text, /<script(?![^>]* blocking="render" src="\/public\/)|<style|\sstyle=|\son[a-z]+="|(src|href)="https?:/, path);
	}
	const first = await get('/public/app.css');
	const again = await call('GET', '/public/app.css', { headers: { 'If-None-Match': String(first.headers.etag) } });
	assert.deepEqual([first.status, again.status, again.text], [200, 304, '']);
});

/** Every address that can be read, so a new page is covered without a change here. */
const addresses = [...pages, ...api].filter(({ method }) => method === 'GET').flatMap(({ path }) => (path.includes(':id') ? [QUIZ, LAB, PRACTICE].map((id) => path.replace(':id', id)) : [path]));
const everything = async (): Promise<string> => (await Promise.all([...addresses, '/calendar?view=week&date=2027-01-09'].map(get))).map(({ text }) => text).join('\n');

test('no answer, explanation or rubric leaves the app before I hand in', async () => {
	const nothing = new RegExp(SECRET, 'i');
	await publish(campus, quiz(QUIZ));
	await store.topics.add(topicFixture('node-1'));
	await publish(campus, { id: LAB, folder: 'node/web', topics: ['node-1'], items: [{ id: 'c1', kind: 'check', points: 2, prompt: 'Keep the order', answers: [`order kept ${SECRET}`], why: `${SECRET} one queue` }] });
	await publish(campus, { ...quiz(PRACTICE), practice: true, kind: 'quiz', subject: 'node', title: 'Practice' });
	await mkdir(join(config.courseDir, 'labs/node/web'), { recursive: true });
	await writeFile(join(config.courseDir, 'labs/node/web/check.sh'), 'echo "PASS something else"');
	assert.doesNotMatch(await everything(), nothing);
	assert.match((await post(`/api/work/${QUIZ}/start`)).json.message, /opens on Sat 9 Jan, 07:30/);

	campus.set('2027-01-09T00:00:00Z');
	const replies: string[] = [await everything()];
	const start = await post(`/api/work/${QUIZ}/start`);
	assert.deepEqual(start.json.data, { go: `/quizzes/${QUIZ}` });
	const attempt = /data-attempt="([^"]+)"/.exec((await get(`/quizzes/${QUIZ}`)).text)?.[1];
	assert.equal(attempt, `${QUIZ}--1`);
	for (const [item, value] of [['q1', '1 <i>x</i>'], ['q2', 'first'], ['q3', 'Because of the queue']]) {
		const saved = await call('PUT', `/api/attempts/${attempt}/answers/${item}`, { body: { value } });
		assert.deepEqual(saved.json, { success: true, message: '', data: { savedAt: '08:00', note: '', isUnclear: false } });
		replies.push(saved.text);
	}
	replies.push(start.text, (await post(`/api/work/${LAB}/start`)).text, (await post(`/api/work/${LAB}/check`)).text, (await post(`/api/work/${PRACTICE}/start`)).text, await everything());
	assert.doesNotMatch(replies.join('\n'), nothing);
	const running = (await get(`/quizzes/${QUIZ}`)).text;
	assert.match(running, /1 &lt;i&gt;x&lt;\/i&gt;/, 'what I typed comes back as text');
	assert.match(running, /<code>&lt;b&gt;1&lt;\/b&gt;<\/code>/);
	assert.match(running, /3 of 3 answered/);
	assert.match(running, /id="save-state"[^>]*>Not saving yet</, 'the bar claims nothing before the script runs');
	assert.match((await get(`/labs/${QUIZ}`)).headers.location ?? '', /^\/quizzes\//);

	const handedIn = await post(`/api/work/${QUIZ}/submit`);
	assert.equal(handedIn.json.message, 'Handed in. The open answers wait for grading');
	assert.doesNotMatch(handedIn.text, nothing);
	const result = (await get(`/quizzes/${QUIZ}`)).text;
	assert.match(result, new RegExp(`1 ${SECRET}`), 'the right answer of a scored question');
	assert.doesNotMatch(result, /model answer|rubric/, 'these wait for the graders');
	assert.equal((await call('PUT', `/api/attempts/${attempt}/answers/q1`, { body: { value: `1 ${SECRET}` } })).status, 400);

	const sheet: GraderSheet = { items: [{ id: 'q3', lines: [{ id: 'a', points: 1, quote: 'the queue' }] }] };
	await scoreWork(campus, QUIZ, { sheets: [sheet, sheet] });
	const graded = (await get(`/quizzes/${QUIZ}`)).text;
	assert.match(graded, /model answer/);
	assert.match(graded, /rubric<blockquote>the queue<\/blockquote>/);
	assert.match((await get('/grades')).text, /37\.50/);
});

test('a typed number shows how it was read, and never if it is right', async () => {
	const id = 'practice-number';
	await publish(campus, { id, practice: true, kind: 'quiz', subject: 'node', title: 'Number', items: [{ id: 'q1', kind: 'number', points: 1, prompt: 'How many?', answers: ['50'], tolerance: 5, why: 'Because' }] });
	await post(`/api/work/${id}/start`);
	const save = async (value: string) => (await call('PUT', `/api/attempts/${id}--1/answers/q1`, { body: { value } })).json.data;
	const label = async () => /class="save-state ([^"]*)"[^>]*>([^<]*)</.exec((await get(`/quizzes/${id}`)).text)?.slice(1).map((text) => text.trim());
	assert.deepEqual(await save('50 per second'), { savedAt: '08:00', note: 'read as 50', isUnclear: false });
	assert.deepEqual(await label(), ['', 'Saved, read as 50']);
	assert.deepEqual(await save('100 / 2 = 50'), { savedAt: '08:00', note: 'read as 100', isUnclear: false }, 'a wrong one looks the same');
	assert.deepEqual(await save('about 50'), { savedAt: '08:00', note: 'but this is not a number', isUnclear: true });
	assert.deepEqual(await label(), ['bad', 'Saved, but this is not a number']);
	assert.deepEqual(await save(''), { savedAt: '08:00', note: '', isUnclear: false });
	assert.deepEqual(await label(), ['', '']);
});

test('a choice does not show which one is right', async () => {
	const texts: string[] = [];
	for (const right of ['first', 'second']) {
		const id = `practice-${right === 'first' ? 'one' : 'two'}`;
		await publish(campus, { ...quiz(id, right), practice: true, kind: 'quiz', subject: 'node', title: 'Same' });
		await post(`/api/work/${id}/start`);
		texts.push((await get(`/quizzes/${id}`)).text.replaceAll(id, 'ID'));
	}
	assert.match(texts[0] ?? '', /value="first"/);
	assert.equal(texts[0], texts[1]);
});

test('a busy day over the web: preview, save, a changed plan, undo, and free after all', async () => {
	campus.set('2027-01-18T03:00:00Z');
	const form = { from: '2027-01-21', to: '2027-01-21', reason: 'travel', note: '<b>Cebu</b>', hours: null, repeatUntil: '', choices: {}, view: 'month' };
	const calendarFile = (await get('/calendar.ics')).text;
	const preview = await post('/api/busy/preview', form);
	assert.match(preview.json.data?.['html'] ?? '', /Interview lesson 3[^]*Fri 22 Jan, 20:30 to 21:30/);
	assert.equal(await store.busy.count(), 0);

	const old = await post('/api/busy/confirm', { ...form, fingerprint: 'something old' });
	assert.equal(old.status, 409);
	assert.equal(old.json.success, false);
	assert.match(old.json.message, /Nothing was saved/);
	assert.equal(old.json.data?.['fingerprint'], preview.json.data?.['fingerprint']);
	assert.equal(await store.busy.count(), 0);

	const saved = await post('/api/busy/confirm', { ...form, fingerprint: preview.json.data?.['fingerprint'] });
	const go = saved.json.data?.['go'] ?? '';
	const after = (await get(go)).text;
	assert.match(after, /<strong>Saved\.<\/strong> Thu 21 Jan \(travel\): 1 date moved/);
	assert.match(after, /&lt;b&gt;Cebu&lt;\/b&gt;/);
	assert.notEqual((await get('/calendar.ics')).text, calendarFile);

	const undo = await post(/data-post="(\/api\/changes\/[^"]+)"/.exec(after)?.[1] ?? '');
	assert.equal(undo.json.message, 'Undone. Your schedule is as it was before');
	assert.doesNotMatch((await get(go)).text, /<strong>Saved/, 'the same address does not offer the undo again');
	assert.match((await get('/calendar')).text, /None from today on/);

	const again = await post('/api/busy/preview', form);
	await post('/api/busy/confirm', { ...form, fingerprint: again.json.data?.['fingerprint'] });
	const free = /data-post="(\/api\/busy\/[^"]+\/free)"/.exec((await get('/calendar')).text)?.[1] ?? '';
	assert.match((await post(free)).json.message, /back where they were/);
	assert.equal((await store.events.get('t1-w03-thu'))?.startsAt.toISOString(), '2027-01-21T12:30:00.000Z');

	for (const wrong of [{ from: 'tomorrow' }, { to: '2027-01-20' }, { reason: 'lazy' }, { hours: { from: '25:00', to: '26:00' } }, { choices: { 't1-w03-thu': 'never' } }, { from: { $gt: '' } }]) {
		const refused = await post('/api/busy/preview', { ...form, ...wrong });
		assert.deepEqual([refused.status, refused.json.success, refused.json.message.length > 10], [400, false, true], JSON.stringify(wrong));
	}

	const term = await store.terms.get('t1');
	assert.ok(term);
	await store.terms.save({ ...term, holidays: [{ date: '2027-01-22', name: 'A <b>free</b> Friday' }] });
	const onHoliday = await post('/api/busy/preview', { ...form, choices: { 't1-w03-thu': '2027-01-22T12:30:00.000Z' } });
	assert.match(onHoliday.json.data?.['html'] ?? '', /selected>Fri 22 Jan, 20:30 to 21:30 \(A &lt;b&gt;free&lt;\/b&gt; Friday\)<\/option>[^]*That day is a holiday: A &lt;b&gt;free/);
	await store.terms.save(term);
});

test('a double click on a card counts once', async () => {
	const card = await addCard(campus, { front: 'What is <script>?', back: 'A tag' });
	campus.set('2027-01-19T00:20:00Z');
	assert.match((await get('/cards')).text, /What is &lt;script&gt;\?/);
	const answers = await Promise.all([1, 2].map(() => post(`/api/cards/${card.id}/answer`, { right: true })));
	assert.deepEqual(answers.map(({ status }) => status).toSorted(), [200, 400]);
	assert.equal((await store.cards.get(card.id))?.history.length, 1);
	assert.equal((await post(`/api/cards/${card.id}/answer`, { right: 'yes' })).status, 400);
});

test('a damaged answer key shows a warning, but every page still opens', async () => {
	await publish(campus, { ...quiz('practice-damaged'), practice: true, kind: 'quiz', subject: 'node', title: 'Damaged' });
	await post('/api/work/practice-damaged/start');
	const key = await store.keys.get('practice-damaged');
	await store.keys.change('practice-damaged', {}, { items: [] });
	campus.set('2027-01-19T01:20:00Z');
	for (const path of ['/', '/quizzes', '/grades']) {
		const { status, text } = await get(path);
		assert.equal(status, 200, path);
		assert.match(text, /practice-damaged could not be handed in/, path);
	}
	await store.keys.change('practice-damaged', {}, { items: key?.items ?? [] });
	assert.doesNotMatch((await get('/')).text, /could not be handed in/);
});
