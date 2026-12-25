import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UserError } from '../config.ts';
import type { Store } from '../db/store.ts';
import type { Assessment, Attempt, CheckRun, Grade, SealedKey, Topic } from '../db/types.ts';
import { PASS, showHundredths } from '../rules/grades.ts';
import { afterLab } from '../rules/levels.ts';
import { newEvent, slotProblem, type CourseEvent } from '../rules/schedule.ts';
import { gradeOpen, howRead, NOTHING, scoreByScript, sheetProblems, type CheckLine, type GraderSheet, type ItemScore } from '../rules/scoring.ts';
import { readSealed, SCRIPT_SHARE, scriptShare } from '../rules/sealed.ts';
import { addMinutes, DAY_MS, showTime, type Slot } from '../rules/time.ts';
import { finalScore, workState, workWindow, type WorkState, type WorkWindow } from '../rules/work.ts';
import type { Campus } from './campus.ts';
import { lastCheck, runCheck } from './checks.ts';
import { gradeTopic } from './course.ts';
import { attend, sendToInbox } from './journal.ts';

const sha256 = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keyHash = (work: Pick<Assessment, 'items'>, key: Pick<SealedKey, 'items'>): string => sha256([work.items, key.items]);

/** Everything about one piece of work that is safe to show at any time. It never holds an answer. */
export interface WorkView {
	work: Assessment;
	event: CourseEvent | null;
	window: WorkWindow;
	state: WorkState;
	attempt: Attempt | null;
	grade: Grade | null;
}

function view(campus: Campus, work: Assessment, event: CourseEvent | null, attempt: Attempt | null, grade: Grade | null): WorkView {
	const window = workWindow(work, event, campus.config.timeZone);
	const graded = work.practice ? attempt !== null && attempt.submittedAt !== null && attempt.scores.length === work.items.length : grade !== null;
	const state = workState({ published: work.publishedAt !== null, started: attempt !== null, submitted: attempt?.submittedAt != null, graded }, window, campus.now());
	return { work, event, window, state, attempt, grade };
}

export async function getWork(campus: Campus, id: string, store: Store = campus.store): Promise<WorkView> {
	const work = await store.assessments.get(id);
	if (!work) throw new UserError(`There is no quiz, lab or assignment "${id}"`);
	if (work.droppedAt) throw new UserError(`${work.title} is no longer in the plan`);
	const [event, attempts, grade] = await Promise.all([work.eventId ? store.events.get(work.eventId) : null, store.attempts.list({ assessmentId: id }, { sort: 'startedAt', newestFirst: true, limit: 1 }), store.grades.get(id)]);
	return view(campus, work, event, attempts[0] ?? null, grade);
}

/** Graded work of one term plus all practice, in order of its date. */
export async function listWork(campus: Campus, term: number): Promise<WorkView[]> {
	const { store } = campus;
	const [works, practice, events, attempts, grades] = await Promise.all([
		store.assessments.list({ term, practice: false, droppedAt: null }),
		store.assessments.list({ practice: true }),
		store.events.list({ term }),
		store.attempts.list({}, { sort: 'startedAt' }),
		store.grades.list({ term })
	]);
	const eventById = new Map(events.map((event) => [event.id, event]));
	const lastAttempt = new Map(attempts.map((attempt) => [attempt.assessmentId, attempt]));
	const gradeById = new Map(grades.map((grade) => [grade.assessmentId, grade]));
	const views = [...works, ...practice].map((work) => view(campus, work, eventById.get(work.eventId ?? '') ?? null, lastAttempt.get(work.id) ?? null, gradeById.get(work.id) ?? null));
	const due = ({ window, work }: WorkView): number => (window.dueAt ?? work.publishedAt)?.getTime() ?? 0;
	const start = ({ event }: WorkView): number => event?.startsAt.getTime() ?? 0;
	return views.toSorted((a, b) => due(a) - due(b) || start(a) - start(b) || a.work.id.localeCompare(b.work.id));
}

