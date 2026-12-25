import type { Topic } from '../src/db/types.ts';
import type { SessionPlan, TermPlan } from '../src/rules/timetable.ts';

export const TZ = 'Asia/Manila';

/** A topic that I haven't started. */
export const topicFixture = (id: string, order = 1, extra: Partial<Topic> = {}): Topic => ({ id, order, track: 11, module: 'Node', stage: 'fundamentals', title: `Topic ${id}`, target: 3, hours: 1, prerequisites: [], parked: false, level: 0, assisted: false, redoOn: null, evidence: [], ...extra });

const lesson = (title: string, extra: Partial<SessionPlan> = {}): SessionPlan => ({ title, ...extra });

/** Same shape as Term 1: classes, midterms in week 6, finals in week 11, a break in week 12. */
export function termFixture(): TermPlan {
	const plan: TermPlan['plan'] = [];
	for (let week = 1; week <= 11; week++) {
		if (week === 6 || week === 11) {
			const part = week === 6 ? 'midterm' : 'final';
			plan.push({
				week,
				mon: { title: `Node ${part}, written`, kind: 'exam', work: [{ id: `t1-node-${part}-written`, part, half: 'written', title: `Node ${part}, written` }] },
				tue: lesson('Review'),
				wed: { title: `SQL ${part}`, kind: 'exam', work: [{ id: `t1-sql-${part}`, part, title: `SQL ${part}` }] },
				thu: { title: `Interview ${part}`, kind: 'exam', work: [{ id: `t1-interview-${part}`, part, title: `Interview ${part}` }] },
				exam: { title: `Node ${part}, hands-on`, kind: 'exam', work: [{ id: `t1-node-${part}-handson`, part, half: 'handson', title: `Node ${part}, hands-on` }] }
			});
			continue;
		}
		plan.push({
			week,
			mon: lesson(`Node lesson ${week}`, { topics: [`node-${week}`], optional: week === 9 }),
			tue: lesson(`Node workshop ${week}`, week === 5 ? { work: [{ id: 't1-node-assignment-1', part: 'assignment', title: 'Two requests at once', deadline: true }] } : {}),
			wed: lesson(`SQL lesson ${week}`, week === 3 ? { work: [{ id: 't1-sql-quiz-1', part: 'quiz', title: 'SQL quiz 1' }] } : {}),
			thu: lesson(`Interview lesson ${week}`),
			quiz: { title: `Node quiz ${week}`, kind: 'quiz', work: [{ id: `t1-node-quiz-${week}`, part: 'quiz', title: `Node quiz ${week}` }] },
			lab: { title: `Node lab ${week}`, kind: 'lab', work: [{ id: `t1-node-lab-${week}`, part: 'lab', title: `Node lab ${week}` }] }
		});
	}
	return {
		term: 1,
		startsOn: '2027-01-04',
		weeks: 12,
		subjects: [
			{ key: 'node', name: 'Node and system design', role: 'main', units: 3 },
			{ key: 'sql', name: 'Database design and SQL', role: 'side', units: 1 },
			{ key: 'interview', name: 'Interview preparation', role: 'interview', units: 1 }
		],
		plan
	};
}
