import { execFile, spawn } from 'node:child_process';
import { existsSync, openSync } from 'node:fs';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs, promisify, type ParseArgsOptionsConfig } from 'node:util';
import { CAMPUS_DIR, loadConfig, showAddress, UserError, type Config } from './config.ts';
import { backup, checkBackup, dumpTested, newestBackup, restoreLive, totalDocuments, type BackupResult } from './db/backup.ts';
import { connect, DatabaseDown, isEmpty, openDatabase, SCHEMA_VERSION, type Database, type OpenOptions } from './db/client.ts';
import { migrate } from './db/migrate.ts';
import { moveDatabase } from './db/move.ts';
import { isOnThisMac, serverState, startServer, stopServer } from './db/server.ts';
import { createStore } from './db/store.ts';
import type { Card, Placement, Topic } from './db/types.ts';
import { readJson, writeWhole } from './files.ts';
import { reviewDay } from './rules/cards.ts';
import { PASS, showHundredths } from './rules/grades.ts';
import { LEVELS } from './rules/levels.ts';
import type { Replan } from './rules/replan.ts';
import { RuleError, type BusyPlan, type BusyReason } from './rules/schedule.ts';
import type { GraderSheet } from './rules/scoring.ts';
import { scriptShare } from './rules/sealed.ts';
import { clockTime, isClockTime, isLocalDate, showDay, showTime, toInstant } from './rules/time.ts';
import type { Campus } from './services/campus.ts';
import { confirmBusy, freeAgain, listBusy, previewBusy, undoBusy, type BusyForm } from './services/busy.ts';
import { saveCalendar } from './services/calendar.ts';
import { addCard, answerCard, dueCards } from './services/cards.ts';
import { runCheck } from './services/checks.ts';
import { createTerm, describeTerm, gradeTopic, readCurriculum, savePlacements, saveTopics } from './services/course.ts';
import { exportProgress } from './services/export.ts';
import { reportCard } from './services/grades.ts';
import { jobStates, runNow, switchOff, switchOn } from './services/jobs.ts';
import { closeInbox, logSession, openInbox } from './services/journal.ts';
import { gradingPacket } from './services/packet.ts';
import { hashPassword } from './services/password.ts';
import { currentReminder } from './services/remind.ts';
import { previewReplan, saveReplan, undoReplan } from './services/replan.ts';
import { resultFiles } from './services/results.ts';
import { showMinutes, statusLines, todayView, whereInTerm, type TodayView } from './services/today.ts';
import { appealGrade, getWork, listWork, noteHelp, publish, saveAnswer, scoreWork, startWork, submitWork, topicsOf, type WorkView } from './services/work.ts';

type Values = Record<string, string | boolean | string[] | undefined>;

interface Command {
	/** Arguments after the name, for the help text. */
	usage: string;
	about: string;
	options?: ParseArgsOptionsConfig;
	run(input: Input): Promise<void>;
}

interface Input {
	args: string[];
	values: Values;
	config: Config;
	/** Opens the database when a command needs it, and never before. */
	campus(options?: OpenOptions): Promise<Campus & Database>;
}

const say = (...lines: string[]): void => void process.stdout.write(`${lines.join('\n')}\n`);
const flag = (value: Values[string]): string | null => (typeof value === 'string' && value !== '' ? value : null);
const need = (value: string | null | undefined, what: string): string => {
	if (!value) throw new UserError(`${what} is missing. See ./study help`);
	return value;
};

async function confirmed(question: string): Promise<boolean> {
	if (!process.stdin.isTTY) return false;
	const terminal = createInterface({ input: process.stdin, output: process.stdout });
	try {
		return /^y(es)?$/i.test((await terminal.question(`${question} [y/N] `)).trim());
	} finally {
		terminal.close();
	}
}

/** Reminders and backups run while nobody looks, so they start the study database if it's off. */
async function needServer(config: Config): Promise<void> {
	if (config.mode === 'local' && isOnThisMac(config)) await startServer(config);
}

function backupLines(result: BackupResult): string[] {
	return [
		`Backup saved and tested: ${basename(result.file)}, ${totalDocuments(result.print)} documents in ${Object.keys(result.print).length} collections. The restored copy matched`,
		result.copy ? `Second copy: ${dirname(result.copy)}` : `! No second copy. ${result.copyProblem ?? 'BACKUP_COPY_DIR is empty'}`,
		...(result.removed.length > 0 ? [`Cleaned up ${result.removed.length} old ${result.removed.length === 1 ? 'copy' : 'copies'}`] : [])
	];
}

function planLines(plan: BusyPlan, timeZone: string): string[] {
	const lines = plan.moves.map((move) => `  ${move.title}: ${showTime(move.from.startsAt, timeZone)} -> ${showTime(move.to.startsAt, timeZone)}${move.to.holiday ? `, a holiday: ${move.to.holiday}` : ''}${move.emergency ? ' (uses one of 3 emergencies)' : ''}`);
	return [
		lines.length === 0 ? 'No class moves.' : 'These move:',
		...lines,
		...plan.kept.map((item) => `! ${item.title} stays on ${showTime(item.at.startsAt, timeZone)}. ${item.why}`),
		...(plan.excusedCards.length > 0 ? [`Review cards excused on ${plan.excusedCards.length} ${plan.excusedCards.length === 1 ? 'day' : 'days'}`] : []),
		...(plan.termEnd.after > plan.termEnd.before ? [`! The term ends later: ${showDay(plan.termEnd.after)}`] : plan.termEnd.usesBreak ? ['! This uses your break week'] : []),
		...(plan.size === 'big' ? ['This is a big change, so it also asks for a new plan'] : plan.size === 'week' ? ['This is about a week, so it also asks for a review of the plan'] : [])
	];
}

