import { clockTime, DAY_MS, localDate, showLongDay, showTime } from '../../rules/time.ts';
import { showMinutes, todayView, whereInTerm, type TodayView } from '../../services/today.ts';
import { html, type Html } from '../html.ts';
import { page, type Reply, type Visit } from '../http.ts';
import { layout } from '../layout.ts';
import { claudeButton, count, eventHours, eventKind, eventTitle, score, stateTag, workPath, workStatus } from '../parts.ts';

type Session = TodayView['events'][number];

/** The one thing to do next for a session. Classes happen in Claude Code, everything else in this app. */
function action({ event, state, works }: Session, timeZone: string): Html | false {
	if (state === 'missed') {
		const until = new Date(event.endsAt.getTime() + DAY_MS);
		return html`<a class="button" href="/calendar?day=${localDate(event.startsAt, timeZone)}">Excuse it before ${showTime(until, timeZone)}</a>`;
	}
	if (state !== 'planned') return false;
	const open = works.map((view) => html`<a class="button" href="${workPath(view.work)}">${view.state === 'running' ? 'Continue' : 'Open'} the ${view.work.kind}</a> `);
	return event.kind === 'class' ? html`${claudeButton('/study')} ${open}` : html`${open}`;
}

const session = (item: Session, timeZone: string): Html => html`<li class="session">
	<p class="when">${eventHours(item.event, timeZone)}</p>
	<div>
		<p>${eventKind(item.event)} ${stateTag(item.state)} ${item.event.moves > 0 && html`<span class="muted">Moved from ${showTime(item.event.firstStartsAt, timeZone)}</span>`}</p>
		<h3>${eventTitle(item.event)}</h3>
		<p class="actions">${action(item, timeZone)}</p>
	</div>
</li>`;

function sessions(view: TodayView, timeZone: string): Html {
	const next = view.upNext && html`<p>Next: <strong>${eventTitle(view.upNext)}</strong>, ${showTime(view.upNext.startsAt, timeZone)}.</p>`;
	const list = view.events.filter(({ event }) => event.kind !== 'cards');
	return html`<section aria-labelledby="classes">
		<h2 id="classes">Classes today</h2>
		${list.length === 0 ? html`<p class="lead">No class today.</p>` : html`<ul class="sessions">${list.map((item) => session(item, timeZone))}</ul>`} ${next}
	</section>`;
}

const DONE = { attended: 'attended', excused: 'excused', dropped: 'excused', missed: 'missed', absent: 'missed', planned: 'planned' } as const;

/** One mark for every session of the term, a column for each week. It fills up as I attend. */
function termStrip(view: TodayView, timeZone: string): Html | false {
	const all = view.weeks.flatMap((week) => week.sessions);
	if (!view.term || all.length === 0) return false;
	const attended = all.filter(({ state }) => state === 'attended').length;
	const missed = all.filter(({ state }) => DONE[state] === 'missed').length;
	return html`<figure class="strip">
		<div role="img" aria-label="${attended} of ${all.length} sessions attended, ${missed} missed">
			${view.weeks.map(
				({ week, sessions: list }) => html`<div class="${week === view.week ? 'now' : ''}">
					${list.map(({ event, state }) => html`<i class="${DONE[state]}" title="${showTime(event.startsAt, timeZone)}: ${event.title}${state === 'planned' ? '' : ` (${state})`}"></i>`)}
					<span>${list.length === 0 ? 'Break' : week}</span>
				</div>`
			)}
		</div>
		<figcaption>${attended} of ${all.length} sessions attended${missed > 0 && `, ${missed} missed`}. One column is one week.</figcaption>
	</figure>`;
}

const deadlines = (view: TodayView, timeZone: string): Html => html`<section aria-labelledby="deadlines">
	<h2 id="deadlines">Due in the next 14 days</h2>
	${view.deadlines.length === 0
		? html`<p class="muted">Nothing is due.</p>`
		: html`<ul class="rows dated">
				${view.deadlines.map((item) => html`<li><a href="${workPath(item.work)}">${item.work.title}</a><span>${item.window.dueAt && showTime(item.window.dueAt, timeZone)}</span><span>${workStatus(item, timeZone)}</span></li>`)}
			</ul>`}
</section>`;

const average = (view: TodayView): Html => html`<section aria-labelledby="average">
	<h2 id="average">Average so far</h2>
	${view.average === null ? html`<p class="muted">No grades yet.</p>` : html`<p class="hero">${score(view.average)}</p>`}
	<ul class="rows">
		${view.subjects.map(({ subject, result }) => html`<li><a href="/grades#${subject.key}">${subject.name}</a><span class="number">${score(result.total)}</span></li>`)}
	</ul>
</section>`;

const inbox = (view: TodayView, timeZone: string): Html => html`<section aria-labelledby="inbox">
	<h2 id="inbox">For your professor</h2>
	${view.inbox.length > 0 &&
	html`<p>${count(view.inbox.length, 'item waits', 'items wait')}. Every Claude Code session starts with these.</p>
		<ul class="rows">
			${view.inbox.map((item) => html`<li><span>${item.title}</span><span class="muted">${showTime(item.at, timeZone)}</span></li>`)}
		</ul>`}
	<form data-post="/api/questions">
		<label for="question">Ask a question</label>
		<textarea id="question" name="text" rows="3" minlength="5" maxlength="5000" required></textarea>
		<p class="hint">Claude answers it in your next session. This app has no AI in it.</p>
		<button>Send</button>
	</form>
</section>`;

export async function todayPage({ campus }: Visit): Promise<Reply> {
	const view = await todayView(campus);
	const { timeZone } = campus.config;
	return page(
		layout({
			title: 'Today',
			path: '/',
			main: html`<header class="page-head">
					<h1>${showLongDay(view.date)}</h1>
					<p class="lead">${whereInTerm(view)}.${view.holiday && ` Holiday: ${view.holiday}.`} It's ${clockTime(campus.now(), timeZone)}.</p>
				</header>
				${view.warnings.map((warning) => html`<p class="notice warn">${warning}</p>`)} ${termStrip(view, timeZone)}
				<div class="columns">
					<div>${sessions(view, timeZone)} ${deadlines(view, timeZone)}</div>
					<div>
						<section aria-labelledby="cards">
							<h2 id="cards">Review cards</h2>
							${view.cardsDue === 0 ? html`<p class="muted">None are due.</p>` : html`<p>${count(view.cardsDue, 'card is', 'cards are')} due.</p><p><a class="button" href="/cards">Review now</a></p>`}
						</section>
						${average(view)}
						<section aria-labelledby="week">
							<h2 id="week">This week</h2>
							<p>${view.minutesThisWeek === 0 ? html`<span class="muted">Nothing logged yet.</span>` : html`${showMinutes(view.minutesThisWeek)} of study.`}</p>
						</section>
						${inbox(view, timeZone)}
					</div>
				</div>`
		})
	);
}
