import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPenalties, combineGraders, gradeFor, lateDays, percent, showHundredths, standing, subjectResult, WEIGHTS, type Part, type WorkScore } from '../src/rules/grades.ts';

/** A finished term with one score for each part. */
const finished = (scores: Partial<Record<Part, number>> = {}, handsOn?: number): WorkScore[] => {
	const work = (part: Part, score: number, half?: 'written' | 'handson'): WorkScore => ({ id: `${part}${half ?? ''}`, part, half, state: 'handedIn', score });
	const final = scores.final ?? 8_000;
	return [
		work('quiz', scores.quiz ?? 8_000),
		work('lab', scores.lab ?? 8_000),
		work('assignment', scores.assignment ?? 8_000),
		work('midterm', scores.midterm ?? 8_000),
		work('final', handsOn === undefined ? final : 2 * final - handsOn, 'written'),
		work('final', handsOn ?? final, 'handson')
	];
};
const all = (score: number) => finished({ quiz: score, lab: score, assignment: score, midterm: score, final: score }, score);

test('the weights add up to 100', () => {
	assert.equal(Object.values(WEIGHTS).reduce((a, b) => a + b), 100);
});

test('percentages round down', () => {
	assert.equal(percent(2, 3), 6_666);
	assert.equal(percent(1.5, 2), 7_500);
	assert.equal(percent(12, 10), 10_000);
	assert.equal(percent(-1, 10), 0);
	assert.throws(() => percent(1, 0), RangeError);
});

test('every step of the grade scale starts exactly at its limit', () => {
	const limits = [[97, 100], [94, 125], [91, 150], [88, 175], [85, 200], [82, 225], [79, 250], [76, 275], [75, 300]] as const;
	for (const [from, grade] of limits) assert.equal(gradeFor(from * 100), grade);
	assert.equal(gradeFor(9_699), 125);
	assert.equal(gradeFor(7_499), 500);
});

test('74.9 fails and 75 passes', () => {
	const fail = subjectResult(all(7_490), true);
	assert.equal(fail.passed, false);
	assert.equal(fail.grade, 500);
	const pass = subjectResult(all(7_500), true);
	assert.equal(pass.passed, true);
	assert.equal(pass.grade, 300);
});

test('a true 75 stays 75 when the parts have odd averages', () => {
	// Quizzes average 66.66..., labs make up for it exactly
	const works: WorkScore[] = [
		...[6_600, 6_700, 6_700].map((score, i): WorkScore => ({ id: `q${i}`, part: 'quiz', state: 'handedIn', score })),
		{ id: 'lab', part: 'lab', state: 'handedIn', score: 8_000 },
		...finished({ assignment: 7_500, midterm: 7_500, final: 7_500 }, 7_500).filter((work) => work.part !== 'quiz' && work.part !== 'lab')
	];
	const result = subjectResult(works, true);
	assert.equal(result.total, 7_500);
	assert.equal(result.passed, true);
	assert.equal(showHundredths(result.parts[0]?.average ?? 0), '66.66');
});

test('74 on the hands-on final fails, even with a high total', () => {
	const result = subjectResult(finished({ quiz: 10_000, lab: 10_000, assignment: 10_000, midterm: 10_000, final: 8_700 }, 7_400), true);
	assert.ok((result.total ?? 0) > 9_000);
	assert.equal(result.passed, false);
	assert.equal(result.grade, 500);
});

test('one graded lab that was never handed in fails the subject', () => {
	const works = finished({ quiz: 10_000, lab: 10_000 });
	works.push({ id: 'lab-9', part: 'lab', state: 'missed', score: null });
	const result = subjectResult(works, true);
	assert.deepEqual(result.labsMissing, ['lab-9']);
	assert.equal(result.passed, false);
});

test('during the term, only finished parts count and there is no grade yet', () => {
	const works: WorkScore[] = [
		{ id: 'q1', part: 'quiz', state: 'handedIn', score: 9_000 },
		{ id: 'q2', part: 'quiz', state: 'open', score: null },
		{ id: 'lab', part: 'lab', state: 'handedIn', score: 7_000 }
	];
	const result = subjectResult(works, false);
	assert.equal(result.total, Math.floor((15 * 9_000 + 25 * 7_000) / 40));
	assert.equal(result.grade, null);
	assert.equal(subjectResult([], false).total, null);
});

