// What is stored. Plain data only, so nothing outside src/db depends on MongoDB.
import type { CardKind } from '../rules/cards.ts';
import type { Deduction, Half, Part, Score } from '../rules/grades.ts';
import type { TopicState } from '../rules/levels.ts';
import type { BusyInput, BusyReason, CourseEvent } from '../rules/schedule.ts';
import type { CheckLine, Item, ItemScore, KeyItem } from '../rules/scoring.ts';
import type { Holiday, LocalDate, Slot } from '../rules/time.ts';
import type { SubjectPlan } from '../rules/timetable.ts';
import type { WorkKind } from '../rules/work.ts';

export interface Evidence {
	at: Date;
	level: number;
	text: string;
}

export interface Topic extends TopicState {
	track: number;
	module: string;
	title: string;
	stage: 'fundamentals' | 'intermediate' | 'advanced';
	target: number;
	hours: number;
	evidence: Evidence[];
}

export interface Term {
	id: string;
	term: number;
	startsOn: LocalDate;
	endsOn: LocalDate;
	subjects: SubjectPlan[];
	holidays: Holiday[];
}

/** Result of the placement test for one track, with every question and answer. */
export interface Placement {
	id: string;
	track: number;
	name: string;
	takenOn: LocalDate;
	score: string;
	startAt: string;
	data: Record<string, unknown>;
}

export interface Busy {
	id: string;
	term: number;
	periods: Slot[];
	input: BusyInput;
	reason: BusyReason;
	note: string;
	/** Classes that used one of the three emergencies. */
	emergencies: string[];
	createdAt: Date;
	removedAt: Date | null;
}

/** A copy of every event before and after a change, for undo. */
export interface ScheduleChange {
	id: string;
	at: Date;
	summary: string;
	/** Null for a new plan from /replan. */
	busyId: string | null;
	inboxId: string | null;
	before: CourseEvent[];
	after: CourseEvent[];
	undoneAt: Date | null;
	/** Only for a new plan: the term as it was, and the graded work that left the plan. */
	replan?: { term: Term; droppedWorks: string[] };
}

export interface Card {
	id: string;
	kind: CardKind;
	front: string;
	back: string;
	topicId: string | null;
	step: number;
	dueOn: LocalDate;
	history: { at: Date; right: boolean; step: number }[];
	createdAt: Date;
	deletedAt: Date | null;
}

export interface StudySession {
	id: string;
	at: Date;
	minutes: number;
	eventId: string | null;
	topicIds: string[];
	did: string;
}

/** One piece of work. It's in the plan from the first day, and gets its questions when it's published. */
export interface Assessment {
	id: string;
	term: number;
	subject: string;
	kind: WorkKind;
	part: Part;
	half: Half | null;
	title: string;
	eventId: string | null;
	/** Doesn't count for any grade. */
	practice: boolean;
	retakeOf: string | null;
	publishedAt: Date | null;
	instructions: string;
	timeLimitMin: number | null;
	items: Item[];
	maxPoints: number;
	/** Lab folder, relative to labs/. */
	folder: string | null;
	/** What a lab tests. Passing it raises these topics. */
	topicIds?: string[];
	/** When a new plan took it out. It counts for nothing then. */
	droppedAt?: Date | null;
}

/** Answers and rubrics. Only the scoring service reads these. */
export interface SealedKey {
	id: string;
	items: KeyItem[];
	sha256: string;
	createdAt: Date;
}

export interface Attempt {
	id: string;
	assessmentId: string;
	startedAt: Date;
	closesAt: Date | null;
	submittedAt: Date | null;
	answers: Record<string, string>;
	savedAt: Date | null;
	/** Goes up with every save, so two open tabs can't overwrite each other. */
	version: number;
	hints: number;
	/** Tasks where I asked for the full answer. They score zero. */
	shown: string[];
	/** Last lab check before I handed it in. */
	checks: CheckLine[];
	/** SHA-256 of the answers at the moment I handed it in. */
	sha256: string | null;
	scores: ItemScore[];
}

export interface Grade {
	id: string;
	assessmentId: string;
	attemptId: string;
	term: number;
	subject: string;
	raw: Score;
	score: Score;
	halves: { written: Score; handson: Score } | null;
	deductions: Deduction[];
	items: ItemScore[];
	gradedAt: Date;
	/** Earlier scores, if an appeal changed it. */
	history: { at: Date; score: Score; why: string }[];
}

export interface CheckRun {
	id: string;
	assessmentId: string;
	at: Date;
	lines: CheckLine[];
	problem: string | null;
	ms: number;
}

export type InboxKind = 'grade' | 'appeal' | 'question' | 'review-plan' | 'replan';

export interface InboxItem {
	id: string;
	at: Date;
	kind: InboxKind;
	title: string;
	text: string;
	refId: string | null;
	doneAt: Date | null;
	answer: string | null;
}

/** Single facts about the database itself, such as its version and the last good backup. */
export interface Meta {
	id: 'schema' | 'backup' | 'lock' | 'calendar';
	version?: number;
	at?: Date;
	file?: string;
	sha256?: string;
	copy?: string | null;
	copyProblem?: string | null;
	movedTo?: string;
	synced?: Record<string, number>;
}
