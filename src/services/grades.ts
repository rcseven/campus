import type { Term } from '../db/types.ts';
import { attendanceOf, IN_PLAN, isSession } from '../rules/attendance.ts';
import { standing, subjectResult, type Score, type Standing, type SubjectResult, type WorkScore } from '../rules/grades.ts';
import type { CourseEvent } from '../rules/schedule.ts';
import type { SubjectPlan } from '../rules/timetable.ts';
import { scoresZero } from '../rules/work.ts';
import { today, type Campus } from './campus.ts';
import { listWork, type WorkView } from './work.ts';

export interface Attendance {
	attended: number;
	absent: number;
	/** Missed, but it can still be excused today. */
	missed: number;
	moved: number;
	planned: number;
}

export interface SubjectCard {
	subject: SubjectPlan;
	result: SubjectResult;
	works: WorkView[];
	/** Not handed in, and it counts as zero already. */
	zeros: WorkView[];
	attendance: Attendance;
}

export interface ReportCard {
	term: Term;
	ended: boolean;
	subjects: SubjectCard[];
	/** Average so far, weighted by units. */
	average: Score | null;
	/** Only when every subject has its final grade. */
	standing: Standing | null;
}

function scoreState({ work, attempt, window }: WorkView, now: Date): WorkScore['state'] {
	if (attempt?.submittedAt) return 'handedIn';
	if (!work.publishedAt) return 'unwritten';
	return scoresZero(window, now) ? 'missed' : 'open';
}

/** A final in one sitting gives two scores, because the hands-on half has its own limit. */
function toScores(view: WorkView, retake: WorkView | undefined, now: Date): WorkScore[] {
	const { work, grade } = view;
	const best = retake?.grade && retake.grade.score > (grade?.score ?? -1) ? retake.grade : grade;
	const base = { id: work.id, part: work.part, state: scoreState(view, now) };
	if (!best?.halves) return [{ ...base, half: work.half ?? undefined, score: best?.score ?? null }];
	return (['written', 'handson'] as const).map((half) => ({ ...base, id: `${work.id}, ${half}`, half, score: best.halves?.[half] ?? null }));
}

export function countAttendance(events: readonly CourseEvent[], now: Date): Attendance {
	const total: Attendance = { attended: 0, absent: 0, missed: 0, moved: 0, planned: 0 };
	for (const event of events.filter(isSession)) {
		if (event.moves > 0) total.moved += 1;
		const state = attendanceOf(event, now);
		if (state !== 'excused' && state !== 'dropped') total[state] += 1;
	}
	return total;
}

export async function reportCard(campus: Campus, term: Term): Promise<ReportCard> {
	const [works, events] = await Promise.all([listWork(campus, term.term), campus.store.events.list({ term: term.term, status: { in: IN_PLAN } })]);
	const now = campus.now();
	const ended = today(campus) > term.endsOn;
	const subjects = term.subjects.map((subject): SubjectCard => {
		const mine = works.filter(({ work }) => work.subject === subject.key && !work.practice);
		const scores = mine.filter(({ work }) => !work.retakeOf).flatMap((view) => toScores(view, mine.find(({ work }) => work.retakeOf === view.work.id), now));
		return { subject, result: subjectResult(scores, ended), works: mine, zeros: mine.filter((view) => scoreState(view, now) === 'missed'), attendance: countAttendance(events.filter((event) => event.subject === subject.key), now) };
	});
	const scored = subjects.filter(({ result }) => result.total !== null);
	const units = scored.reduce((sum, { subject }) => sum + subject.units, 0);
	const complete = subjects.length > 0 && subjects.every(({ result }) => result.grade !== null);
	return {
		term,
		ended,
		subjects,
		average: units === 0 ? null : Math.floor(scored.reduce((sum, { subject, result }) => sum + (result.total ?? 0) * subject.units, 0) / units),
		standing: complete ? standing(subjects.map(({ subject, result }) => ({ grade: result.grade ?? 0, units: subject.units }))) : null
	};
}
