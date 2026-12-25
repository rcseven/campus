import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradeOpen, howRead, readNumber, scoreByScript, sheetProblems, type GraderSheet, type Item, type KeyItem } from '../src/rules/scoring.ts';
import { readSealed, scriptShare } from '../src/rules/sealed.ts';

const item = (id: string, kind: Item['kind'], points = 2, extra: Partial<Item> = {}): Item => ({ id, kind, points, prompt: 'Question', code: null, choices: [], half: null, ...extra });
const key = (id: string, answers: string[], extra: Partial<KeyItem> = {}): KeyItem => ({ id, answers, tolerance: null, why: 'Because', rubric: [], ...extra });
const one = (question: Item, entry: KeyItem, answer: string, checks: { ok: boolean; name: string }[] = [], shown: string[] = []) => scoreByScript([question], [entry], { [question.id]: answer }, checks, shown)[0]?.points;

test('exact answers ignore spaces, commas and capitals, but not the order', () => {
	for (const answer of ['A D C B', 'a, d, c, b', ' A\nD\nC\nB ', 'A,D,C,B']) assert.equal(one(item('q', 'exact'), key('q', ['A D C B']), answer), 2, answer);
	for (const answer of ['A C D B', 'ADCB', '', 'A D C']) assert.equal(one(item('q', 'exact'), key('q', ['A D C B']), answer), 0, answer);
});

test('numbers accept separators, units and the tolerance', () => {
	assert.equal(readNumber('1,500 ms'), 1_500);
	assert.equal(readNumber('~ 2.5'), 2.5);
	assert.equal(readNumber('-3'), -3);
	assert.equal(readNumber('about ten'), null);
	const question = item('q', 'number');
	assert.equal(one(question, key('q', ['100'], { tolerance: 10 }), '110'), 2);
	assert.equal(one(question, key('q', ['100'], { tolerance: 10 }), '111'), 0);
	assert.equal(one(question, key('q', ['100']), '100.0'), 2);
	assert.equal(one(question, key('q', ['0']), ''), 0, 'an empty answer is never zero by accident');
});

test('I can see how a number was read before it is scored', () => {
	const read = (answer: string) => howRead(item('q', 'number'), answer)?.text;
	assert.deepEqual(['1,500 requests', '~50', '100 / 2 = 50', '1.5k'].map(read), ['read as 1500', 'read as 50', 'read as 100', 'read as 1.5']);
	assert.deepEqual(howRead(item('q', 'number'), 'about 50'), { text: 'but this is not a number', isNumber: false });
	for (const answer of ['1,500 requests', '100 / 2 = 50']) assert.equal(one(item('q', 'number'), key('q', [String(howRead(item('q', 'number'), answer)?.text.replace('read as ', ''))]), answer), 2, 'the score uses the same number');
	assert.equal(howRead(item('q', 'number'), '  '), null);
	assert.equal(howRead(item('q', 'exact'), '50'), null);
});

test('a choice must be the exact choice, and a check needs every named line to pass', () => {
	assert.equal(one(item('q', 'choice'), key('q', ['The heap']), 'The heap'), 2);
	assert.equal(one(item('q', 'choice'), key('q', ['The heap']), 'The stack'), 0);
	const lines = [{ ok: true, name: 'order kept' }, { ok: false, name: 'no lost errors' }];
	assert.equal(one(item('q', 'check'), key('q', ['order kept']), '', lines), 2);
	assert.equal(one(item('q', 'check'), key('q', ['order kept', 'no lost errors']), '', lines), 0);
	assert.equal(one(item('q', 'check'), key('q', ['never ran']), '', lines), 0);
});

test('"show me" gives zero for that task, and open answers wait for graders', () => {
	assert.equal(one(item('q', 'exact'), key('q', ['yes']), 'yes', [], ['q']), 0);
	assert.deepEqual(scoreByScript([item('q', 'open')], [key('q', [])], { q: 'text' }, [], []), []);
	assert.throws(() => scoreByScript([item('q', 'exact')], [], {}, [], []), /no answer key/);
});

const open = item('essay', 'open', 10);
const openKey = key('essay', [], { rubric: [{ id: 'a', points: 6, text: 'Names the race' }, { id: 'b', points: 4, text: 'Fixes it in the database' }] });
const sheet = (a: number, b: number): GraderSheet => ({ items: [{ id: 'essay', lines: [{ id: 'a', points: a, quote: `saw ${a}` }, { id: 'b', points: b, quote: `saw ${b}` }] }] });

