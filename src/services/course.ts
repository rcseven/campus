import { readFile } from 'node:fs/promises';
import { UserError } from '../config.ts';
import type { Placement, Topic } from '../db/types.ts';
import { COVERED, levelProblem, REDO_AFTER_DAYS } from '../rules/levels.ts';
import { sameEvent } from '../rules/schedule.ts';
import { addDays, showDay } from '../rules/time.ts';
import { buildTerm, termEndsOn, type TermPlan } from '../rules/timetable.ts';
import { today, type Campus } from './campus.ts';

interface TopicPlan {
	id: string;
	title: string;
	hours: number;
	target: number;
	needs?: string[];
}

export interface Curriculum {
	/** A parked module says why it waits, such as "Needs a cloud account". */
	tracks: { id: number; name: string; modules: { id: string; name: string; stage: Topic['stage']; parked?: string; topics: TopicPlan[] }[] }[];
	/** Module IDs in the order I study them. */
	order: string[];
	terms: TermPlan[];
}

/** Everything that would break the plan: double IDs, unknown topics, or a topic that comes before what it needs. */
export function curriculumProblems(curriculum: Curriculum): string[] {
	const problems: string[] = [];
	const modules = curriculum.tracks.flatMap((track) => track.modules);
	const twice = (list: string[]): string[] => [...new Set(list.filter((id, index) => list.indexOf(id) !== index))];
	for (const id of twice(modules.map((module) => module.id))) problems.push(`Module ${id} is there twice`);
	for (const id of twice(curriculum.order)) problems.push(`Module ${id} is in the order twice`);
	for (const module of modules) if (!curriculum.order.includes(module.id)) problems.push(`Module ${module.id} is missing in the order`);
	for (const id of curriculum.order) if (!modules.some((module) => module.id === id)) problems.push(`The order names an unknown module ${id}`);

	const topics = topicsInOrder(curriculum);
	for (const id of twice(topics.map((topic) => topic.id))) problems.push(`Topic ${id} is there twice`);
	const place = new Map(topics.map((topic) => [topic.id, topic]));
	for (const topic of topics) {
		for (const id of topic.prerequisites) {
			const needed = place.get(id);
			if (!needed) problems.push(`${topic.id} needs an unknown topic ${id}`);
			else if (needed.order >= topic.order) problems.push(`${topic.id} comes before ${id}, which it needs`);
			else if (needed.parked && !topic.parked) problems.push(`${topic.id} needs ${id}, which is parked`);
		}
		if (!(topic.hours > 0)) problems.push(`${topic.id} has no hours`);
		if (topic.target < COVERED || topic.target > 5) problems.push(`${topic.id} has target ${topic.target}`);
	}
	for (const term of curriculum.terms)
		for (const week of term.plan)
			for (const session of [week.mon, week.tue, week.wed, week.thu, week.quiz, week.lab, week.exam])
				for (const id of session?.topics ?? []) if (!place.has(id)) problems.push(`Term ${term.term}, week ${week.week} names an unknown topic ${id}`);
	return problems;
}

function topicsInOrder(curriculum: Curriculum): Topic[] {
	const modules = curriculum.tracks.flatMap((track) => track.modules.map((module) => ({ ...module, track: track.id })));
	return curriculum.order
		.flatMap((id) => modules.filter((module) => module.id === id))
		.flatMap((module) => module.topics.map((topic) => ({ module, topic })))
		.map(({ module, topic }, index) => ({
			id: topic.id,
			order: index + 1,
			track: module.track,
			module: module.name,
			stage: module.stage,
			title: topic.title,
			hours: topic.hours,
			target: topic.target,
			prerequisites: topic.needs ?? [],
			parked: module.parked !== undefined,
			level: 0,
			assisted: false,
			redoOn: null,
			evidence: []
		}));
}

export async function readCurriculum(path: string): Promise<Curriculum> {
	const curriculum = JSON.parse(await readFile(path, 'utf8')) as Curriculum;
	const problems = curriculumProblems(curriculum);
	if (problems.length > 0) throw new UserError(`curriculum.json has problems:\n- ${problems.join('\n- ')}`);
	return curriculum;
}

/** Copies the plan into the database. Levels, evidence and redo dates stay as they are. */
export async function saveTopics(campus: Campus, curriculum: Curriculum): Promise<{ added: number; total: number }> {
	return campus.store.tx(async (store) => {
		const known = new Map((await store.topics.list()).map((topic) => [topic.id, topic]));
		const topics = topicsInOrder(curriculum);
		const gone = [...known.values()].filter((topic) => !topics.some(({ id }) => id === topic.id));
		if (gone.some((topic) => topic.level > 0)) throw new UserError(`These topics have progress, so they can't disappear from the plan: ${gone.map(({ id }) => id).join(', ')}`);
		await store.topics.save(
			...topics.map((topic) => {
				const { level, assisted, redoOn, evidence } = known.get(topic.id) ?? topic;
				return { ...topic, level, assisted, redoOn, evidence };
			}),
			...gone.map((topic) => ({ ...topic, parked: true }))
		);
		return { added: topics.filter(({ id }) => !known.has(id)).length, total: topics.length };
	});
}