/** Reads a file from grading/sealed/, and stores the questions and the answers apart. */
export async function publish(campus: Campus, data: unknown, retakeAt: Date | null = null): Promise<Assessment> {
	const { test, problems } = readSealed(data);
	if (problems.length > 0) throw new UserError(`Nothing was published:\n- ${problems.join('\n- ')}`);
	const { timeZone } = campus.config;

	return campus.store.tx(async (store) => {
		if ((await store.attempts.count({ assessmentId: test.id })) > 0) throw new UserError(`${test.id} was already started, so its questions and answers can't change any more`);
		const planned = await store.assessments.get(test.id);
		if (planned?.droppedAt) throw new UserError(`${planned.title} is no longer in the plan`);
		const original = test.retakeOf ? await store.assessments.get(test.retakeOf) : null;
		if (test.retakeOf && (!original || original.kind !== 'exam')) throw new UserError(`${test.retakeOf} is not an exam, so there is nothing to retake`);
		if (planned && planned.practice !== test.practice) throw new UserError(`${test.id} is ${planned.practice ? 'a practice test' : 'graded work'}`);

		const base = planned ?? original;
		if (!base && !test.practice) throw new UserError(`${test.id} is not in the timetable. Practice tests need "practice": true`);
		const work: Assessment = {
			id: test.id,
			term: base?.term ?? 0,
			subject: base?.subject ?? test.subject ?? '',
			kind: base?.kind ?? test.kind ?? 'quiz',
			part: base?.part ?? test.kind ?? 'quiz',
			half: base?.half ?? null,
			title: test.title ?? (original ? `${original.title}, retake` : base?.title) ?? test.id,
			eventId: original ? `${test.id}-exam` : (base?.eventId ?? null),
			practice: test.practice,
			retakeOf: test.retakeOf,
			publishedAt: campus.now(),
			instructions: test.instructions,
			timeLimitMin: test.timeLimitMin,
			items: test.items,
			maxPoints: test.maxPoints,
			folder: test.folder,
			topicIds: test.topicIds
		};

		const subjects = [...new Set((await store.terms.list()).flatMap((term) => term.subjects.map(({ key }) => key)))];
		if (work.practice && subjects.length > 0 && !subjects.includes(work.subject)) throw new UserError(`There is no subject "${work.subject}". The subjects are ${subjects.join(', ')}`);
		// Mock interviews, design documents and briefs can't be checked by a script, so two graders score them
		const graderOnly = work.kind === 'assignment' || (work.subject === 'interview' && work.part !== 'quiz');
		if (!work.practice && !graderOnly && scriptShare(work.items) < SCRIPT_SHARE) throw new UserError(`Only ${scriptShare(work.items)}% of the points can be checked by a script. It has to be ${SCRIPT_SHARE}% or more`);
		if ((work.kind === 'quiz' || work.kind === 'exam') && work.timeLimitMin === null && !work.practice) throw new UserError('A graded quiz or exam needs a time limit');
		const known = (await topicsOf({ store }, work)).map(({ id }) => id);
		const unknown = test.topicIds.filter((id) => !known.includes(id));
		if (unknown.length > 0) throw new UserError(`There is no topic ${unknown.join(', ')}. The IDs are in curriculum.json`);
		if (work.kind === 'lab' && work.subject !== 'interview' && !work.practice && known.length === 0) throw new UserError('A graded lab must name its "topics", because passing it raises their level');
		const halves = new Set(work.items.map((item) => item.half));
		if (work.part === 'final' && work.half === null && (halves.size !== 2 || halves.has(null))) throw new UserError('A final in one sitting needs written and hands-on questions, and every question must say which half it is');

		if (original) {
			const first = await store.grades.get(original.id);
			if (!first) throw new UserError('The first exam has no grade yet');
			const earliest = new Date(first.gradedAt.getTime() + 7 * DAY_MS);
			if (!retakeAt || retakeAt < earliest) throw new UserError(`A retake needs a date, on or after ${showTime(earliest, timeZone)}`);
			await store.events.save(retakeEvent(work, original, { startsAt: retakeAt, endsAt: addMinutes(retakeAt, work.timeLimitMin ?? 75) }, timeZone));
		}
		await store.assessments.save(work);
		await store.keys.save({ id: work.id, items: test.key, sha256: keyHash(work, { items: test.key }), createdAt: campus.now() });
		return work;
	});
}

