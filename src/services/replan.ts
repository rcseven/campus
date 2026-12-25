import { isDeepStrictEqual } from 'node:util';
import { UserError } from '../config.ts';
import { newId, type Store } from '../db/store.ts';
import type { ScheduleChange, Term } from '../db/types.ts';
import { readPlanChange, replan, type Replan } from '../rules/replan.ts';
import { undoChange, undoProblem } from '../rules/schedule.ts';
import type { Slot } from '../rules/time.ts';
import { addChange, currentEvents } from './busy.ts';
import { termOn, today, type Campus } from './campus.ts';

const list = (problems: readonly string[]): string => problems.map((problem) => `\n- ${problem}`).join('');

/** Where every class was planned before busy days moved it. The last plan wins. */
const normalSlots = (changes: readonly ScheduleChange[]): Map<string, Slot> =>
	new Map(changes.flatMap(({ before }) => before.filter(({ makeUp }) => !makeUp).map(({ id, startsAt, endsAt }): [string, Slot] => [id, { startsAt, endsAt }])));

async function planFor(campus: Campus, store: Store, data: unknown): Promise<{ why: string; term: Term; plan: Replan }> {
	const { change, problems } = readPlanChange(data);
	if (problems.length > 0) throw new UserError(`This change can't be read:${list(problems)}`);
	const term = await termOn(store, today(campus));
	if (!term) throw new UserError('No term is planned yet');
	const [events, works, attempts, changes, busy, topics, terms] = await Promise.all([
		store.events.list({ term: term.term }, { sort: 'startsAt' }),
		store.assessments.list({ term: term.term, practice: false }),
		store.attempts.list(),
		store.changes.list({ undoneAt: null }, { sort: 'at' }),
		store.busy.list({ removedAt: null }),
		store.topics.list(),
		store.terms.list({}, { sort: 'startsOn' })
	]);
	const moved = new Set(events.filter(({ makeUp }) => makeUp).map(({ id }) => id));
	const plan = replan({
		change,
		term,
		events,
		works,
		started: new Set(attempts.map(({ assessmentId }) => assessmentId)),
		normal: new Map([...normalSlots(changes.filter(({ busyId }) => busyId !== null))].filter(([id]) => moved.has(id))),
		busy: busy.flatMap(({ periods }) => periods),
		topics: new Set(topics.map(({ id }) => id)),
		next: terms.find(({ startsOn }) => startsOn > term.startsOn) ?? null,
		now: campus.now(),
		timeZone: campus.config.timeZone
	});
	if (plan.problems.length > 0) throw new UserError(`The plan can't change like this:${list(plan.problems)}`);
	if (plan.after.length === 0 && plan.droppedWorks.length === 0 && isDeepStrictEqual(plan.holidays, term.holidays)) throw new UserError('That would change nothing');
	return { why: change.why.trim(), term, plan };
}

/** Works out the new plan. Saves nothing. */
export async function previewReplan(campus: Campus, data: unknown): Promise<{ plan: Replan; endsBefore: string }> {
	const { plan, term } = await planFor(campus, campus.store, data);
	return { plan, endsBefore: term.endsOn };
}

export async function saveReplan(campus: Campus, data: unknown): Promise<string> {
	return campus.store.tx(async (store) => {
		const { why, term, plan } = await planFor(campus, store, data);
		const now = campus.now();
		const summary = `New plan: ${why}`;
		await store.events.save(...plan.after);
		await store.terms.save({ ...term, endsOn: plan.endsOn, subjects: plan.subjects, holidays: plan.holidays });
		for (const id of plan.droppedWorks) await store.assessments.change(id, {}, { droppedAt: now });
		await addChange(store, { id: newId(), at: now, summary, busyId: null, inboxId: null, before: plan.before, after: plan.after, undoneAt: null, replan: { term, droppedWorks: plan.droppedWorks } });
		return summary;
	});
}

/** Takes back the last new plan. Only possible while none of its classes has changed or started. */
export async function undoReplan(campus: Campus): Promise<string> {
	return campus.store.tx(async (store) => {
		const change = (await store.changes.list({ busyId: null, undoneAt: null }, { sort: 'at', newestFirst: true, limit: 1 }))[0];
		if (!change?.replan) throw new UserError('There is no new plan to undo');
		const now = campus.now();
		const current = await currentEvents(store, change);
		const problem = undoProblem(change, current, now, 'Make another new plan instead');
		if (problem) throw new UserError(problem);
		const old = new Set(change.before.map(({ id }) => id));
		const added = [...current.values()].filter(({ id }) => !old.has(id)).map((event) => ({ ...event, status: 'dropped' as const, sequence: event.sequence + 1 }));
		await store.events.save(...undoChange(change, current), ...added);
		await store.terms.save(change.replan.term);
		for (const id of change.replan.droppedWorks) await store.assessments.change(id, {}, { droppedAt: null });
		await store.changes.change(change.id, {}, { undoneAt: now });
		return change.summary;
	});
}
