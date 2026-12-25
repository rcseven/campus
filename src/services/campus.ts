import type { Config } from '../config.ts';
import type { Store } from '../db/store.ts';
import type { Term } from '../db/types.ts';
import { localDate, type LocalDate } from '../rules/time.ts';

/** What every service needs. The clock is passed in, so tests can choose the date. */
export interface Campus {
	store: Store;
	config: Config;
	now(): Date;
}

export const today = (campus: Campus): LocalDate => localDate(campus.now(), campus.config.timeZone);

/** The term that contains a date. Between terms, the next one, or else the last one. */
export async function termOn(store: Store, date: LocalDate): Promise<Term | null> {
	const terms = await store.terms.list({}, { sort: 'startsOn' });
	return terms.find((term) => date <= term.endsOn) ?? terms.at(-1) ?? null;
}

export const currentTerm = (campus: Campus): Promise<Term | null> => termOn(campus.store, today(campus));

export const dataVersion = async (campus: Campus): Promise<number | null> => (await campus.store.meta.get('schema'))?.version ?? null;
