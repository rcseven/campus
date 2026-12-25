import type { LocalDate } from './time.ts';

export const LEVELS = [
	{ meaning: 'Not started', evidence: 'None' },
	{ meaning: 'I can explain it', evidence: 'I taught it back in my own words' },
	{ meaning: 'I can do it with help', evidence: 'Lab passed with hints' },
	{ meaning: 'I can do it alone', evidence: 'Lab passed with no hints' },
	{ meaning: 'I can fix it when it breaks', evidence: 'Break-fix exercise passed' },
	{ meaning: 'I can design with it and defend it', evidence: 'Design review passed' }
] as const;

/** A topic counts as covered from this level, and opens the topics that need it. */
export const COVERED = 2;
/** With "show me" on record, a topic stays here until I redo it. */
export const ASSISTED_LIMIT = 2;
export const REDO_AFTER_DAYS = 7;

export interface TopicState {
	id: string;
	order: number;
	level: number;
	parked: boolean;
	prerequisites: readonly string[];
	assisted: boolean;
	redoOn: LocalDate | null;
}

export const missingFor = (topic: TopicState, levels: ReadonlyMap<string, number>): string[] => topic.prerequisites.filter((id) => (levels.get(id) ?? 0) < COVERED);

/** The first topic in plan order that isn't covered yet and has everything it needs. */
export function nextTopic<T extends TopicState>(topics: readonly T[], levels: ReadonlyMap<string, number> = new Map(topics.map((topic) => [topic.id, topic.level]))): T | null {
	return topics.toSorted((a, b) => a.order - b.order).find((topic) => !topic.parked && topic.level < COVERED && missingFor(topic, levels).length === 0) ?? null;
}

export const redosDue = <T extends TopicState>(topics: readonly T[], today: LocalDate): T[] => topics.filter((topic) => topic.assisted && topic.redoOn !== null && topic.redoOn <= today);

/** Level for a lab passed with no help. */
const ALONE = 3;

/**
 * What a graded lab says about one of its topics. Passed alone, it also counts as the redo of an assisted topic.
 * A full answer makes the topic assisted, passed or not. Returns null when the lab shows nothing new.
 */
export function afterLab(topic: Pick<TopicState, 'level' | 'assisted'>, { passed, hints, shown }: { passed: boolean; hints: number; shown: readonly string[] }): { level: number; assisted: boolean; redoPassed: boolean } | null {
	if (shown.length > 0) return { level: passed ? ASSISTED_LIMIT : Math.min(topic.level, ASSISTED_LIMIT), assisted: true, redoPassed: false };
	const level = hints === 0 ? ALONE : COVERED;
	const redoPassed = topic.assisted && level === ALONE;
	return passed && (topic.level < level || redoPassed) ? { level, assisted: false, redoPassed } : null;
}

/** Returns the reason a level can't be recorded, or null when it can. */
export function levelProblem(topic: Pick<TopicState, 'assisted'>, level: number, evidence: string): string | null {
	if (!Number.isInteger(level) || level < 0 || level >= LEVELS.length) return `The level must be a whole number from 0 to ${LEVELS.length - 1}`;
	if (evidence.trim().length < 10) return `Level ${level} needs evidence: ${LEVELS[level]?.evidence}. Say what you saw, in at least a few words`;
	if (topic.assisted && level > ASSISTED_LIMIT) return `This topic was assisted, so it stays at level ${ASSISTED_LIMIT} until the redo is passed. Use --redo-passed with the evidence`;
	return null;
}