function retakeEvent(work: Assessment, original: Assessment, slot: Slot, timeZone: string): CourseEvent {
	const problem = slotProblem(slot, timeZone);
	if (problem) throw new UserError(`The retake can't be then. ${problem}`);
	return newEvent({ id: work.eventId ?? work.id, term: original.term, week: 0, subject: original.subject, kind: 'exam', title: work.title, workIds: [work.id], makeUp: true }, slot);
}

/** Starts the timer on the server. Opening it again, or in a second tab, returns the same attempt. */
export async function startWork(campus: Campus, id: string): Promise<Attempt> {
	return campus.store.tx(async (store) => {
		const { work, state, attempt, window } = await getWork(campus, id, store);
		if (state === 'running' && attempt) return attempt;
		if (state === 'planned') throw new UserError(`${work.title} has no questions yet`);
		if (state === 'locked') throw new UserError(`${work.title} opens on ${showTime(window.opensAt ?? campus.now(), campus.config.timeZone)}`);
		if (state === 'missed') throw new UserError(`${work.title} is closed`);
		if (attempt && !work.practice) throw new UserError(`You already handed in ${work.title}`);
		const now = campus.now();
		const next: Attempt = {
			// Two tabs that start at the same time get the same ID, so only one can win
			id: `${id}--${(await store.attempts.count({ assessmentId: id })) + 1}`,
			assessmentId: id,
			startedAt: now,
			closesAt: work.timeLimitMin === null ? null : addMinutes(now, work.timeLimitMin),
			submittedAt: null,
			answers: {},
			savedAt: null,
			version: 0,
			hints: 0,
			shown: [],
			checks: [],
			sha256: null,
			scores: []
		};
		await store.attempts.add(next);
		return next;
	});
}

/** A slow network gets a few seconds. The timer in the browser is only a display. */
const GRACE_MS = 5_000;
/** Room for a one-hour interview, word for word. The web app accepts less for one text field. */
const MAX_ANSWER = 60_000;
const isOver = (attempt: Attempt, now: Date): boolean => attempt.closesAt !== null && now.getTime() > attempt.closesAt.getTime() + GRACE_MS;

async function runningAttempt(campus: Campus, attemptId: string): Promise<Attempt> {
	const attempt = await campus.store.attempts.get(attemptId);
	if (!attempt) throw new UserError('This attempt does not exist');
	if (attempt.submittedAt) throw new UserError('This was already handed in, so the answer was not saved');
	if (isOver(attempt, campus.now())) throw new UserError('The time is up, so the answer was not saved');
	return attempt;
}

/** Saves one answer. If another tab saved in between, it reads again and tries once more, so no answer gets lost. */
export async function saveAnswer(campus: Campus, attemptId: string, itemId: string, value: string): Promise<{ savedAt: Date; read: ReturnType<typeof howRead> }> {
	if (value.length > MAX_ANSWER) throw new UserError(`An answer can have ${MAX_ANSWER.toLocaleString('en')} characters at most`);
	for (let tries = 0; tries < 10; tries++) {
		const attempt = await runningAttempt(campus, attemptId);
		const work = await campus.store.assessments.get(attempt.assessmentId);
		const item = work?.items.find(({ id }) => id === itemId);
		if (!item) throw new UserError('This question does not exist');
		const savedAt = campus.now();
		const patch = { answers: { ...attempt.answers, [itemId]: value }, savedAt, version: attempt.version + 1 };
		if (await campus.store.attempts.change(attemptId, { version: attempt.version, submittedAt: null }, patch)) return { savedAt, read: howRead(item, value) };
	}
	throw new UserError('Too many windows are saving at once. The answer was not saved');
}