/** Every exam and deadline by name, and only the first few classes, because a longer term moves all of them. */
function replanLines({ before, after, droppedWorks, endsOn, subjects, onHoliday }: Replan, endsBefore: string, timeZone: string): string[] {
	const old = new Map(before.map((event) => [event.id, event]));
	const real = after.filter(({ kind }) => kind !== 'cards').toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
	const was = (id: string): string => showTime(old.get(id)?.startsAt ?? new Date(0), timeZone);
	const dropped = real.filter(({ status }) => status === 'dropped');
	const planned = real.filter(({ status }) => status === 'planned');
	const added = planned.filter(({ id }) => old.get(id)?.status !== 'planned');
	const moved = planned.filter(({ id, startsAt }) => old.get(id)?.status === 'planned' && old.get(id)?.startsAt.getTime() !== startsAt.getTime());
	const renamed = planned.filter((event) => !added.includes(event) && !moved.includes(event));
	const important = ({ kind }: { kind: string }): boolean => kind === 'exam' || kind === 'deadline';
	const some = (title: string, lines: string[], total = lines.length): string[] => (total === 0 ? [] : [`${title} (${total}):`, ...lines.slice(0, 12).map((line) => `  ${line}`), ...(total > Math.min(lines.length, 12) ? [`  and ${total - Math.min(lines.length, 12)} more`] : [])]);
	return [
		...some('Dropped', dropped.map(({ id, title }) => `${title}, ${was(id)}`)),
		...(droppedWorks.length > 0 ? [`Leaves the plan: ${droppedWorks.join(', ')}`] : []),
		...some('Moved', [...moved.filter(important), ...moved.filter((event) => !important(event))].map(({ id, title, startsAt }) => `${title}: ${was(id)} -> ${showTime(startsAt, timeZone)}`)),
		...some('Changed', renamed.map(({ title, startsAt }) => `${title}, ${showTime(startsAt, timeZone)}`)),
		...some('Added', added.map(({ title, startsAt }) => `${title}, ${showTime(startsAt, timeZone)}`)),
		...some('! On a holiday', onHoliday.map(({ title, startsAt, holiday }) => `${title}, ${showTime(startsAt, timeZone)}: ${holiday}`)),
		`Subjects: ${subjects.map(({ name }) => name).join('; ')}`,
		endsOn === endsBefore ? `The term still ends on ${showDay(endsOn)}` : `The term ends on ${showDay(endsOn)} instead of ${showDay(endsBefore)}`
	];
}

const workLine = ({ work, window, state, grade }: WorkView, timeZone: string): string => `${work.id.padEnd(30)} ${(window.dueAt ? showTime(window.dueAt, timeZone) : 'any time').padEnd(18)} ${state}${grade ? ` ${showHundredths(grade.score)}` : ''}`;

const topicLine = (topic: Topic): string => `${topic.title}: level ${topic.level}, ${LEVELS[topic.level]?.meaning}${topic.redoOn ? `. Redo on ${showDay(topic.redoOn)}` : ''}`;

/** The score, the reason for every lost percent, and what a lab did to its topics. */
async function gradeLines(campus: Campus, id: string): Promise<string[]> {
	const { work, grade } = await getWork(campus, id);
	if (!grade) return ['Practice, so no grade'];
	const topics = work.kind === 'lab' ? await topicsOf(campus, work) : [];
	return [
		`Score: ${showHundredths(grade.score)}`,
		...grade.deductions.map(({ points, reason }) => `  -${showHundredths(points)}  ${reason}`),
		...(topics.length > 0 && grade.raw < PASS ? [`Not passed. That takes ${showHundredths(PASS)}`] : []),
		...topics.map(topicLine)
	];
}

const listDue = (view: TodayView, timeZone: string): string[] => (view.deadlines.length === 0 ? ['Nothing is due in the next 14 days'] : view.deadlines.map((item) => `${workLine(item, timeZone)}  ${item.work.title}`));

function readBusyForm(args: string[], values: Values): BusyForm {
	const [from = '', to = from] = args;
	const hours = flag(values['hours'])?.split('-');
	return { from, to, hours: hours ? { from: hours[0] ?? '', to: hours[1] ?? '' } : null, repeatUntil: flag(values['repeat-until']), reason: (flag(values['reason']) ?? 'other') as BusyReason, note: flag(values['note']) ?? '' };
}

/** The text goes in as an argument, never into the script, so no title can run anything. */
async function notify(text: string): Promise<void> {
	await promisify(execFile)('osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Study" sound name "Glass"', '-e', 'end run', text]);
}

