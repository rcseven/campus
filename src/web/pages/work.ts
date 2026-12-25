import type { Attempt } from '../../db/types.ts';
import { LAST_LATE_DAY, PASS, showHundredths } from '../../rules/grades.ts';
import { LEVELS } from '../../rules/levels.ts';
import { howRead, type Item } from '../../rules/scoring.ts';
import { showDay, showTime } from '../../rules/time.ts';
import { currentTerm, type Campus } from '../../services/campus.ts';
import { lastCheck } from '../../services/checks.ts';
import { closeExpired, getWork, listWork, reviewWork, topicsOf, type ReviewItem, type WorkView } from '../../services/work.ts';
import { html, type Html } from '../html.ts';
import { goTo, page, type Reply, type Visit } from '../http.ts';
import { layout } from '../layout.ts';
import { inline, markdown } from '../markdown.ts';
import { checkResult, claudeButton, count, isTest, score, workPath, workStatus } from '../parts.ts';

const SECTIONS = {
	tests: { path: '/quizzes', title: 'Quizzes and exams', lead: 'Timed on the server and saved as you type.', empty: 'quizzes or exams' },
	tasks: { path: '/labs', title: 'Labs and assignments', lead: 'You do the work in your terminal or editor, and hand it in here.', empty: 'labs or assignments' }
} as const;
type Section = keyof typeof SECTIONS;

const NOW = ['open', 'late', 'running'];
const DONE = ['submitted', 'graded', 'missed'];

function workList(title: string, views: readonly WorkView[], timeZone: string): Html | false {
	return (
		views.length > 0 &&
		html`<section>
			<h2>${title}</h2>
			<ul class="rows dated">
				${views.map((view) => html`<li><a href="${workPath(view.work)}">${view.work.title}</a><span>${view.event && showTime(view.event.startsAt, timeZone)}</span><span>${workStatus(view, timeZone)}</span></li>`)}
			</ul>
		</section>`
	);
}

async function workListPage(campus: Campus, section: Section): Promise<Reply> {
	const { path, title, lead, empty } = SECTIONS[section];
	const { timeZone } = campus.config;
	const { problems } = await closeExpired(campus);
	const term = await currentTerm(campus);
	const all = (await listWork(campus, term?.term ?? 0)).filter(({ work }) => isTest(work) === (section === 'tests'));
	const graded = all.filter(({ work }) => !work.practice);
	return page(
		layout({
			title,
			path,
			main: html`<header class="page-head">
					<h1>${title}</h1>
					<p class="lead">${all.length === 0 ? `No ${empty} are planned yet.` : lead}</p>
				</header>
				${problems.map((problem) => html`<p class="notice bad">${problem}</p>`)}
				${workList('Open now', graded.filter(({ state }) => NOW.includes(state)), timeZone)}
				${workList('Practice', all.filter(({ work }) => work.practice), timeZone)}
				${workList('Coming up', graded.filter(({ state }) => !NOW.includes(state) && !DONE.includes(state)), timeZone)}
				${workList('Past', graded.filter(({ state }) => DONE.includes(state)).toReversed(), timeZone)}`
		})
	);
}

/** Every lost point with its rubric line and the words that missed it. */
export function lostPoints({ grade, work }: WorkView): Html | false {
	if (!grade) return false;
	const lost = grade.items.flatMap((item) => item.lost.map((entry) => ({ ...entry, number: work.items.findIndex(({ id }) => id === item.itemId) + 1 })));
	return html`${lost.length === 0 && grade.deductions.length === 0 && html`<p>No points lost.</p>`}
		<ul class="lost">
			${lost.map((entry) => html`<li><strong>−${entry.points}</strong> Question ${entry.number}: ${inline(entry.rule)}<blockquote>${entry.quote}</blockquote></li>`)}
			${grade.deductions.map(({ points, reason }) => html`<li><strong>−${showHundredths(points)}%</strong> ${reason}</li>`)}
		</ul>
		${grade.history.map((entry) => html`<p class="muted">Before the appeal: ${score(entry.score)}. ${entry.why}</p>`)}`;
}

