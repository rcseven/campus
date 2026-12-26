import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { excuseRule } from '../src/rules/attendance.ts';
import { GUIDES, search } from '../src/rules/guide.ts';
import { planBusy, type BusyReason } from '../src/rules/schedule.ts';
import { toInstant } from '../src/rules/time.ts';
import { buildTerm, termEndsOn } from '../src/rules/timetable.ts';
import { workState, workWindow } from '../src/rules/work.ts';
import { readSections } from '../src/services/handbook.ts';
import { markdown } from '../src/web/markdown.ts';
import { pages } from '../src/web/pages/index.ts';
import { testCampus, withClock } from './helpers.ts';
import { termFixture, TZ } from './term-fixture.ts';
import { serve } from './web-helpers.ts';

const guides = GUIDES.flatMap((group) => group.guides);
const entries = guides.map((guide) => ({ ...guide, text: [guide.answer, ...guide.dos, ...guide.donts].join(' ') }));
const first = (question: string): string | undefined => search(entries, question)?.[0]?.id;

test('the words I would really type find the right rule first', () => {
	const questions: Record<string, string> = {
		busy: 'busy',
		'when im busy': 'busy',
		overtime: 'busy',
		"I'm sick": 'sick',
		'what if I am ill?': 'sick',
		vacation: 'vacation',
		'in a vacation': 'vacation',
		'2 weeks of travel': 'vacation',
		'advance reading': 'ahead',
		'studying ahead': 'ahead',
		'can i take the exam in advance': 'early',
		'taking the quizzes, labs, exams in advance': 'early',
		'early exam': 'early',
		'I forgot my class': 'missed',
		late: 'late',
		'deadline extension': 'late',
		retake: 'failed',
		'show me': 'stuck',
		hint: 'stuck',
		'passing grade': 'pass',
		burnout: 'too-much',
		flashcards: 'cards'
	};
	for (const [question, id] of Object.entries(questions)) assert.equal(first(question), id, question);
	assert.deepEqual(search(entries, 'xylophone'), []);
	for (const empty of ['', '  ', 'what if I', '?!']) assert.equal(search(entries, empty), null, empty);
});

test('every guide has an answer, both lists, its own ID, and only names pages that exist', () => {
	assert.equal(new Set(guides.map(({ id }) => id)).size, guides.length);
	for (const { id, answer, dos, donts, page } of guides) {
		assert.ok(answer && dos.length > 0 && donts.length > 0, id);
		if (page) assert.ok(pages.some(({ path }) => path === page.path), `${id}: ${page.path}`);
	}
});

test('every command in a guide exists', { skip: !existsSync(resolve(import.meta.dirname, '../../.claude/skills')) && 'The course folder is not here' }, () => {
	for (const { id, command, answer, dos, donts } of guides) {
		const named = [command ?? '', ...[...[answer, ...dos, ...donts].join(' ').matchAll(/`(\/[a-z-]+)`/g)].map((match) => match[1] ?? '')].filter(Boolean);
		for (const name of named) assert.ok(existsSync(resolve(import.meta.dirname, `../../.claude/skills${name}/SKILL.md`)), `${id}: ${name}`);
	}
});

const { events } = buildTerm(termFixture(), [], TZ);
const plan = (from: string, to: string, reason: BusyReason, now: string) =>
	planBusy({ events, busy: [], periods: [{ startsAt: toInstant(from, '00:00', TZ), endsAt: toInstant(to, '00:00', TZ) }], reason, holidays: [], termEndsOn: termEndsOn(termFixture()), emergenciesUsed: 0, now: new Date(now), timeZone: TZ });

test('what the guides say about being sick, away or absent is what the app does', () => {
	// Saturday 9 January, one hour after the lab
	const saturday = (reason: BusyReason) => plan('2027-01-09', '2027-01-10', reason, '2027-01-09T03:30:00Z').moves.map(({ kind, emergency }) => [kind, emergency]);
	assert.deepEqual(saturday('other'), [['quiz', true], ['lab', true]], 'a missed quiz and lab use two emergencies');
	assert.deepEqual(saturday('illness'), [['quiz', false], ['lab', false]]);
	const lesson = { startsAt: new Date('2027-01-04T12:30:00Z'), endsAt: new Date('2027-01-04T13:45:00Z') };
	assert.equal(excuseRule(lesson, new Date('2027-01-05T13:46:00Z'), true, 0).allowed, false, 'after 24 hours, illness is an absence too');

	// Three weeks away, over the midterms of week 6
	const midterm = (reason: BusyReason) => {
		const trip = plan('2027-02-08', '2027-03-01', reason, '2027-01-20T00:00:00Z');
		return { size: trip.size, stays: trip.kept.some(({ kind }) => kind === 'exam'), moves: trip.moves.some(({ kind }) => kind === 'exam') };
	};
	assert.deepEqual(midterm('travel'), { size: 'big', stays: true, moves: false });
	assert.deepEqual(midterm('illness'), { size: 'big', stays: false, moves: true });
});

