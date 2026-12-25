import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { attendanceOf, excuseRule } from '../src/rules/attendance.ts';
import { afterLab, levelProblem, nextTopic, redosDue, type TopicState } from '../src/rules/levels.ts';
import { buildTerm } from '../src/rules/timetable.ts';
import { curriculumProblems, readCurriculum, type Curriculum } from '../src/services/course.ts';

const CURRICULUM = resolve(import.meta.dirname, '../../curriculum.json');

const topic = (id: string, order: number, extra: Partial<TopicState> = {}): TopicState => ({ id, order, level: 0, parked: false, prerequisites: [], assisted: false, redoOn: null, ...extra });

test('the next topic is the first uncovered one whose prerequisites are met', () => {
	assert.equal(nextTopic([topic('b', 2), topic('a', 1, { level: 2 })])?.id, 'b');
	assert.equal(nextTopic([topic('a', 1, { prerequisites: ['c'] }), topic('b', 2), topic('c', 3)])?.id, 'b');
	assert.equal(nextTopic([topic('a', 1, { parked: true }), topic('b', 2)])?.id, 'b');
	assert.equal(nextTopic([topic('a', 1, { level: 1 })])?.id, 'a');
	assert.equal(nextTopic([topic('a', 1, { level: 3 })]), null);
});

test('a level needs evidence, and an assisted topic stays at level 2', () => {
	assert.match(levelProblem(topic('a', 1), 2, '') ?? '', /evidence/);
	assert.match(levelProblem(topic('a', 1), 6, 'passed the lab without hints') ?? '', /0 to 5/);
	assert.match(levelProblem(topic('a', 1, { assisted: true }), 3, 'passed the lab without hints') ?? '', /redo/);
	assert.equal(levelProblem(topic('a', 1), 3, 'passed the lab without hints'), null);
});

test('a lab raises a level only as far as it proves something', () => {
	const alone = { passed: true, hints: 0, shown: [] };
	const helped = { passed: true, hints: 2, shown: [] };
	const shown = { passed: true, hints: 0, shown: ['t1'] };
	const at = (level: number, assisted = false) => ({ level, assisted });
	assert.deepEqual(afterLab(at(1), alone), { level: 3, assisted: false, redoPassed: false });
	assert.deepEqual(afterLab(at(1), helped), { level: 2, assisted: false, redoPassed: false });
	assert.equal(afterLab(at(4), alone), null, 'never down to 3');
	assert.equal(afterLab(at(2), helped), null);
	assert.equal(afterLab(at(0), { ...alone, passed: false }), null);
	assert.deepEqual(afterLab(at(2, true), alone), { level: 3, assisted: false, redoPassed: true }, 'done alone, so the redo is passed');
	assert.equal(afterLab(at(2, true), helped), null, 'with hints it still needs the redo');
	assert.deepEqual(afterLab(at(0), shown), { level: 2, assisted: true, redoPassed: false });
	assert.deepEqual(afterLab(at(4), shown), { level: 2, assisted: true, redoPassed: false }, 'a topic that needs the full answer again needs a redo again');
	assert.deepEqual(afterLab(at(1), { ...shown, passed: false }), { level: 1, assisted: true, redoPassed: false });
});

test('redos show up on their day', () => {
	const topics = [topic('a', 1, { assisted: true, redoOn: '2027-01-12' }), topic('b', 2)];
	assert.equal(redosDue(topics, '2027-01-11').length, 0);
	assert.equal(redosDue(topics, '2027-01-12').length, 1);
});

const monday = { kind: 'class' as const, status: 'planned' as const, startsAt: new Date('2027-01-04T12:30:00Z'), endsAt: new Date('2027-01-04T13:45:00Z') };

test('a missed class can be excused for 24 hours, then it is an absence', () => {
	assert.equal(attendanceOf(monday, new Date('2027-01-04T13:00:00Z')), 'planned');
	assert.equal(attendanceOf(monday, new Date('2027-01-05T13:45:00Z')), 'missed');
	assert.equal(attendanceOf(monday, new Date('2027-01-05T13:45:01Z')), 'absent');
	assert.equal(attendanceOf({ ...monday, status: 'attended' }, new Date('2027-02-01T00:00:00Z')), 'attended');
	// Cards can wait until the evening, and a deadline has its own penalties
	assert.equal(attendanceOf({ ...monday, kind: 'cards' }, new Date('2027-02-01T00:00:00Z')), 'planned');
	assert.equal(attendanceOf({ ...monday, kind: 'deadline' }, new Date('2027-02-01T00:00:00Z')), 'planned');
});

test('before class is free, after class is one of three emergencies, and illness does not count', () => {
	const before = new Date('2027-01-04T12:29:00Z');
	const after = new Date('2027-01-05T01:00:00Z');
	assert.deepEqual(excuseRule(monday, before, false, 3), { allowed: true, emergency: false });
	assert.deepEqual(excuseRule(monday, after, false, 2), { allowed: true, emergency: true });
	assert.equal(excuseRule(monday, after, false, 3).allowed, false);
	assert.deepEqual(excuseRule(monday, after, true, 3), { allowed: true, emergency: false });
	assert.equal(excuseRule(monday, new Date('2027-01-06T00:00:00Z'), true, 0).allowed, false);
});

test('the real curriculum has no broken links, and term 1 fits the timetable', { skip: !existsSync(CURRICULUM) && 'curriculum.json is in the course folder, which is not here' }, async () => {
	const curriculum = await readCurriculum(CURRICULUM);
	assert.deepEqual(curriculum.tracks.map(({ id }) => id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	for (const term of curriculum.terms) {
		const { events, works, problems } = buildTerm(term, [], 'Asia/Manila');
		assert.deepEqual(problems, []);
		const count = (role: string, part: string) => works.filter((work) => work.part === part && work.subject === term.subjects.find((subject) => subject.role === role)?.key).length;
		assert.deepEqual(['quiz', 'lab', 'assignment', 'midterm', 'final'].map((part) => count('main', part)), [9, 9, 2, 2, 2]);
		assert.deepEqual(['quiz', 'lab', 'assignment', 'midterm', 'final'].map((part) => count('side', part)), [3, 2, 1, 1, 1]);
		assert.deepEqual(['quiz', 'lab', 'assignment', 'midterm', 'final'].map((part) => count('interview', part)), [3, 2, 1, 1, 1]);
		assert.ok(works.every((work) => events.some(({ id }) => id === work.eventId)));
	}
});

test('a curriculum with a broken link is refused', () => {
	const broken: Curriculum = {
		tracks: [{ id: 11, name: 'Node', modules: [{ id: 'a', name: 'A', stage: 'fundamentals', topics: [{ id: 'a.1', title: 'One', hours: 1, target: 3, needs: ['a.2', 'x.9'] }, { id: 'a.2', title: 'Two', hours: 0, target: 1 }] }, { id: 'b', name: 'B', stage: 'advanced', topics: [] }] }],
		order: ['a', 'c'],
		terms: []
	};
	const problems = curriculumProblems(broken).join('\n');
	for (const expected of [/a\.1 comes before a\.2/, /unknown topic x\.9/, /a\.2 has no hours/, /a\.2 has target 1/, /Module b is missing/, /unknown module c/]) assert.match(problems, expected);
});