function answerField(item: Item, answer: string): Html {
	switch (item.kind) {
		case 'choice':
			return html`<fieldset>
				<legend class="hidden">Your answer</legend>
				${item.choices.map((choice) => html`<label class="choice"><input type="radio" name="${item.id}" value="${choice}" ${choice === answer && html`checked`} /><span>${inline(choice)}</span></label>`)}
			</fieldset>`;
		case 'number':
			return html`<label for="a-${item.id}">Your answer, as a number</label><input id="a-${item.id}" name="${item.id}" inputmode="decimal" autocomplete="off" aria-describedby="s-${item.id}" value="${answer}" />`;
		case 'exact':
			return html`<label for="a-${item.id}">Your answer, exactly</label>
				<p class="hint" id="h-${item.id}">Only the answer itself: no quotes around it and no numbering. Capital letters, commas and line breaks make no difference.</p>
				<textarea id="a-${item.id}" class="code" name="${item.id}" rows="2" spellcheck="false" autocapitalize="off" aria-describedby="h-${item.id}">${answer}</textarea>`;
		case 'open':
			return html`<label for="a-${item.id}">Your answer</label><textarea id="a-${item.id}" name="${item.id}" rows="7">${answer}</textarea>`;
		case 'check':
			return html`<p class="hint">The check tests this one. There is nothing to type here.</p>`;
	}
}

const HALVES = { written: 'Written', handson: 'Hands-on' };

const questionText = (item: Item, index: number, right: Html | string): Html => html`<header>
		<h2>${item.kind === 'check' ? 'Task' : 'Question'} ${index + 1}</h2>
		<p class="muted">${item.half && `${HALVES[item.half]}, `}${right}</p>
	</header>
	${markdown(item.prompt)} ${item.code !== null && html`<pre><code>${item.code}</code></pre>`}`;

function question(item: Item, index: number, attempt: Attempt): Html {
	const answer = attempt.answers[item.id] ?? '';
	const read = howRead(item, answer);
	return html`<section class="question" id="${item.id}" data-item="${item.id}" data-kind="${item.kind}">
		${questionText(item, index, count(item.points, 'point'))} ${answerField(item, answer)}
		<p class="save-state ${read?.isNumber === false && 'bad'}" id="s-${item.id}" data-saved>${answer && `Saved${read ? `, ${read.text}` : ''}`}</p>
	</section>`;
}

/** Which rules hold before I press start. A test can't be paused, so I read them first. */
function rules({ work, state, window }: WorkView, timeZone: string): Html {
	const list = [
		work.timeLimitMin !== null && `You have ${work.timeLimitMin} minutes. The clock runs on the server and keeps running if you close this page.`,
		`${count(work.items.length, isTest(work) ? 'question' : 'task')}, ${count(work.maxPoints, 'point')}. No answer means no points.`,
		isTest(work) && !work.practice && 'No notes, no internet and no AI tools. No hints.',
		work.kind === 'lab' && !work.practice && 'You can ask for hints in Claude Code. Each one costs 5 points, and "show me" gives zero for that task.',
		work.practice && 'You can do it again as often as you like.',
		window.dueAt && `Due ${showTime(window.dueAt, timeZone)}. Each day late costs 10 points${work.kind === 'exam' ? ', and an exam closes at that time' : `, and after ${LAST_LATE_DAY} days it scores zero`}.`
	];
	return html`<h2>Before you start</h2>
		${state === 'late' && html`<p class="notice warn">This is late, so it loses points.</p>`}
		<ul class="rules">${list.map((line) => line && html`<li>${line}</li>`)}</ul>`;
}

const startForm = (view: WorkView, label: string): Html => html`<form data-post="/api/work/${view.work.id}/start"><button class="button">${label}</button></form>`;

function beforeStart(view: WorkView, now: Date, timeZone: string): Html {
	const { work, state, window } = view;
	switch (state) {
		case 'planned':
			return html`${
				window.dueAt && window.dueAt < now
					? html`<p>The questions are missing, and the day has passed. That costs you nothing. You get a week from the day they are there.</p>`
					: html`<p>There are no questions yet. They are written just before the date, from what you have learned by then${window.dueAt && `: ${showTime(window.dueAt, timeZone)}`}.</p>`
			}
				${work.subject === 'interview' && work.kind === 'lab' && html`<p>A mock interview happens in Claude Code. ${claudeButton('/mock')}</p>`}`;
		case 'locked':
			return html`${rules(view, timeZone)}<p class="notice">Opens ${window.opensAt && showTime(window.opensAt, timeZone)}.</p>`;
		case 'missed':
			return html`<p class="notice bad">This closed on ${window.closesAt && showTime(window.closesAt, timeZone)} and counts as zero.</p>`;
		default:
			return html`${markdown(work.instructions)} ${rules(view, timeZone)} ${startForm(view, `Start${work.timeLimitMin === null ? '' : ` the ${work.timeLimitMin} minutes`}`)}`;
	}
}