/** Hints and full answers are free in practice. In a graded lab they cost points. Quizzes and exams have none. */
export async function noteHelp(campus: Campus, id: string, showItem: string | null): Promise<Attempt> {
	const { work, attempt, state } = await getWork(campus, id);
	if (work.kind !== 'lab') throw new UserError('Hints are only for labs');
	if (state !== 'running' || !attempt) throw new UserError(`${work.title} is not running`);
	if (showItem && !work.items.some((item) => item.id === showItem)) throw new UserError(`There is no task "${showItem}". The tasks are ${work.items.map((item) => item.id).join(', ')}`);
	const patch = showItem ? { shown: [...new Set([...attempt.shown, showItem])] } : { hints: attempt.hints + 1 };
	if (!(await campus.store.attempts.change(attempt.id, { version: attempt.version, submittedAt: null }, { ...patch, version: attempt.version + 1 }))) throw new UserError('The attempt changed. Try again');
	return { ...attempt, ...patch };
}

export interface HandedIn {
	work: Assessment;
	attempt: Attempt;
	/** Null while open answers wait for graders. */
	grade: Grade | null;
	waiting: number;
	check: CheckRun | null;
}

/** Locks my answers with a timestamp and scores everything a script can check. */
export async function submitWork(campus: Campus, id: string): Promise<HandedIn> {
	const { work, attempt, state } = await getWork(campus, id);
	if (!attempt || state !== 'running') throw new UserError(state === 'submitted' || state === 'graded' ? `You already handed in ${work.title}` : `Start ${work.title} first`);
	const late = isOver(attempt, campus.now());
	let check: CheckRun | null = null;
	if (work.folder && !late) {
		check = await runCheck(campus, work);
		if (check.problem) throw new UserError(`Nothing was handed in. ${check.problem}`);
	}
	const result = await handIn(campus, attempt.id, check?.lines ?? null);
	return { ...result, check };
}

async function handIn(campus: Campus, attemptId: string, checks: CheckLine[] | null): Promise<Omit<HandedIn, 'check'>> {
	return campus.store.tx(async (store) => {
		const attempt = await store.attempts.get(attemptId);
		if (!attempt || attempt.submittedAt) throw new UserError('This was already handed in');
		const { work, event } = await getWork(campus, attempt.assessmentId, store);
		const now = campus.now();
		// Time ran out while the page was closed. It counts as handed in at that moment
		const submittedAt = attempt.closesAt && attempt.closesAt < now ? attempt.closesAt : now;
		const locked: Attempt = { ...attempt, submittedAt, checks: checks ?? (await lastCheck({ store }, work.id))?.lines ?? [], version: attempt.version + 1, sha256: sha256(attempt.answers) };
		const key = await sealedKey(campus, store, work);
		locked.scores = scoreByScript(work.items, key.items, locked.answers, locked.checks, locked.shown);
		const waiting = work.items.length - locked.scores.length;
		if (!(await store.attempts.change(attempt.id, { version: attempt.version, submittedAt: null }, locked))) throw new UserError('The answers changed while handing in. Try again');
		if (event) await attend(campus, store, event, submittedAt);
		if (waiting > 0) {
			await sendToInbox(campus, store, { kind: 'grade', title: `Grade ${work.title}`, text: `${waiting} open ${waiting === 1 ? 'answer needs' : 'answers need'} two graders. ID: ${work.id}`, refId: attempt.id });
			return { work, attempt: locked, grade: null, waiting };
		}
		return { work, attempt: locked, grade: work.practice ? null : await saveGrade(campus, store, work, locked, await makeGrade(campus, store, work, locked, locked.scores, null)), waiting };
	});
}

/** Stops the scoring if the answer key is not the one that was published. */
export async function sealedKey(campus: Campus, store: Store, work: Assessment): Promise<SealedKey> {
	const key = await store.keys.get(work.id);
	if (!key) throw new Error(`${work.id} has no answer key`);
	if (keyHash(work, key) !== key.sha256) throw new Error(`The answer key of ${work.id} changed after it was published. It can't be scored`);
	const file = join(campus.config.courseDir, 'grading/sealed', `${work.id}.json`);
	if (campus.config.mode === 'local' && existsSync(file)) {
		const { test } = readSealed(JSON.parse(await readFile(file, 'utf8')));
		if (keyHash({ items: test.items }, { items: test.key }) !== key.sha256) throw new Error(`grading/sealed/${work.id}.json changed after it was published. It can't be scored`);
	}
	return key;
}