const commands: Record<string, Command> = {
	status: {
		usage: '',
		about: 'Where I am, in under 15 lines. Every Claude Code session starts with it',
		async run({ campus, config }) {
			try {
				const open = await campus({ timeoutMs: 1_500 });
				say(...statusLines(await todayView(open), open.now(), config.timeZone));
			} catch (error) {
				// The session has to open even when the database is off
				if (!(error instanceof UserError)) throw error;
				say(error instanceof DatabaseDown ? 'The study database is not running, so nothing can be read or saved. Start it with: ./study db start' : (error.message.split('\n')[0] ?? ''));
			}
		}
	},
	next: {
		usage: '',
		about: 'The next topic of each subject, with everything it needs already covered',
		async run({ campus }) {
			const view = await todayView(await campus());
			say(whereInTerm(view), ...view.redos.map((topic) => `Redo first: ${topic.title} (${topic.id})`), ...view.next.map(({ subject, topic }) => `${subject}: ${topic.title} (${topic.id}, about ${topic.hours} h, now level ${topic.level})`));
			if (view.next.length === 0) say('No topic is open');
		}
	},
	today: {
		usage: '',
		about: "Today's classes and cards",
		async run({ campus, config }) {
			const view = await todayView(await campus());
			say(`${showDay(view.date)}. ${whereInTerm(view)}`);
			for (const { event, state, works } of view.events) say(`${clockTime(event.startsAt, config.timeZone)}-${clockTime(event.endsAt, config.timeZone)}  ${event.title}${state === 'planned' ? '' : ` (${state})`}  [${[event.id, ...works.map(({ work }) => work.id)].join(', ')}]`);
			if (view.events.length === 0) say('Nothing is planned');
			say(`Cards due: ${view.cardsDue}`);
		}
	},
	due: {
		usage: '',
		about: 'Everything due in the next 14 days',
		async run({ campus, config }) {
			say(...listDue(await todayView(await campus()), config.timeZone));
		}
	},
	grade: {
		usage: '<topic> <level 0-5> --evidence "..." [--assisted] [--redo-passed]',
		about: 'Set the level of a topic. Refuses without evidence',
		options: { evidence: { type: 'string' }, assisted: { type: 'boolean' }, 'redo-passed': { type: 'boolean' } },
		async run({ args, values, campus }) {
			const level = Number(need(args[1], 'The level'));
			const topic = await gradeTopic(await campus(), need(args[0], 'The topic'), { level, evidence: flag(values['evidence']) ?? '', assisted: values['assisted'] === true, redoPassed: values['redo-passed'] === true });
			say(topicLine(topic));
		}
	},
	card: {
		usage: 'add --front "..." --back "..." [--topic id] [--sql] | due | show <id> | answer <id> right|wrong',
		about: 'Review cards, with waits of 1, 3, 7, 16, 35 and 90 days',
		options: { front: { type: 'string' }, back: { type: 'string' }, topic: { type: 'string' }, sql: { type: 'boolean' } },
		async run({ args, values, campus }) {
			const [action, id, result] = args;
			const open = await campus();
			const find = async (): Promise<Card> => {
				const matches = (await open.store.cards.list({ deletedAt: null })).filter((card) => card.id.startsWith(need(id, 'The card')));
				if (!matches[0] || matches.length > 1) throw new UserError(matches.length === 0 ? 'There is no such card' : 'More than one card starts with that');
				return matches[0];
			};
			if (action === 'add') {
				const card = await addCard(open, { front: flag(values['front']) ?? '', back: flag(values['back']) ?? '', topicId: flag(values['topic']), kind: values['sql'] ? 'sql' : 'card' });
				say(`Card added. First review on ${showDay(reviewDay(card))}`);
			} else if (action === 'due') {
				const cards = await dueCards(open);
				say(cards.length === 0 ? 'No cards are due' : `${cards.length} due`, ...cards.map((card) => `${card.id.slice(0, 8)}  ${card.front.split('\n')[0]}`));
			} else if (action === 'show') {
				const card = await find();
				say(card.front, '---', card.back);
			} else if (action === 'answer') {
				if (result !== 'right' && result !== 'wrong') throw new UserError('Say right or wrong');
				say(`Next review on ${showDay(reviewDay(await answerCard(open, (await find()).id, result === 'right')))}`);
			} else throw new UserError('Use: ./study card add, due, show or answer');
		}
	},
	log: {
		usage: '--minutes 75 --did "..." [--event id] [--topics a,b]',
		about: 'Record attendance and what I did',
		options: { minutes: { type: 'string' }, did: { type: 'string' }, event: { type: 'string' }, topics: { type: 'string' } },
		async run({ values, campus }) {
			const topics = flag(values['topics'])?.split(',');
			const { session, event } = await logSession(await campus(), { minutes: Number(flag(values['minutes'])), did: flag(values['did']) ?? '', eventId: flag(values['event']), ...(topics ? { topicIds: topics } : {}) });
			say(`Saved: ${showMinutes(session.minutes)}${event ? `, attended "${event.title}"` : ', without a class'}`);
		}
	},
	schedule: {
		usage: '<term>',
		about: 'Build the timetable of a term from curriculum.json. Refuses classes in work hours or on busy days',
		async run({ args, campus, config }) {
			const curriculum = await readCurriculum(join(config.courseDir, 'curriculum.json'));
			const plan = curriculum.terms.find(({ term }) => term === Number(args[0]));
			if (!plan) throw new UserError(`curriculum.json has no plan for term ${args[0] ?? '?'}`);
			const open = await campus();
			const topics = await saveTopics(open, curriculum);
			const result = await createTerm(open, plan);
			const calendar = await saveCalendar(open);
			say(`${describeTerm(plan)}: ${result.events} events and ${result.works} pieces of graded work ${result.rebuilt ? 'rebuilt' : 'planned'}. ${topics.total} topics in the plan`, `Calendar file: ${calendar.path}`);
		}
	},
	busy: {
		usage: '<from> [to] [--hours 18:00-21:00] [--reason travel] [--note "..."] [--repeat-until date] [--yes] | undo <id> | free <id> | list',
		about: 'Show what would move, then move it after I confirm',
		options: { hours: { type: 'string' }, reason: { type: 'string' }, note: { type: 'string' }, 'repeat-until': { type: 'string' }, yes: { type: 'boolean' } },
		async run({ args, values, campus, config }) {
			const open = await campus();
			const find = async (id: string | undefined) => (await listBusy(open)).find((entry) => entry.id.startsWith(need(id, 'The ID'))) ?? null;
			if (args[0] === 'list' || args.length === 0) {
				const list = await listBusy(open);
				say(...(list.length === 0 ? ['No busy time is saved'] : list.map((entry) => `${entry.id.slice(0, 8)}  ${entry.days}${entry.note ? `  ${entry.note}` : ''}`)));
				return;
			}
			if (args[0] === 'undo' || args[0] === 'free') {
				const entry = await find(args[1]);
				if (!entry) throw new UserError('There is no busy time with that ID. See ./study busy list');
				if (args[0] === 'undo') {
					await undoBusy(open, need(entry.changeId, 'The change'));
					say('Undone. Your schedule is as it was before');
				} else {
					const result = await freeAgain(open, entry.id);
					say(result.movedBack ? 'You are free again, and the classes are back in their old places' : `The busy time is removed. The classes stay where they are. ${result.why}`);
				}
				await saveCalendar(open);
				return;
			}
			const form = readBusyForm(args, values);
			const plan = await previewBusy(open, form);
			say(...planLines(plan, config.timeZone));
			if (plan.over) {
				say('Those days are over, so there is nothing to save');
				return;
			}
			if (values['yes'] !== true && !(await confirmed('Save this?'))) {
				say('Nothing was saved. Run it again with --yes to save it');
				return;
			}
			const { summary } = await confirmBusy(open, form, plan.fingerprint);
			await saveCalendar(open);
			say(`Saved. ${summary}. Your calendar app needs the new calendar.ics: ./study calendar --open`);
		}
	},
	replan: {
		usage: '<change.json> [--yes] | undo',
		about: 'Change a term that is running: make it longer, drop classes or the side subject, add classes, correct the holidays',
		options: { yes: { type: 'boolean' } },
		async run({ args, values, campus, config }) {
			const open = await campus();
			if (args[0] === 'undo') {
				say(`Undone. "${await undoReplan(open)}"`);
				await saveCalendar(open);
				return;
			}
			const change = await readJson(resolve(need(args[0], 'The file with the change')));
			const { plan, endsBefore } = await previewReplan(open, change);
			say(...replanLines(plan, endsBefore, config.timeZone));
			if (values['yes'] !== true && !(await confirmed('Save this?'))) {
				say('Nothing was saved. Run it again with --yes to save it');
				return;
			}
			const summary = await saveReplan(open, change);
			await saveCalendar(open);
			say(`Saved. ${summary}. Take it back with: ./study replan undo. Your calendar app needs the new calendar.ics: ./study calendar --open`);
		}
	},
	calendar: {
		usage: '[--open]',
		about: 'Write calendar.ics. With --open, import it into Apple Calendar',
		options: { open: { type: 'boolean' } },
		async run({ values, campus }) {
			const { path, changed, events } = await saveCalendar(await campus());
			say(`${events} events in ${path}${changed ? '' : ' (no change)'}`);
			if (values['open']) {
				await promisify(execFile)('open', ['-a', 'Calendar', path]);
				say('Choose the calendar named Study in the window that opens, and no other');
			}
		}
	},
	remind: {
		usage: '[--print | --test]',
		about: 'Show a notification if something is due. Silent otherwise, and always on Sundays. With --test, show a sample now',
		options: { print: { type: 'boolean' }, test: { type: 'boolean' } },
		async run({ values, campus, config }) {
			if (values['test']) {
				await notify('This is how a reminder looks');
				say('Sent. If nothing showed up, look for Script Editor in System Settings, Notifications, because macOS usually lists it under that name. A Focus hides it too');
				return;
			}
			await needServer(config);
			const text = await currentReminder(await campus({ timeoutMs: 3_000 }));
			if (values['print']) say(text ?? 'Nothing is due now, so no notification');
			else if (text) await notify(text);
		}
	},
	jobs: {
		usage: '[on | off | run remind | run backup]',
		about: 'Reminders and the daily backup in the background, also when Claude Code is closed',
		options: { yes: { type: 'boolean' } },
		async run({ args, values, config }) {
			const [action, name] = args;
			if (action === 'run') {
				await runNow(need(name, 'The job'));
				say(`Started ${name}. If something went wrong, it is in data/jobs.log`);
				return;
			}
			if (action === 'off') await switchOff();
			else if (action === 'on') {
				say('This adds two files to ~/Library/LaunchAgents. Remove them any time with: ./study jobs off');
				if (values['yes'] !== true && !(await confirmed('Switch the jobs on?'))) {
					say('Nothing was changed. Run it again with --yes to switch them on');
					return;
				}
				await switchOn(config);
			} else if (action) throw new UserError('Use: ./study jobs on, off or run');
			say(...(await jobStates()).map(({ about, on }) => `${on ? 'on ' : 'off'}  ${about}`));
		}
	},
	work: {
		usage: '',
		about: 'All quizzes, labs, exams and assignments of this term',
		async run({ campus, config }) {
			const open = await campus();
			const view = await todayView(open);
			say(...(await listWork(open, view.term?.term ?? 0)).map((item) => `${workLine(item, config.timeZone)}  ${item.work.title}`));
		}
	},
	publish: {
		usage: '<file in grading/sealed> [--retake-at "2027-03-29 20:30"]',
		about: 'Check a sealed test and store its questions and answers apart. Never prints an answer',
		options: { 'retake-at': { type: 'string' } },
		async run({ args, values, campus, config }) {
			const file = resolve(need(args[0], 'The file'));
			const [date = '', time = ''] = flag(values['retake-at'])?.split(/[ T]/) ?? [];
			if (values['retake-at'] && (!isLocalDate(date) || !isClockTime(time))) throw new UserError('Use a date like "2027-03-29 20:30"');
			const open = await campus();
			const work = await publish(open, await readJson(file), date ? toInstant(date, time, config.timeZone) : null);
			const key = await open.store.keys.get(work.id);
			const kinds = [...Map.groupBy(work.items, ({ kind }) => kind)].map(([kind, items]) => `${items.length} ${kind}`);
			say(`${work.title} is ready: ${work.items.length} questions (${kinds.join(', ')}), ${work.maxPoints} points, ${scriptShare(work.items)}% checked by a script${work.timeLimitMin ? `, ${work.timeLimitMin} minutes` : ''}`, `SHA-256 of the key: ${key?.sha256}`);
		}
	},
	start: {
		usage: '<id>',
		about: 'Start a quiz, lab or assignment',
		async run({ args, campus, config }) {
			const attempt = await startWork(await campus(), need(args[0], 'The ID'));
			say(`Started${attempt.closesAt ? `. It closes at ${clockTime(attempt.closesAt, config.timeZone)}` : ''}`);
		}
	},
	hint: {
		usage: '<lab> [--show task]',
		about: 'Record a hint, or that a full answer was shown. In graded labs both cost points',
		options: { show: { type: 'string' } },
		async run({ args, values, campus }) {
			const attempt = await noteHelp(await campus(), need(args[0], 'The lab'), flag(values['show']));
			say(`Hints so far: ${attempt.hints}. Shown answers: ${attempt.shown.length === 0 ? 'none' : attempt.shown.join(', ')}`);
		}
	},
	check: {
		usage: '<lab>',
		about: "Run a lab's check on this Mac and record the result",
		async run({ args, campus }) {
			const open = await campus();
			const { work } = await getWork(open, need(args[0], 'The lab'));
			const result = await runCheck(open, work);
			say(...result.lines.map(({ ok, name }) => `${ok ? 'PASS' : 'FAIL'}  ${name}`), result.problem ?? `${result.lines.filter(({ ok }) => ok).length} of ${result.lines.length} passed`);
		}
	},
	submit: {
		usage: '<id> [--file answer.md | --answers answers.json]',
		about: 'Hand in my work. It locks with a timestamp',
		options: { file: { type: 'string' }, answers: { type: 'string' } },
		async run({ args, values, campus, config }) {
			const id = need(args[0], 'The ID');
			const open = await campus();
			const before = await getWork(open, id);
			if (before.state !== 'running') await startWork(open, id);
			const { work, attempt } = await getWork(open, id);
			const answers: Record<string, string> = {};
			const file = flag(values['file']);
			if (file) {
				const questions = work.items.filter((item) => item.kind === 'open');
				if (questions.length !== 1) throw new UserError(`${work.title} has ${questions.length} open questions. Use --answers with a JSON file, or answer them in the web app`);
				answers[questions[0]?.id ?? ''] = await readFile(resolve(file), 'utf8');
			}
			if (flag(values['answers'])) Object.assign(answers, await readJson(resolve(flag(values['answers']) ?? '')));
			for (const [itemId, answer] of Object.entries(answers)) await saveAnswer(open, attempt?.id ?? '', itemId, String(answer));
			const result = await submitWork(open, id);
			say(`Handed in ${work.title} at ${showTime(result.attempt.submittedAt ?? open.now(), config.timeZone)}`);
			if (result.check) say(...result.check.lines.map(({ ok, name }) => `${ok ? 'PASS' : 'FAIL'}  ${name}`));
			say(...(result.waiting > 0 ? [`${result.waiting} open ${result.waiting === 1 ? 'answer waits' : 'answers wait'} for grading in /inbox`] : await gradeLines(open, id)));
		}
	},
	packet: {
		usage: '<id>',
		about: 'Write the file for the graders: the open questions, their rubric and my answers, and nothing else',
		async run({ args, campus, config }) {
			const id = need(args[0], 'The ID');
			const { text, questions } = await gradingPacket(await campus(), id);
			const path = join(config.courseDir, 'grading/sealed/packets', `${id}.md`);
			await mkdir(dirname(path), { recursive: true });
			await writeWhole(path, text);
			say(`${questions} open ${questions === 1 ? 'answer' : 'answers'} in ${path}`, 'Give this file, and nothing else, to two graders');
		}
	},
	score: {
		usage: '<id> --graders a.json,b.json[,c.json] [--appeal "why"] [--override q1=2:reason] | [--compare]',
		about: "Add up the graders' points, apply penalties, update the grade. With --compare, save nothing",
		options: { graders: { type: 'string' }, appeal: { type: 'string' }, override: { type: 'string', multiple: true }, compare: { type: 'boolean' } },
		async run({ args, values, campus }) {
			const files = flag(values['graders'])?.split(',') ?? [];
			const sheets = (await Promise.all(files.map((file) => readJson(resolve(file))))) as GraderSheet[];
			const overrides = Object.fromEntries(
				((values['override'] as string[] | undefined) ?? []).map((text) => {
					const match = /^([a-z0-9-]+)=(\d+(?:\.5)?):(.+)$/.exec(text);
					if (!match) throw new UserError('Use --override q1=2:reason');
					return [match[1] ?? '', { points: Number(match[2]), why: match[3] ?? '' }];
				})
			);
			const open = await campus();
			const id = need(args[0], 'The ID');
			const compare = values['compare'] === true;
			const result = await scoreWork(open, id, { sheets, appeal: flag(values['appeal']), overrides, compare });
			say(`Graders' totals: ${result.totals.map(showHundredths).join(', ') || 'none needed'}`);
			if (result.needsThird) say('They are more than 10 points apart. Get a third grader and pass all three files');
			else if (compare && result.grade) {
				const { grade: before } = await getWork(open, id);
				const change = result.grade.score - (before?.score ?? 0);
				say(`Fresh graders: ${showHundredths(result.grade.score)}. The grade that counts: ${showHundredths(before?.score ?? 0)}. Difference: ${change < 0 ? '-' : '+'}${showHundredths(Math.abs(change))}. Nothing was saved`);
			} else say(...(await gradeLines(open, id)));
		}
	},
	appeal: {
		usage: '<id> --text "..."',
		about: 'Challenge a grade with evidence',
		options: { text: { type: 'string' } },
		async run({ args, values, campus }) {
			await appealGrade(await campus(), need(args[0], 'The ID'), flag(values['text']) ?? '');
			say('Your appeal is in the inbox');
		}
	},
	report: {
		usage: '',
		about: 'Report card of this term',
		async run({ campus }) {
			const open = await campus();
			const { term } = await todayView(open);
			if (!term) throw new UserError('No term is planned yet');
			const card = await reportCard(open, term);
			for (const { subject, result, attendance, works, zeros } of card.subjects) {
				say(`${subject.name} (${subject.units} ${subject.units === 1 ? 'unit' : 'units'}): ${result.total === null ? 'no grades yet' : showHundredths(result.total)}${result.grade === null ? '' : `, grade ${showHundredths(result.grade)}${result.passed ? '' : ', failed'}`}`);
				say(...result.parts.map((part) => `  ${part.part.padEnd(11)} ${String(part.weight).padStart(2)}%  ${part.average === null ? '-' : showHundredths(part.average)}  (${part.counted} of ${part.planned})`));
				say(`  attended ${attendance.attended}, absent ${attendance.absent}, moved ${attendance.moved}`);
				for (const { work, grade } of works) for (const { points, reason } of grade?.deductions ?? []) say(`  -${showHundredths(points)}  ${work.title}: ${reason}`);
				for (const { work } of zeros) say(`  0.00  ${work.title}: not handed in`);
			}
			say(`Average so far: ${card.average === null ? 'no grades yet' : showHundredths(card.average)}`);
			if (card.standing?.average) say(`General average: ${showHundredths(card.standing.average)}${card.standing.stopNewMaterial ? '. Two subjects failed: no new material until they are fixed' : card.standing.lightenNextTerm ? '. Worse than 2.50, so the next term gets lighter' : ''}`);
		}
	},
	inbox: {
		usage: '[done <id> --answer "..."]',
		about: 'What the web app has sent to the professor',
		options: { answer: { type: 'string' } },
		async run({ args, values, campus, config }) {
			const open = await campus();
			if (args[0] === 'done') {
				say(`Closed: ${(await closeInbox(open, need(args[1], 'The ID'), flag(values['answer']) ?? '')).title}`);
				return;
			}
			const items = await openInbox(open);
			if (items.length === 0) say('The inbox is empty');
			for (const item of items) say(`${item.id.slice(0, 8)}  ${item.kind}  ${showTime(item.at, config.timeZone)}  ${item.title}`, ...item.text.split('\n').map((line) => `          ${line}`));
		}
	},
	export: {
		usage: '',
		about: 'Write readable copies for git: study-export.json with my progress, and one file for each grade in grading/results',
		async run({ campus, config }) {
			const open = await campus();
			const path = join(config.courseDir, 'study-export.json');
			say(`${path}${(await writeWhole(path, await exportProgress(open))) ? '' : ' (no change)'}`);
			const files = [...(await resultFiles(open))];
			const folder = join(config.courseDir, 'grading/results');
			let written = 0;
			for (const [name, text] of files) {
				await mkdir(dirname(join(folder, name)), { recursive: true });
				if (await writeWhole(join(folder, name), text)) written += 1;
			}
			if (files.length > 0) say(`${folder}: ${files.length} ${files.length === 1 ? 'grade' : 'grades'}, ${written} new or changed`);
		}
	},
	backup: {
		usage: '',
		about: 'Copy the database, restore the copy next to it, and compare every collection',
		async run({ campus, config }) {
			await needServer(config);
			say(...backupLines(await backup(config, (await campus()).db)));
		}
	},
	restore: {
		usage: '[file] [--replace]',
		about: 'Test a backup and compare it with my data. With --replace, put it back',
		options: { replace: { type: 'boolean' }, yes: { type: 'boolean' } },
		async run({ args, values, campus, config }) {
			const file = args[0] ? resolve(args[0]) : await newestBackup(config);
			if (!file) throw new UserError('There is no backup yet');
			const { db } = await campus({ mayBeEmpty: true, anyVersion: true });
			const empty = await isEmpty(db);
			const { print, changes } = await checkBackup(config, db, file);
			say(`${basename(file)} can be restored: ${totalDocuments(print)} documents in ${Object.keys(print).length} collections`, ...(empty ? ['The database is empty now'] : changes.length === 0 ? ['It has the same data as now'] : ['Compared with now, in the backup:', ...changes.map((line) => `  ${line}`)]));
			if (values['replace'] !== true) return;
			if (values['yes'] !== true && !(await confirmed(empty ? 'Put this backup into the empty database?' : 'Replace the data you have now with this backup? What you have now is backed up first.'))) {
				say('Nothing was changed');
				return;
			}
			const { safety } = await restoreLive(config, db, file);
			say(`Restored.${safety ? ` The data from before is in ${basename(safety.file)}` : ''}`);
		}
	},
	move: {
		usage: '--to <address> [--db name]',
		about: 'Copy everything to another MongoDB server, prove that nothing was lost, then switch',
		options: { to: { type: 'string' }, db: { type: 'string' } },
		async run({ values, campus, config }) {
			if (await isWebRunning(config)) throw new UserError('Close the web app first, so nothing changes during the move');
			const name = flag(values['db']);
			const result = await moveDatabase(config, (await campus()).db, { uri: need(flag(values['to']), 'The address'), ...(name ? { dbName: name } : {}) });
			say(...backupLines(result.backup), `Moved from ${result.from} to ${result.to}. Every collection matched`, 'The old database stays as a read-only copy');
		}
	},
	migrate: {
		usage: '',
		about: 'Update the data to the version the app needs. Makes a backup first',
		async run({ config }) {
			const { db, close } = await openDatabase(config, { anyVersion: true });
			try {
				say(...backupLines(await backup(config, db)));
				const done = await migrate(db);
				say(done.length === 0 ? 'The data is up to date' : `Done: ${done.join(', ')}`);
			} finally {
				await close();
			}
		}
	},
	setup: {
		usage: '',
		about: 'Create a new empty database on purpose, with the topics and placement results',
		async run({ config }) {
			const client = await connect(config.mongoUri);
			try {
				const db = client.db(config.dbName);
				if (!(await isEmpty(db))) throw new UserError(`"${config.dbName}" at ${showAddress(config.mongoUri)} already holds data, so nothing was created`);
				const curriculum = await readCurriculum(join(config.courseDir, 'curriculum.json'));
				await migrate(db);
				const campus: Campus = { store: createStore(client, db), config, now: () => new Date() };
				const { total } = await saveTopics(campus, curriculum);
				const placements = await readPlacements(config);
				await savePlacements(campus, placements.results, placements.levels);
				say(`Created "${config.dbName}" at ${showAddress(config.mongoUri)}, version ${SCHEMA_VERSION}`, `${total} topics and ${placements.results.length} placement results`, 'Next: ./study schedule 1');
			} finally {
				await client.close();
			}
		}
	},
	'hash-password': {
		usage: '',
		about: 'Make the login password hash for cloud mode',
		async run() {
			process.stdout.write(`${await hashPassword(await askHidden('Password (at least 14 characters): '))}\n`);
		}
	},
	db: {
		usage: 'start | stop | status',
		about: 'The study database on this Mac',
		async run({ args, config }) {
			const action = args[0] ?? 'status';
			if (action === 'start') say(await startServer(config));
			else if (action === 'stop') say(await stopServer(config));
			else if (action === 'status') say(await serverState(config));
			else throw new UserError('Use: ./study db start, stop or status');
		}
	},
	web: {
		usage: '[--open] | stop',
		about: 'Start the web app here until Ctrl+C. With --open, it runs in the background and shows in the browser',
		options: { open: { type: 'boolean' } },
		async run({ args, values, config }) {
			const address = `http://localhost:${config.port}`;
			if (args[0] === 'stop') {
				say((await stopWeb(config)) ? 'The web app is stopped' : 'The web app was not running');
				return;
			}
			if (args.length > 0) throw new UserError('Use: ./study web, web --open or web stop');
			if (await isWebRunning(config)) say(`The web app is already running: ${address}`);
			else if (values['open']) {
				await startInBackground(config);
				say(`The web app is running: ${address}`, 'It keeps running when you close this window. Stop it with: ./study web stop');
			} else {
				if (config.mode === 'local' && isOnThisMac(config)) say(await startServer(config));
				const { startWeb } = await import('./web/server.ts');
				await startWeb(config, () => say(`The web app is ready. Stop it with Ctrl+C: ${address}`));
				return;
			}
			if (values['open']) await promisify(execFile)('open', [address]);
		}
	},
	snapshot: {
		usage: '<file>',
		about: 'A tested copy in a file I name, outside the 14-day clean-up',
		async run({ args, campus, config }) {
			const file = resolve(need(args[0], 'The file'));
			if (existsSync(file)) throw new UserError(`${file} already exists`);
			await mkdir(dirname(file), { recursive: true });
			say(`Saved and tested: ${totalDocuments(await dumpTested(config, (await campus()).db, file))} documents in ${file}`);
		}
	}
};