/** The button for the lab check. In cloud mode the lab is on my Mac, so I run the command there. */
async function checkBox(campus: Campus, { work }: WorkView): Promise<Html | false> {
	if (!work.folder) return false;
	const last = await lastCheck(campus, work.id);
	return html`<section class="check-box" aria-labelledby="check">
		<h2 id="check">Check your work</h2>
		<p>Your files are in <code>labs/${work.folder}</code>. The check tests the result, not how you got there.</p>
		${campus.config.mode === 'local' ? html`<p><button type="button" id="run-check">Run the check</button></p>` : html`<p>On your Mac, run <code>./study check ${work.id}</code></p>`}
		<div id="check-result" role="status">${last && checkResult(last, campus.config.timeZone)}</div>
	</section>`;
}

async function runningPage(campus: Campus, view: WorkView, attempt: Attempt): Promise<Html> {
	const { work } = view;
	const typed = work.items.filter((item) => item.kind !== 'check');
	return html`${markdown(work.instructions)} ${await checkBox(campus, view)}
		<form id="work" data-work="${work.id}" data-attempt="${attempt.id}" data-now="${campus.now().toISOString()}" data-closes="${attempt.closesAt?.toISOString()}" autocomplete="off">
			${work.items.map((item, index) => question(item, index, attempt))}
			<div class="work-bar">
				${attempt.closesAt && html`<p><strong id="time-left" class="number" role="timer">–</strong> <span class="muted">left</span></p>`}
				<p id="progress" data-all="${typed.length}">${typed.length > 0 && `${typed.filter((item) => attempt.answers[item.id]).length} of ${typed.length} answered`}</p>
				<p id="save-state" class="is-loading" role="status">Not saving yet</p>
				<button type="button" class="button" id="hand-in">Hand in</button>
			</div>
		</form>
		<dialog id="sure" aria-labelledby="sure-title">
			<h2 id="sure-title">Hand in now?</h2>
			<p id="sure-text"></p>
			<p>You can't change anything after this.</p>
			<p class="actions"><button type="button" class="button" id="yes">Hand in</button> <button type="button" class="quiet" id="no">Keep working</button></p>
		</dialog>`;
}

/** A choice is text that I wrote, with formatting. Everything I typed myself stays exactly as it is. */
function answerText(item: Item, text: string, extra = ''): Html {
	if (text.trim() === '') return html`<p class="muted">No answer</p>`;
	return html`<pre class="answer ${item.kind === 'choice' && 'plain'} ${extra}">${item.kind === 'choice' ? inline(text) : text}</pre>`;
}

function reviewedItem(item: Item, index: number, review: ReviewItem | undefined): Html {
	const points = review?.score;
	const got = points ? html`<strong>${points.points}</strong> of ${count(points.max, 'point')}` : `${count(item.points, 'point')}, waits for a grade`;
	return html`<section class="question">
		${questionText(item, index, html`${got}`)}
		${item.kind !== 'check' && html`<h3>Your answer</h3>${answerText(item, review?.answer ?? '')}`}
		${review && review.right.length > 0 && points && points.points < points.max && html`<h3>Right answer</h3>${answerText(item, review.right.join('\nor\n'), 'good')}`}
		${points && points.lost.length > 0 && html`<ul class="lost">${points.lost.map((entry) => html`<li><strong>−${entry.points}</strong> ${inline(entry.rule)}${item.kind === 'open' && html`<blockquote>${entry.quote}</blockquote>`}</li>`)}</ul>`}
		${review?.why && html`<h3>Why</h3>${markdown(review.why)}`}
	</section>`;
}