test('graded work stays shut before its day, and an assignment does not', () => {
	const slot = { kind: 'class' as const, startsAt: new Date('2027-01-09T00:30:00Z') };
	const stateAt = (kind: 'quiz' | 'lab' | 'exam' | 'assignment', now: string) =>
		workState({ published: true, started: false, submitted: false, graded: false }, workWindow({ kind, publishedAt: new Date('2027-01-01T00:00:00Z') }, slot, TZ), new Date(now));
	assert.deepEqual((['quiz', 'lab', 'exam', 'assignment'] as const).map((kind) => stateAt(kind, '2027-01-08T15:59:00Z')), ['locked', 'locked', 'locked', 'open']);
	assert.equal(stateAt('lab', '2027-01-08T16:00:00Z'), 'open');
	assert.equal(stateAt('quiz', '2027-01-08T23:59:00Z'), 'locked');
	assert.deepEqual((['quiz', 'lab', 'exam'] as const).map((kind) => stateAt(kind, '2027-01-09T13:58:00Z')), ['open', 'open', 'open'], 'until 21:59 without a penalty');
	assert.equal(stateAt('exam', '2027-01-09T14:00:00Z'), 'missed');
});

const campus = withClock(await testCampus('guide'), '2027-01-04T10:00:00Z');
const { get } = await serve(campus);
const opened = (text: string): string[] => [...text.matchAll(/<details class="rule"[^>]* open>\s*<summary><h3>([^<]*)/g)].map((match) => match[1] ?? '');

test('the page shows all rules, and a search opens the best one', async () => {
	const without = await get('/rules');
	assert.equal(without.status, 200);
	assert.match(without.text, /handbook\.md is not in the course folder/);
	for (const { id } of guides) assert.match(without.text, new RegExp(`id="${id}"`));

	await mkdir(campus.config.courseDir, { recursive: true });
	await writeFile(join(campus.config.courseDir, 'handbook.md'), '# Handbook\n\nAll rules.\n\n## Zebra rule\n\nOnly <b>here</b>.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n## Illness\n\nRest.\n');
	const all = (await get('/rules')).text;
	assert.match(all, /<p>All rules\.<\/p>[^]*<h3>Zebra rule<\/h3>[^]*Only &lt;b&gt;here&lt;\/b&gt;\.[^]*<td>1<\/td>/);
	assert.deepEqual(opened(all), []);

	const sick = (await get(`/rules?q=${encodeURIComponent("I'm ill")}`)).text;
	assert.deepEqual(opened(sick), ['I&#39;m sick']);
	assert.match(sick, /In the handbook[^]*<h3>Illness/);
	assert.doesNotMatch(sick, /Zebra/);
	assert.deepEqual(opened((await get('/rules?q=zebra')).text), ['Zebra rule'], 'a rule that is only in the handbook opens there');

	const nothing = (await get(`/rules?q=${encodeURIComponent('"><script>xyz')}`)).text;
	assert.match(nothing, /No rule matches “&quot;&gt;&lt;script&gt;xyz”/);
	assert.match(nothing, /id="busy"/, 'then all rules are still there');
});

const HANDBOOK = resolve(import.meta.dirname, '../../handbook.md');
test('the real handbook shows every section and every table', { skip: !existsSync(HANDBOOK) && 'The course folder is not here' }, async () => {
	const { intro, sections } = readSections(await readFile(HANDBOOK, 'utf8'));
	assert.ok(intro.length > 0 && sections.length > 10);
	for (const { title, text } of [{ title: 'intro', text: intro }, ...sections]) {
		const shown = markdown(text).text;
		assert.equal(shown.split('<table>').length, text.split(/^\| ?-/m).length, title);
		assert.doesNotMatch(shown, /<p>\s*\||\*\*/, title);
	}
});