async function makeGrade(campus: Campus, store: Store, work: Assessment, attempt: Attempt, scores: ItemScore[], appeal: string | null): Promise<Grade> {
	const event = work.eventId ? await store.events.get(work.eventId) : null;
	const { dueAt } = workWindow(work, event, campus.config.timeZone);
	const ordered = work.items.flatMap((item) => scores.filter((score) => score.itemId === item.id));
	const result = finalScore({ kind: work.kind, timed: work.timeLimitMin !== null, retake: work.retakeOf !== null, items: work.items }, { ...attempt, submittedAt: attempt.submittedAt ?? campus.now() }, ordered, dueAt);
	const before = await store.grades.get(work.id);
	const history = before && appeal ? [...before.history, { at: before.gradedAt, score: before.score, why: appeal }] : [];
	return { id: work.id, assessmentId: work.id, attemptId: attempt.id, term: work.term, subject: work.subject, ...result, items: ordered, gradedAt: campus.now(), history };
}

/** The topics that a lab tests, as they stand now. */
export const topicsOf = ({ store }: Pick<Campus, 'store'>, work: Assessment): Promise<Topic[]> => store.topics.list({ id: { in: work.topicIds ?? [] } }, { sort: 'order' });

/** Saves the grade. A lab is also evidence for the level of its topics, even if it was late. */
async function saveGrade(campus: Campus, store: Store, work: Assessment, attempt: Attempt, grade: Grade): Promise<Grade> {
	const before = await store.grades.get(work.id);
	await store.grades.save(grade);
	const passed = grade.raw >= PASS;
	// An appeal only changes a level if it decides whether the lab was passed
	if (work.kind !== 'lab' || (before && before.raw >= PASS === passed)) return grade;
	const help = attempt.shown.length > 0 ? 'a full answer was shown' : attempt.hints === 0 ? 'no hints' : `${attempt.hints} ${attempt.hints === 1 ? 'hint' : 'hints'}`;
	for (const topic of await topicsOf({ store }, work)) {
		const change = afterLab(topic, { passed, hints: attempt.hints, shown: attempt.shown });
		if (change) await gradeTopic({ ...campus, store }, topic.id, { ...change, evidence: `${work.title}: ${showHundredths(grade.raw)}, ${help}` });
	}
	return grade;
}

/**
 * Hands in every test whose time ran out while the page was closed. Every page does this first,
 * so one damaged test must not take all of them down. Its problem is returned instead.
 */
