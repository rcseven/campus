import { UserError } from '../config.ts';
import { newId, type Store } from '../db/store.ts';
import type { Busy, InboxItem, ScheduleChange } from '../db/types.ts';
import { IN_PLAN } from '../rules/attendance.ts';
import { applyPlan, BUSY_REASONS, busyPeriods, planBusy, undoChange, undoProblem, type BusyInput, type BusyPlan, type BusyReason, type CourseEvent } from '../rules/schedule.ts';
import { localDate, showDay } from '../rules/time.ts';
import { termOn, type Campus } from './campus.ts';

export interface BusyForm extends BusyInput {
	reason: BusyReason;
	note?: string;
	/** Free slots I picked myself: event ID to start time. */
	choices?: Record<string, Date>;
}

/** The schedule changed between the preview and the save. Nothing was saved, and this is the new plan. */
export class PlanChanged extends UserError {
	override name = 'PlanChanged';
	readonly plan: BusyPlan;
	constructor(plan: BusyPlan) {
		super('Your schedule changed since the preview. Nothing was saved. Look at the new preview');
		this.plan = plan;
	}
}

async function planFor(campus: Campus, store: Store, form: BusyForm) {
	if (!BUSY_REASONS.includes(form.reason)) throw new UserError(`The reason must be one of ${BUSY_REASONS.join(', ')}`);
	const { timeZone } = campus.config;
	const periods = busyPeriods(form, timeZone);
	const term = await termOn(store, form.from);
	const number = term?.term ?? 0;
	const [events, busy] = await Promise.all([store.events.list({ term: number, status: { in: IN_PLAN } }, { sort: 'startsAt' }), store.busy.list({ removedAt: null })]);
	const plan = planBusy({
		events,
		busy: busy.flatMap((entry) => entry.periods),
		periods,
		reason: form.reason,
		choices: form.choices ?? {},
		holidays: term?.holidays ?? [],
		termEndsOn: term?.endsOn ?? form.to,
		emergenciesUsed: busy.filter((entry) => entry.term === number).reduce((sum, entry) => sum + entry.emergencies.length, 0),
		now: campus.now(),
		timeZone
	});
	return { plan, periods, events, term: number };
}

/** Works out what would move. Saves nothing. */
export const previewBusy = async (campus: Campus, form: BusyForm): Promise<BusyPlan> => (await planFor(campus, campus.store, form)).plan;

const describe = (form: BusyForm): string => {
	const days = form.from === form.to ? showDay(form.from) : `${showDay(form.from)} to ${showDay(form.to)}`;
	return `${days}${form.hours ? `, ${form.hours.from} to ${form.hours.to}` : ''}${form.repeatUntil ? `, every week until ${showDay(form.repeatUntil)}` : ''} (${form.reason})`;
};

const count = (number: number, word: string): string => `${number} ${word}${number === 1 ? '' : word.endsWith('s') ? 'es' : 's'}`;

/** Losing a week needs a look from the professor, and losing more needs a new plan. */
function requestFor(plan: BusyPlan, form: BusyForm, now: Date): InboxItem | null {
	if (plan.size !== 'week' && plan.size !== 'big') return null;
	const optional = plan.optional.length > 0 ? ` These classes could be dropped: ${plan.optional.map(({ title }) => title).join('; ')}.` : '';
	return {
		id: newId(),
		at: now,
		kind: plan.size === 'big' ? 'replan' : 'review-plan',
		title: plan.size === 'big' ? 'Make a new plan' : 'Review the plan',
		text: `Busy: ${describe(form)}. ${count(plan.lostDays, 'class day')} moved, ${plan.lostPercent}% of the term so far.${optional}`,
		refId: null,
		doneAt: null,
		answer: null
	};
}