test('missed work counts as zero, and work that waits for a grade holds back the result', () => {
	const missed = subjectResult([{ id: 'q1', part: 'quiz', state: 'handedIn', score: 9_000 }, { id: 'q2', part: 'quiz', state: 'missed', score: null }], false);
	assert.equal(missed.total, 4_500);
	const works = all(9_000);
	works[2] = { id: 'essay', part: 'assignment', state: 'handedIn', score: null };
	const waiting = subjectResult(works, true);
	assert.deepEqual(waiting.waiting, ['essay']);
	assert.equal(waiting.grade, null);
});

test('work without questions never counts as zero, and holds back the final grade', () => {
	const works = [...all(9_000), { id: 'lab-9', part: 'lab', state: 'unwritten', score: null } satisfies WorkScore];
	const during = subjectResult(works, false);
	assert.equal(during.total, 9_000);
	assert.deepEqual(during.waiting, []);
	const after = subjectResult(works, true);
	assert.equal(after.total, 9_000);
	assert.deepEqual(after.waiting, ['lab-9']);
	assert.equal(after.grade, null);
});

test('two days late costs 20 points, and part of a day is a full day', () => {
	const due = new Date('2027-02-02T13:45:00Z');
	assert.equal(lateDays(due, due), 0);
	assert.equal(lateDays(due, new Date('2027-02-02T13:45:01Z')), 1);
	assert.equal(lateDays(due, new Date('2027-02-04T13:45:00Z')), 2);
	assert.equal(applyPenalties(9_000, { lateDays: 2 }).score, 7_000);
	assert.equal(applyPenalties(9_000, { lateDays: 3 }).score, 6_000);
	assert.equal(applyPenalties(9_000, { lateDays: 4 }).score, 0);
});

test('a hint costs 5 points, a retake stops at 80, and a score never drops below zero', () => {
	assert.equal(applyPenalties(9_000, { hints: 2 }).score, 8_000);
	assert.equal(applyPenalties(9_500, { retake: true }).score, 8_000);
	assert.equal(applyPenalties(7_800, { retake: true }).score, 7_800);
	assert.equal(applyPenalties(500, { hints: 3 }).score, 0);
});

test('the reasons for lost points add up to the points that were lost', () => {
	const { score, deductions } = applyPenalties(9_700, { hints: 1, lateDays: 1, retake: true });
	assert.equal(score, 8_000);
	assert.equal(deductions.reduce((sum, { points }) => sum + points, 0), 9_700 - score);
	assert.equal(deductions.length, 3);
});

test('graders who differ by more than 10 points need a third, and the middle score counts', () => {
	assert.deepEqual(combineGraders([8_000, 7_000]), { score: 7_500, needsThird: false });
	assert.deepEqual(combineGraders([8_000, 6_999]), { score: null, needsThird: true });
	assert.deepEqual(combineGraders([8_000, 6_000, 7_100]), { score: 7_100, needsThird: false });
	assert.deepEqual(combineGraders([8_000]), { score: null, needsThird: false });
});

test('the general average is weighted by units and never rounded in my favour', () => {
	const good = standing([{ grade: 250, units: 3 }, { grade: 250, units: 1 }]);
	assert.deepEqual(good, { average: 250, failed: 0, lightenNextTerm: false, stopNewMaterial: false });
	const worse = standing([{ grade: 250, units: 3 }, { grade: 250, units: 1 }, { grade: 275, units: 1 }]);
	assert.equal(worse.average, 255);
	assert.equal(worse.lightenNextTerm, true);
	assert.equal(standing([{ grade: 250, units: 6 }, { grade: 275, units: 1 }]).average, 254);
	assert.equal(standing([{ grade: 500, units: 1 }, { grade: 500, units: 1 }]).stopNewMaterial, true);
	assert.equal(standing([]).average, null);
});