const appealForm = ({ work }: WorkView): Html => html`<section aria-labelledby="appeal">
	<h2 id="appeal">Appeal this grade</h2>
	<form data-post="/api/work/${work.id}/appeal">
		<label for="evidence">Which point is wrong, and what is your evidence?</label>
		<textarea id="evidence" name="text" rows="4" minlength="20" maxlength="5000" required></textarea>
		<p class="hint">Fresh graders look at it again. The score can go up or down.</p>
		<button>Send the appeal</button>
	</form>
</section>`;

/** A lab is also the evidence for the level of its topics. */
async function labTopics(campus: Campus, { work, grade }: WorkView): Promise<Html | false> {
	const topics = work.kind === 'lab' && grade ? await topicsOf(campus, work) : [];
	if (!grade || topics.length === 0) return false;
	return html`<section aria-labelledby="topics">
		<h2 id="topics">Your level now</h2>
		${grade.raw < PASS && html`<p>A lab raises a level from ${showHundredths(PASS)} points, before penalties.</p>`}
		<ul class="rows">${topics.map((topic) => html`<li><span>${topic.title}</span><span>Level ${topic.level}: ${LEVELS[topic.level]?.meaning}${topic.redoOn && `. Redo on ${showDay(topic.redoOn)}`}</span></li>`)}</ul>
	</section>`;
}

async function resultPage(campus: Campus, view: WorkView): Promise<Html> {
	const { work, grade, attempt } = view;
	const { timeZone } = campus.config;
	const review = await reviewWork(campus, work.id);
	const waiting = review.filter((item) => item.score === null).length;
	const points = review.reduce((sum, item) => sum + (item.score?.points ?? 0), 0);
	return html`<p>Handed in ${attempt?.submittedAt && showTime(attempt.submittedAt, timeZone)}.</p>
		${grade && html`<p><strong class="hero">${score(grade.score)}</strong></p>${grade.deductions.map((entry) => html`<p>−${showHundredths(entry.points)}: ${entry.reason}.</p>`)}`}
		${work.practice && waiting === 0 && html`<p><strong class="hero">${points}</strong> of ${count(work.maxPoints, 'point')}. Practice, so no grade.</p>`}
		${waiting > 0 && html`<p class="notice">${count(waiting, 'open answer waits', 'open answers wait')} for grading. Two separate graders do that at the start of your next session. ${claudeButton('/inbox', 'Grade it now')}</p>`}
		${grade?.history.map((entry) => html`<p class="muted">Before the appeal: ${score(entry.score)}. ${entry.why}</p>`)}
		${await labTopics(campus, view)} ${work.practice && startForm(view, 'Do it again')} ${work.items.map((item, index) => reviewedItem(item, index, review.find(({ id }) => id === item.id)))} ${grade && appealForm(view)}`;
}

async function workPage(campus: Campus, section: Section, id: string): Promise<Reply> {
	const { problems } = await closeExpired(campus);
	const view = await getWork(campus, id);
	const { work, state, attempt, window } = view;
	const { path } = SECTIONS[section];
	if (!workPath(work).startsWith(path)) return goTo(workPath(work));

	const running = state === 'running' && attempt !== null;
	const content = running ? await runningPage(campus, view, attempt) : attempt?.submittedAt ? await resultPage(campus, view) : beforeStart(view, campus.now(), campus.config.timeZone);
	return page(
		layout({
			title: work.title,
			path,
			scripts: running ? ['work.js'] : [],
			focus: running && isTest(work),
			main: html`<header class="page-head">
					<p><a href="${path}">${SECTIONS[section].title}</a></p>
					<h1>${work.title}</h1>
					<p class="lead">${work.practice ? 'Practice. It never counts for a grade.' : window.dueAt && `Due ${showTime(window.dueAt, campus.config.timeZone)}`}</p>
				</header>
				${problems.map((problem) => html`<p class="notice bad">${problem}</p>`)}
				<div class="reading">${content}</div>`
		})
	);
}

export const testsPage = ({ campus }: Visit): Promise<Reply> => workListPage(campus, 'tests');
export const testPage = ({ campus, params }: Visit): Promise<Reply> => workPage(campus, 'tests', params['id'] ?? '');
export const tasksPage = ({ campus }: Visit): Promise<Reply> => workListPage(campus, 'tasks');
export const taskPage = ({ campus, params }: Visit): Promise<Reply> => workPage(campus, 'tasks', params['id'] ?? '');