/** Saves exactly the plan I saw. All changes happen together, or none do. */
export async function confirmBusy(campus: Campus, form: BusyForm, fingerprint: string): Promise<{ plan: BusyPlan; changeId: string; summary: string }> {
	return campus.store.tx(async (store) => {
		const { plan, periods, events, term } = await planFor(campus, store, form);
		if (plan.fingerprint !== fingerprint) throw new PlanChanged(plan);
		if (plan.over) throw new UserError('Those days are over, so there is nothing to save');
		const now = campus.now();
		const after = applyPlan(events, plan);
		const changed = new Set(after.map(({ id }) => id));
		const inbox = requestFor(plan, form, now);
		const busy: Busy = {
			id: newId(),
			term,
			periods,
			input: { from: form.from, to: form.to, hours: form.hours ?? null, repeatUntil: form.repeatUntil ?? null },
			reason: form.reason,
			note: (form.note ?? '').trim().slice(0, 500),
			emergencies: plan.moves.filter((move) => move.emergency).map((move) => move.eventId),
			createdAt: now,
			removedAt: null
		};
		const change: ScheduleChange = {
			id: newId(),
			at: now,
			summary: `${describe(form)}: ${plan.moves.length === 0 ? 'nothing moved' : `${count(plan.moves.length, 'date')} moved`}`,
			busyId: busy.id,
			inboxId: inbox?.id ?? null,
			before: events.filter(({ id }) => changed.has(id)),
			after,
			undoneAt: null
		};
		await store.events.save(...after);
		await store.busy.add(busy);
		await addChange(store, change);
		if (inbox) await store.inbox.add(inbox);
		return { plan, changeId: change.id, summary: change.summary };
	});
}

/** Keeps the changes in the order they were saved, even if two share a millisecond or the clock was set back. Undo needs that. */
export async function addChange(store: Store, change: ScheduleChange): Promise<void> {
	const [last] = await store.changes.list({}, { sort: 'at', newestFirst: true, limit: 1 });
	await store.changes.add(last && last.at >= change.at ? { ...change, at: new Date(last.at.getTime() + 1) } : change);
}

/** The changed classes as they are now. */
export const currentEvents = async (store: Store, change: ScheduleChange): Promise<Map<string, CourseEvent>> => new Map((await store.events.list({ id: { in: change.after.map(({ id }) => id) } })).map((event) => [event.id, event]));

export async function undoBusy(campus: Campus, changeId: string): Promise<void> {
	await campus.store.tx(async (store) => {
		const change = await store.changes.get(changeId);
		if (!change?.busyId) throw new UserError('That change does not exist');
		if (change.undoneAt) throw new UserError('That change was already undone');
		const now = campus.now();
		const current = await currentEvents(store, change);
		const problem = undoProblem(change, current, now);
		if (problem) throw new UserError(problem);
		await store.events.save(...undoChange(change, current));
		await store.busy.change(change.busyId, {}, { removedAt: now });
		await store.changes.change(change.id, {}, { undoneAt: now });
		if (change.inboxId) await store.inbox.change(change.inboxId, { doneAt: null }, { doneAt: now, answer: 'Undone' });
	});
}

/** "I'm free after all." Moves the classes back if that's still possible, or else only removes the busy time. */
export async function freeAgain(campus: Campus, busyId: string): Promise<{ movedBack: boolean; why: string | null }> {
	const [change] = await campus.store.changes.list({ busyId, undoneAt: null });
	const problem = change ? undoProblem(change, await currentEvents(campus.store, change), campus.now()) : 'Nothing moved for it';
	if (change && !problem) {
		await undoBusy(campus, change.id);
		return { movedBack: true, why: null };
	}
	if (!(await campus.store.busy.change(busyId, { removedAt: null }, { removedAt: campus.now() }))) throw new UserError('That busy time does not exist, or it was already removed');
	return { movedBack: false, why: problem };
}

/** A saved change, and whether it can still be undone. */
export async function getChange(campus: Campus, id: string): Promise<{ id: string; summary: string; undone: boolean; problem: string | null } | null> {
	const change = await campus.store.changes.get(id);
	if (!change) return null;
	const problem = change.undoneAt ? null : undoProblem(change, await currentEvents(campus.store, change), campus.now());
	return { id, summary: change.summary, undone: change.undoneAt !== null, problem };
}

export interface BusyEntry {
	id: string;
	days: string;
	from: string;
	note: string;
	reason: BusyReason;
	changeId: string | null;
	periods: Busy['periods'];
}

/** Busy times from today on. */
export async function listBusy(campus: Campus): Promise<BusyEntry[]> {
	const [busy, changes] = await Promise.all([campus.store.busy.list({ removedAt: null }, { sort: 'createdAt' }), campus.store.changes.list({ undoneAt: null })]);
	const now = campus.now();
	return busy
		.filter((entry) => entry.periods.some((period) => period.endsAt > now))
		.map((entry) => ({
			id: entry.id,
			days: describe({ ...entry.input, reason: entry.reason }),
			from: localDate(entry.periods[0]?.startsAt ?? now, campus.config.timeZone),
			note: entry.note,
			reason: entry.reason,
			changeId: changes.find((change) => change.busyId === entry.id)?.id ?? null,
			periods: entry.periods
		}));
}