/** Another program can use the same port, so the answer has to come from this app. */
async function isWebRunning(config: Config): Promise<boolean> {
	try {
		const response = await fetch(`http://127.0.0.1:${config.port}/healthz`, { signal: AbortSignal.timeout(5_000) });
		return ((await response.json()) as { success?: boolean }).success !== undefined;
	} catch {
		return false;
	}
}

const WEB_COMMAND = [join(CAMPUS_DIR, 'study.ts'), 'web'];

/** Starts the app in a session of its own, so it stays when the terminal or a Claude Code session closes. */
async function startInBackground(config: Config): Promise<void> {
	const logFile = join(config.courseDir, 'data/web.log');
	const out = openSync(logFile, 'a');
	const child = spawn(process.execPath, WEB_COMMAND, { detached: true, stdio: ['ignore', out, out] });
	child.unref();
	for (let tries = 0; tries < 60 && child.exitCode === null; tries++) {
		await new Promise((done) => setTimeout(done, 250));
		if (await isWebRunning(config)) return;
	}
	const last = (await readFile(logFile, 'utf8')).trim().split('\n').at(-1) ?? '';
	throw new UserError(`The web app did not start. The last line in data/web.log:\n${last.slice(0, 500)}`);
}

/** Only ever stops this app, never another program on the same port. */
async function stopWeb(config: Config): Promise<boolean> {
	const { stdout } = await promisify(execFile)('ps', ['-axo', 'pid=,command=']);
	// The end has to match too, or "web stop" would find itself
	const pids = stdout.split('\n').filter((line) => line.trimEnd().endsWith(WEB_COMMAND.join(' '))).map((line) => Number.parseInt(line, 10));
	for (const pid of pids) process.kill(pid, 'SIGTERM');
	for (let tries = 0; tries < 40 && (await isWebRunning(config)); tries++) await new Promise((done) => setTimeout(done, 250));
	return pids.length > 0;
}