export async function closeExpired(campus: Campus): Promise<{ closed: number; problems: string[] }> {
	const open = await campus.store.attempts.list({ submittedAt: null });
	const problems: string[] = [];
	let closed = 0;
	for (const attempt of open.filter((entry) => isOver(entry, campus.now()))) {
		try {
			await handIn(campus, attempt.id, null);
			closed += 1;
		} catch (error) {
			// Another page was faster
			if ((await campus.store.attempts.get(attempt.id))?.submittedAt) continue;
			problems.push(`${attempt.assessmentId} could not be handed in. ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return { closed, problems };
}

export interface GradeWithSheets {
	sheets: GraderSheet[];
	/** Needed to change a grade that exists: why it was challenged. */
	appeal?: string | null;
	/** Only in an appeal: a script question whose key was wrong. */
	overrides?: Record<string, { points: number; why: string }>;
	/** Shows what fresh graders would give, next to the grade that counts. Saves nothing. */
	compare?: boolean;
}

/** Combines the graders' sheets with the script's points. Two graders, or three if they disagree. */
export async function scoreWork(campus: Campus, id: string, { sheets, appeal = null, overrides = {}, compare = false }: GradeWithSheets): Promise<{ grade: Grade | null; needsThird: boolean; totals: number[]; scores: ItemScore[] }> {
	return campus.store.tx(async (store) => {
		const { work, attempt, grade: before } = await getWork(campus, id, store);
		if (!attempt?.submittedAt) throw new UserError(`${work.title} was not handed in yet`);
		if (compare && !before) throw new UserError(`${work.title} has no grade to compare with`);
		if (before && !appeal && !compare) throw new UserError(`${work.title} already has a grade. Only an appeal can change it`);
		const key = await sealedKey(campus, store, work);
		const open = work.items.filter((item) => item.kind === 'open' && !attempt.shown.includes(item.id));
		const problems = sheets.flatMap((sheet, index) => sheetProblems(sheet, open, key.items, attempt.answers).map((problem) => `Grader ${index + 1}: ${problem}`));
		if (problems.length > 0) throw new UserError(`Nothing was scored:\n- ${problems.join('\n- ')}`);

		let scores = scoreByScript(work.items, key.items, attempt.answers, attempt.checks, attempt.shown);
		let totals: number[] = [];
		if (open.length > 0) {
			if (sheets.length < 2) throw new UserError('Open answers need two graders');
			const result = gradeOpen(sheets, open, key.items);
			if (result.needsThird) return { grade: null, needsThird: true, totals: result.totals, scores: [] };
			totals = result.totals;
			scores = [...scores, ...result.scores];
		}
		for (const [itemId, { points, why }] of Object.entries(overrides)) {
			const score = scores.find((entry) => entry.itemId === itemId);
			if (!appeal || !score || points < 0 || points > score.max || !why.trim()) throw new UserError(`The new points for ${itemId} need an appeal, a reason, and a value from 0 to ${score?.max ?? 0}`);
			Object.assign(score, { points, lost: points === score.max ? [] : [{ points: score.max - points, rule: why, quote: attempt.answers[itemId] || NOTHING }] });
		}
		if (compare) return { grade: await makeGrade(campus, store, work, attempt, scores, null), needsThird: false, totals, scores };
		await store.attempts.change(attempt.id, {}, { scores });
		const now = campus.now();
		for (const item of await store.inbox.list({ doneAt: null, refId: attempt.id, kind: appeal ? 'appeal' : 'grade' })) await store.inbox.change(item.id, {}, { doneAt: now, answer: 'Graded. The result is on the Grades page' });
		return { grade: work.practice ? null : await saveGrade(campus, store, work, attempt, await makeGrade(campus, store, work, attempt, scores, appeal)), needsThird: false, totals, scores };
	});
}

export interface ReviewItem {
	id: string;
	answer: string;
	/** What was right. Empty for an open question. */
	right: string[];
	why: string;
	score: ItemScore | null;
}

/** The right answers. Refused until I've handed in my own. */
export async function reviewWork(campus: Campus, id: string): Promise<ReviewItem[]> {
	const { work, attempt } = await getWork(campus, id);
	if (!attempt?.submittedAt) throw new UserError('The answers are shown after you hand in');
	const key = await campus.store.keys.get(id);
	return work.items.map((item) => {
		const entry = key?.items.find((other) => other.id === item.id);
		const score = attempt.scores.find((other) => other.itemId === item.id) ?? null;
		// A model answer could steer a grader's judgement in an appeal, so it waits for the grade
		const hidden = item.kind === 'open' && score === null;
		return { id: item.id, answer: attempt.answers[item.id] ?? '', right: item.kind === 'open' || item.kind === 'check' ? [] : (entry?.answers ?? []), why: hidden ? '' : (entry?.why ?? ''), score };
	});
}

export async function appealGrade(campus: Campus, id: string, text: string): Promise<void> {
	const { work, attempt, grade } = await getWork(campus, id);
	if (!grade || !attempt) throw new UserError(`${work.title} has no grade to appeal`);
	if (text.trim().length < 20) throw new UserError('Say which point is wrong and show your evidence, in at least 20 characters');
	if ((await campus.store.inbox.count({ kind: 'appeal', refId: attempt.id, doneAt: null })) > 0) throw new UserError('Your appeal is already waiting');
	await sendToInbox(campus, campus.store, { kind: 'appeal', title: `Appeal: ${work.title}`, text: `ID: ${work.id}\n${text.trim().slice(0, 5_000)}`, refId: attempt.id });
}