export async function savePlacements(campus: Campus, results: Placement[], levels: { topic: string; level: number; evidence: string }[]): Promise<void> {
	await campus.store.tx(async (store) => {
		await store.placements.save(...results);
		for (const { topic: id, level, evidence } of levels) {
			const topic = await store.topics.get(id);
			if (!topic) throw new UserError(`The placement test names an unknown topic ${id}`);
			if (topic.evidence.some(({ text }) => text === evidence)) continue;
			await store.topics.save({ ...topic, level: Math.max(topic.level, level), evidence: [...topic.evidence, { at: campus.now(), level, text: evidence }] });
		}
	});
}

/** Builds the timetable of a term. A term that has started can't be rebuilt, because that would erase attendance. */
export async function createTerm(campus: Campus, plan: TermPlan): Promise<{ events: number; works: number; rebuilt: boolean }> {
	const { timeZone } = campus.config;
	const busy = (await campus.store.busy.list({ removedAt: null })).flatMap(({ periods }) => periods);
	const { events, works, problems } = buildTerm(plan, busy, timeZone);

	return campus.store.tx(async (store) => {
		const [before, planned, attempts] = await Promise.all([store.events.list({ term: plan.term }), store.assessments.list({ term: plan.term }), store.attempts.list()]);
		const old = new Map(before.map((event) => [event.id, event]));
		const started = before.some((event) => event.status !== 'planned' || event.moves > 0) || attempts.some(({ assessmentId }) => works.some(({ id }) => id === assessmentId));
		if (started) throw new UserError(`Term ${plan.term} has already started. Use ./study busy to move classes, or /replan`);
		if (problems.length > 0) throw new UserError(`The timetable was not saved:\n- ${problems.join('\n- ')}`);
		const dropped = before.filter((event) => !events.some(({ id }) => id === event.id));
		if (dropped.length > 0) throw new UserError(`The new timetable has no ${dropped[0]?.title}. Keep the event IDs, or calendars would show it forever`);

		await store.terms.save({ id: `t${plan.term}`, term: plan.term, startsOn: plan.startsOn, endsOn: termEndsOn(plan), subjects: plan.subjects, holidays: plan.holidays ?? [] });
		await store.events.save(
			...events.map((event) => {
				const last = old.get(event.id);
				return { ...event, sequence: last ? last.sequence + (sameEvent(last, event) ? 0 : 1) : 0 };
			})
		);
		const known = new Map(planned.map((work) => [work.id, work]));
		await store.assessments.save(
			...works.map((work) => {
				const empty = { practice: false, retakeOf: null, publishedAt: null, instructions: '', timeLimitMin: null, items: [], maxPoints: 0, folder: null };
				const kind = work.part === 'midterm' || work.part === 'final' ? ('exam' as const) : work.part;
				return { ...empty, ...known.get(work.id), ...work, kind };
			})
		);
		return { events: events.length, works: works.length, rebuilt: before.length > 0 };
	});
}

export interface LevelChange {
	level: number;
	evidence: string;
	/** I needed "show me". The topic comes back in a week and stays at level 2 until then. */
	assisted?: boolean;
	redoPassed?: boolean;
}

export async function gradeTopic(campus: Campus, topicId: string, { level, evidence, assisted = false, redoPassed = false }: LevelChange): Promise<Topic> {
	return campus.store.tx(async (store) => {
		const topic = await store.topics.get(topicId);
		if (!topic) {
			const near = (await store.topics.list()).filter(({ id, title }) => `${id} ${title}`.toLowerCase().includes(topicId.toLowerCase())).slice(0, 5);
			throw new UserError(`There is no topic "${topicId}".${near.length > 0 ? ` Did you mean ${near.map(({ id }) => id).join(', ')}?` : ' Topic IDs are in curriculum.json'}`);
		}
		const stillAssisted = assisted || (topic.assisted && !redoPassed);
		const problem = levelProblem({ assisted: stillAssisted }, level, evidence);
		if (problem) throw new UserError(problem);
		const next: Topic = {
			...topic,
			level,
			assisted: stillAssisted,
			redoOn: assisted ? addDays(today(campus), REDO_AFTER_DAYS) : stillAssisted ? topic.redoOn : null,
			evidence: [...topic.evidence, { at: campus.now(), level, text: evidence.trim() }]
		};
		await store.topics.save(next);
		return next;
	});
}

export const describeTerm = (plan: Pick<TermPlan, 'term' | 'startsOn' | 'weeks'>): string => `Term ${plan.term}, ${showDay(plan.startsOn)} to ${showDay(termEndsOn(plan))}`;