async function readPlacements(config: Config): Promise<{ results: Placement[]; levels: { topic: string; level: number; evidence: string }[] }> {
	const folder = join(config.courseDir, 'grading/results/placement');
	const names = existsSync(folder) ? (await readdir(folder)).filter((name) => name.endsWith('.json')) : [];
	const results: Placement[] = [];
	for (const name of names.filter((file) => file !== 'levels.json')) {
		const data = (await readJson(join(folder, name))) as { track: number; name: string; startedOn: string; result: { score: string; startAt: string } };
		results.push({ id: basename(name, '.json'), track: data.track, name: data.name, takenOn: data.startedOn, score: data.result.score, startAt: data.result.startAt, data: data as unknown as Record<string, unknown> });
	}
	const levels = names.includes('levels.json') ? ((await readJson(join(folder, 'levels.json'))) as { topic: string; level: number; evidence: string }[]) : [];
	return { results, levels };
}

/** Reads a password without showing it. Works with a pipe too. */
async function askHidden(question: string): Promise<string> {
	if (!process.stdin.isTTY) {
		let text = '';
		for await (const chunk of process.stdin.setEncoding('utf8')) text += String(chunk);
		return text.trim();
	}
	process.stderr.write(question);
	process.stdin.setRawMode(true);
	try {
		let text = '';
		for await (const chunk of process.stdin.setEncoding('utf8')) {
			for (const char of String(chunk)) {
				if (char === '\r' || char === '\n') return text;
				if (char === '\u0003') throw new UserError('Stopped');
				text = char === '\u007f' ? text.slice(0, -1) : text + char;
			}
		}
		return text;
	} finally {
		process.stdin.setRawMode(false);
		process.stderr.write('\n');
	}
}

