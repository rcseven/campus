import { UserError } from '../config.ts';
import { newId } from '../db/store.ts';
import type { Card } from '../db/types.ts';
import { firstReview, nextReview, reviewDay } from '../rules/cards.ts';
import { today, type Campus } from './campus.ts';

export async function addCard(campus: Campus, card: { front: string; back: string; kind?: Card['kind']; topicId?: string | null }): Promise<Card> {
	const front = card.front.trim();
	const back = card.back.trim();
	if (!front || !back) throw new UserError('A card needs a front and a back');
	if (card.topicId && !(await campus.store.topics.get(card.topicId))) throw new UserError(`There is no topic "${card.topicId}"`);
	const twin = (await campus.store.cards.list({ deletedAt: null, front }))[0];
	if (twin) throw new UserError('You already have a card with this front');
	const row: Card = { id: newId(), kind: card.kind ?? 'card', front, back, topicId: card.topicId ?? null, ...firstReview(today(campus)), history: [], createdAt: campus.now(), deletedAt: null };
	await campus.store.cards.add(row);
	return row;
}

/** Cards that are due. One SQL problem comes along on its days. */
export async function dueCards(campus: Campus): Promise<Card[]> {
	const date = today(campus);
	const due = await campus.store.cards.list({ deletedAt: null, dueOn: { upTo: date } }, { sort: 'dueOn' });
	const isSqlDay = reviewDay({ kind: 'sql', dueOn: date }) === date;
	return [...due.filter((card) => card.kind === 'card'), ...due.filter((card) => card.kind === 'sql' && isSqlDay).slice(0, 1)];
}

/** The next day with a review, for when nothing is due today. */
export async function nextCards(campus: Campus): Promise<{ date: string; count: number } | null> {
	const cards = await campus.store.cards.list({ deletedAt: null, kind: 'card' }, { sort: 'dueOn' });
	const days = cards.filter((card) => card.dueOn > today(campus)).map(reviewDay);
	const [date] = days;
	return date ? { date, count: days.filter((day) => day === date).length } : null;
}

export async function answerCard(campus: Campus, id: string, right: boolean): Promise<Card> {
	const card = await campus.store.cards.get(id);
	if (!card || card.deletedAt) throw new UserError('That card does not exist');
	const date = today(campus);
	if (card.dueOn > date) throw new UserError('You already answered this card. It is not due yet');
	const next = nextReview(card.step, right, date);
	const history = [...card.history, { at: campus.now(), right, step: next.step }];
	// Only the first of two clicks counts
	if (!(await campus.store.cards.change(id, { dueOn: card.dueOn, step: card.step }, { ...next, history }))) throw new UserError('This card was just answered in another window');
	return { ...card, ...next, history };
}
