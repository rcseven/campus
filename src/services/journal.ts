import { UserError } from '../config.ts';
import { newId, type Store } from '../db/store.ts';
import type { InboxItem, InboxKind, StudySession } from '../db/types.ts';
import type { CourseEvent } from '../rules/schedule.ts';
import { addMinutes, DAY_MS, localDate, mondayOf, showTime, toInstant } from '../rules/time.ts';
import { today, type Campus } from './campus.ts';

/** Marks a class as attended. Only on its own day, or up to 24 hours after it. */
export async function attend(campus: Campus, store: Store, event: CourseEvent, at = campus.now()): Promise<void> {
	if (event.status !== 'planned') return;
	const { timeZone } = campus.config;
	const sameDay = localDate(at, timeZone) === localDate(event.startsAt, timeZone);
	if (sameDay || (at > event.startsAt && at.getTime() <= event.endsAt.getTime() + DAY_MS)) await store.events.change(event.id, { sequence: event.sequence }, { status: 'attended' });
}

export interface LogForm {
	minutes: number;
	did: string;
	eventId?: string | null;
	topicIds?: string[];
}

/** I can start a class a bit early. Cards in the morning don't count as the class in the evening. */
const EARLY_MINUTES = 30;

/** Records what I did. Without an event ID, it belongs to the class of today that has started. */
export async function logSession(campus: Campus, form: LogForm): Promise<{ session: StudySession; event: CourseEvent | null }> {
	if (!Number.isInteger(form.minutes) || form.minutes < 1 || form.minutes > 600) throw new UserError('Minutes must be a whole number from 1 to 600');
	if (form.did.trim().length < 5) throw new UserError('Say in a few words what you did');
	const { timeZone } = campus.config;
	return campus.store.tx(async (store) => {
		const now = campus.now();
		const date = localDate(now, timeZone);
		let event: CourseEvent | null = null;
		if (form.eventId) {
			event = await store.events.get(form.eventId);
			if (!event) throw new UserError(`There is no class "${form.eventId}"`);
			const early = localDate(event.startsAt, timeZone) > date;
			if (early || now.getTime() > event.endsAt.getTime() + DAY_MS) throw new UserError(`${event.title} was planned for ${showTime(event.startsAt, timeZone)}. Attendance can only be logged on that day or up to 24 hours later`);
		} else {
			const dayStart = toInstant(date, '00:00', timeZone);
			const events = await store.events.list({ startsAt: { from: dayStart } }, { sort: 'startsAt' });
			event = events.find((entry) => entry.kind === 'class' && entry.status === 'planned' && localDate(entry.startsAt, timeZone) === date && entry.startsAt <= addMinutes(now, EARLY_MINUTES)) ?? null;
		}
		const session: StudySession = { id: newId(), at: now, minutes: form.minutes, eventId: event?.id ?? null, topicIds: form.topicIds ?? event?.topicIds ?? [], did: form.did.trim() };
		await store.sessions.add(session);
		if (event) await attend(campus, store, event);
		return { session, event };
	});
}

export async function minutesThisWeek(campus: Campus): Promise<number> {
	const monday = toInstant(mondayOf(today(campus)), '00:00', campus.config.timeZone);
	return (await campus.store.sessions.list({ at: { from: monday } })).reduce((sum, session) => sum + session.minutes, 0);
}

export const openInbox = (campus: Campus): Promise<InboxItem[]> => campus.store.inbox.list({ doneAt: null }, { sort: 'at' });

export async function sendToInbox(campus: Campus, store: Store, item: { kind: InboxKind; title: string; text: string; refId?: string | null }): Promise<InboxItem> {
	const row: InboxItem = { id: newId(), at: campus.now(), kind: item.kind, title: item.title, text: item.text.trim(), refId: item.refId ?? null, doneAt: null, answer: null };
	await store.inbox.add(row);
	return row;
}

export async function askQuestion(campus: Campus, text: string, about: string | null): Promise<InboxItem> {
	if (text.trim().length < 5) throw new UserError('Write your question first');
	if (text.length > 5_000) throw new UserError('Keep the question under 5,000 characters');
	return sendToInbox(campus, campus.store, { kind: 'question', title: about ? `Question about ${about.slice(0, 120)}` : 'Question', text });
}

export async function closeInbox(campus: Campus, id: string, answer: string): Promise<InboxItem> {
	const matches = (await openInbox(campus)).filter((item) => item.id.startsWith(id));
	const [item] = matches;
	if (!item || matches.length > 1) throw new UserError(matches.length > 1 ? 'More than one item starts with that ID' : 'There is no open item with that ID');
	if (!answer.trim()) throw new UserError('Add the answer, so I can read it later');
	await campus.store.inbox.change(item.id, { doneAt: null }, { doneAt: campus.now(), answer: answer.trim() });
	return { ...item, answer };
}