function help(): string[] {
	return ['Usage: ./study <command>', '', ...Object.entries(commands).map(([name, { about, usage }]) => `  ${name.padEnd(14)} ${about}${usage ? `\n${' '.repeat(17)}${name} ${usage}` : ''}`), '', '  node           Run a file with Node 26: ./study node file.ts', '  test           Run the tests', '  typecheck      Check the types of the app, of one file, or of a lab with its own tsconfig.json: ./study typecheck [file.ts | -p folder]'];
}

export async function main(argv: string[]): Promise<number> {
	const [name = 'help', ...rest] = argv;
	const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
	if (!command) {
		say(...help());
		return name === 'help' || name === '--help' ? 0 : 1;
	}
	let opened: Database | null = null;
	try {
		const config = loadConfig();
		const { values, positionals } = parseArgs({ args: rest, options: command.options ?? {}, allowPositionals: true });
		await command.run({
			args: positionals,
			values: values as Values,
			config,
			async campus(options = {}) {
				opened = await openDatabase(config, options);
				return { ...opened, config, now: () => new Date() };
			}
		});
		return 0;
	} catch (error) {
		const mine = error instanceof UserError || error instanceof RuleError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
		process.stderr.write(mine ? `${(error as Error).message}\n` : `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
		return 1;
	} finally {
		await (opened as Database | null)?.close();
	}
}
