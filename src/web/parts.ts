// Small pieces of markup that several pages share.
import type { Assessment, CheckRun } from '../db/types.ts';
import type { Attendance } from '../rules/attendance.ts';
import { showHundredths, type Score } from '../rules/grades.ts';
import type { BusyReason, CourseEvent, EventKind } from '../rules/schedule.ts';
import { clockTime, showTime } from '../rules/time.ts';
import type { WorkView } from '../services/work.ts';
import { html, type Html } from './html.ts';

export const KINDS: Readonly<Record<EventKind, string>> = { class: 'Class', quiz: 'Quiz', lab: 'Lab', deadline: 'Due', exam: 'Exam', cards: 'Cards' };
export const STATES: Readonly<Record<Attendance, string>> = { planned: '', attended: 'Attended', excused: 'Excused', dropped: 'Dropped', missed: 'Missed', absent: 'Absent' };
export const REASONS: Readonly<Record<BusyReason, string>> = { overtime: 'Overtime', travel: 'Travel', illness: 'Illness', family: 'Family', other: 'Other' };

export const count = (number: number, one: string, many = `${one}s`): string => `${number} ${number === 1 ? one : many}`;
export const kindTag = (kind: EventKind, extra = ''): Html => html`<span class="kind kind-${kind}">${KINDS[kind]}${extra && html`<span class="extra"> ${extra}</span>`}</span>`;
export const stateTag = (state: Attendance): Html | false => state !== 'planned' && html`<span class="state state-${state}"><span class="word">${STATES[state]}</span></span>`;

/** The calendar says "Due" already, so the title doesn't have to. */
export const eventTitle = (event: Pick<CourseEvent, 'title' | 'kind'>): string => (event.kind === 'deadline' ? event.title.replace(/^Due: /, '') : event.title);
/** A side subject has its quiz inside the class. */
export const eventKind = (event: CourseEvent): Html => kindTag(event.kind, event.kind === 'class' && event.workIds.length > 0 ? 'with quiz' : '');
export const eventHours = (event: CourseEvent, timeZone: string): string =>
	event.kind === 'deadline' ? clockTime(event.startsAt, timeZone) : `${clockTime(event.startsAt, timeZone)} to ${clockTime(event.endsAt, timeZone)}`;

export const isTest = (work: Pick<Assessment, 'kind'>): boolean => work.kind === 'quiz' || work.kind === 'exam';
export const workPath = (work: Pick<Assessment, 'id' | 'kind'>): string => `${isTest(work) ? '/quizzes' : '/labs'}/${work.id}`;

/** What I need to know about a piece of work in one line. */
export function workStatus({ state, window, grade, work }: WorkView, timeZone: string): Html {
	switch (state) {
		case 'planned':
			return html`<span class="muted">No questions yet</span>`;
		case 'locked':
			return html`<span class="muted">Opens ${window.opensAt && showTime(window.opensAt, timeZone)}</span>`;
		case 'open':
			return html`<span class="state state-open">Open</span>`;
		case 'late':
			return html`<span class="state state-missed">Late</span>`;
		case 'running':
			return html`<span class="state state-open">Started</span>`;
		case 'submitted':
			return html`<span class="state">Waiting for a grade</span>`;
		case 'graded':
			return grade ? html`<strong class="number">${score(grade.score)}</strong>` : html`<span class="state state-attended">${work.practice ? 'Done' : 'Graded'}</span>`;
		case 'missed':
			return html`<span class="state state-absent">Missed, 0.00</span>`;
	}
}

export const score = (value: Score | null): string => (value === null ? '–' : showHundredths(value));

/** Opens a Claude Code tab in VS Code with the command typed in. I still press Enter myself. */
export const claudeButton = (command: string, label = 'Start in Claude Code'): Html =>
	html`<a class="button" href="vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(command)}">${label}</a> <button type="button" class="quiet" data-copy="${command}">Copy ${command}</button>`;

export const checkResult = (check: CheckRun, timeZone: string): Html =>
	html`<p class="muted">
			${check.problem ?? `${check.lines.filter(({ ok }) => ok).length} of ${check.lines.length} passed`}, ${showTime(check.at, timeZone)}
		</p>
		<ul class="checks">
			${check.lines.map(({ ok, name }) => html`<li class="${ok ? 'pass' : 'fail'}"><strong>${ok ? 'Pass' : 'Fail'}</strong> ${name}</li>`)}
		</ul>`;