test('two graders who agree give the average of each rubric line', () => {
	const result = gradeOpen([sheet(6, 2), sheet(5, 2)], [open], [openKey]);
	assert.deepEqual(result.totals, [8_000, 7_000]);
	assert.equal(result.scores[0]?.points, 7.5);
	assert.deepEqual(result.scores[0]?.lost, [{ points: 0.5, rule: 'Names the race', quote: 'saw 5' }, { points: 2, rule: 'Fixes it in the database', quote: 'saw 2' }]);
});

test('graders who are more than 10 points apart need a third, and the middle sheet counts', () => {
	assert.deepEqual(gradeOpen([sheet(6, 4), sheet(4, 1)], [open], [openKey]), { needsThird: true, totals: [10_000, 5_000], scores: [] });
	const result = gradeOpen([sheet(6, 4), sheet(4, 1), sheet(5, 2)], [open], [openKey]);
	assert.equal(result.scores[0]?.points, 7);
	assert.deepEqual(result.scores[0]?.lost.map(({ quote }) => quote), ['saw 5', 'saw 2']);
});

test('a grader cannot skip a line, invent points or take points off without a quote', () => {
	const check = (value: GraderSheet, answer = 'My answer') => sheetProblems(value, [open], [openKey], { essay: answer });
	assert.deepEqual(check(sheet(6, 2)), []);
	assert.match(check({ items: [] }).join(), /essay is missing/);
	assert.match(check({ items: [{ id: 'essay', lines: [{ id: 'a', points: 6, quote: '' }] }] }).join(), /line b is missing/);
	assert.match(check(sheet(7, 2)).join(), /0 to 6/);
	assert.match(check(sheet(5.3, 2)).join(), /steps of 0.5/);
	assert.match(check({ items: [{ id: 'essay', lines: [{ id: 'a', points: 6, quote: '' }, { id: 'b', points: 1, quote: ' ' }] }] }).join(), /without a quote/);
	assert.match(check(sheet(6, 2), '  ').join(), /empty answer/);
});

const good = {
	id: 't1-node-quiz-1',
	timeLimitMin: 30,
	items: [
		{ id: 'q1', kind: 'choice', points: 2, prompt: 'Where do objects live?', choices: ['Heap', 'Stack'], answers: ['Heap'], why: 'Objects outlive the call' },
		{ id: 'q2', kind: 'number', points: 1, prompt: 'How many ms?', answers: ['250'], tolerance: 25, why: 'One pbkdf2 call' },
		{ id: 'q3', kind: 'open', points: 2, prompt: 'Explain it', why: 'Model answer', rubric: [{ id: 'a', points: 2, text: 'Names the queue' }] }
	]
};

test('a sealed file is split into questions without answers, and a key', () => {
	const { test: sealed, problems } = readSealed(good);
	assert.deepEqual(problems, []);
	assert.equal(sealed.maxPoints, 5);
	assert.equal(scriptShare(sealed.items), 60);
	assert.deepEqual(Object.keys(sealed.items[0] ?? {}), ['id', 'kind', 'points', 'prompt', 'code', 'choices', 'half']);
	assert.doesNotMatch(JSON.stringify(sealed.items), /outlive|250|Model answer|Names the queue/);
	assert.deepEqual(sealed.key[0]?.answers, ['Heap']);
});

test('a broken sealed file is refused, and the message never shows an answer', () => {
	const broken = (change: object) => readSealed({ ...good, items: [{ ...good.items[0], ...change }] }).problems.join('; ');
	assert.match(broken({ answers: ['SECRET'] }), /must be one of them/);
	assert.doesNotMatch(broken({ answers: ['SECRET'] }), /SECRET/);
	assert.match(broken({ points: 0.3 }), /steps of 0.5/);
	assert.match(broken({ kind: 'essay' }), /kind must be/);
	assert.match(broken({ kind: 'open', rubric: [{ id: 'a', points: 1, text: 'Half of it' }] }), /add up/);
	assert.match(broken({ kind: 'check' }), /lab folder/);
	assert.match(broken({ why: '' }), /explanation/);
	assert.match(readSealed({ ...good, items: [good.items[0], good.items[0]] }).problems.join(), /used twice/);
	assert.match(readSealed({ ...good, folder: '../../etc' }).problems.join(), /folder/);
	assert.match(readSealed({ ...good, practice: true }).problems.join(), /practice test needs/);
	assert.ok(readSealed(null).problems.length > 0);
});
