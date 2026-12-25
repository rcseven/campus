import { BUSY_REASONS, type BusyPlan, type FreeSlot, type Move } from '../../rules/schedule.ts';
import { addDays, clockTime, dayOfWeek, isLocalDate, mondayOf, showDay, showLongDay, showMonth, showTime, type LocalDate } from '../../rules/time.ts';
import { getChange, listBusy, type BusyEntry } from '../../services/busy.ts';
import { currentTerm, today } from '../../services/campus.ts';
import { daysView, type DayView } from '../../services/days.ts';
import { html, type Html } from '../html.ts';
import { page, type Reply, type Visit } from '../http.ts';
import { layout } from '../layout.ts';
import { count, eventHours, eventKind, eventTitle, REASONS, stateTag, workPath } from '../parts.ts';

type Mode = 'month' | 'week';
type DayEvent = DayView['events'][number];

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const BANDS = [
	{ name: 'Morning', from: '00:00', to: '12:00' },
	{ name: 'Afternoon', from: '12:00', to: '18:00' },
	{ name: 'Evening', from: '18:00', to: '24:00' }
];

const monthStart = (date: LocalDate): LocalDate => `${date.slice(0, 7)}-01`;
const nextMonth = (date: LocalDate): LocalDate => monthStart(addDays(monthStart(date), 31));

/** First and last day on the page, and where the arrows lead. */
function rangeOf(mode: Mode, date: LocalDate): { first: LocalDate; last: LocalDate; before: LocalDate; after: LocalDate; title: string } {
	if (mode === 'week') {
		const first = mondayOf(date);
		return { first, last: addDays(first, 6), before: addDays(first, -7), after: addDays(first, 7), title: `${showDay(first)} to ${showDay(addDays(first, 6))}` };
	}
	const start = monthStart(date);
	const end = addDays(nextMonth(date), -1);
	return { first: mondayOf(start), last: addDays(mondayOf(end), 6), before: monthStart(addDays(start, -1)), after: nextMonth(date), title: showMonth(date) };
}

const busyText = (day: DayView): string[] => [...new Set(day.busy.map(({ hours }) => (hours ? `Busy ${hours}` : 'Busy')))];

/** What a screen reader says for one day. */
function dayLabel(day: DayView, timeZone: string): string {
	const events = day.events.filter(({ event }) => event.kind !== 'cards').map(({ event, state }) => `${clockTime(event.startsAt, timeZone)} ${eventTitle(event)}${state === 'planned' ? '' : `, ${state}`}`);
	return [showLongDay(day.date), ...(day.holiday ? [`Holiday: ${day.holiday}`] : []), ...busyText(day), ...(events.length === 0 ? ['Nothing planned'] : events)].join('. ');
}

const chip = ({ event, state }: DayEvent, timeZone: string): Html => html`<li class="chip kind-${event.kind} is-${state}">
	<p>${eventKind(event)} <span class="time">${clockTime(event.startsAt, timeZone)}</span> ${stateTag(state)}</p>
	<p class="title">${eventTitle(event)}</p>
</li>`;

const dayHead = (day: DayView): Html => html`<p class="date">
		<span class="long">${WEEKDAYS[dayOfWeek(day.date) - 1]}</span> <span class="number">${Number(day.date.slice(8))}</span>
	</p>
	${day.holiday && html`<p class="holiday">${day.holiday}</p>`} ${busyText(day).map((text) => html`<p class="busy">${text}</p>`)}`;

function dayCell(day: DayView, { mode, now, month, timeZone }: { mode: Mode; now: LocalDate; month: LocalDate; timeZone: string }): Html {
	const classes = ['day', day.date === now && 'is-today', day.date < now && 'is-past', day.busy.some(({ hours }) => !hours) && 'is-busy', mode === 'month' && monthStart(day.date) !== monthStart(month) && 'is-outside'];
	const events = mode === 'week' ? day.events : day.events.filter(({ event }) => event.kind !== 'cards');
	const list = (some: DayEvent[]): Html => html`<ul class="chips">${some.map((item) => chip(item, timeZone))}</ul>`;
	const inBand = ({ from, to }: (typeof BANDS)[number]): DayEvent[] => events.filter(({ event }) => clockTime(event.startsAt, timeZone) >= from && clockTime(event.startsAt, timeZone) < to);
	return html`<div role="gridcell" class="${classes.filter(Boolean).join(' ')}" data-date="${day.date}" tabindex="-1" aria-selected="false" aria-label="${dayLabel(day, timeZone)}">
		<div class="day-head">${dayHead(day)}</div>
		${mode === 'month' ? list(events) : BANDS.map((band) => html`<div class="band"><p class="band-name">${band.name}</p>${list(inBand(band))}</div>`)}
	</div>`;
}

function grid(days: readonly DayView[], options: { mode: Mode; now: LocalDate; month: LocalDate; timeZone: string }): Html {
	const weeks = Array.from({ length: days.length / 7 }, (_, index) => days.slice(index * 7, index * 7 + 7));
	return html`<div id="days" class="days ${options.mode}" role="grid" aria-label="Pick the days you can't attend" aria-multiselectable="true">
		${options.mode === 'month' && html`<div role="row" class="weekdays"><span role="columnheader" class="week-number">Week</span>${WEEKDAYS.map((name) => html`<span role="columnheader">${name}</span>`)}</div>`}
		${weeks.map(
			(week) => html`<div role="row">
				${options.mode === 'month' && html`<span role="rowheader" class="week-number">${week[0]?.week ?? ''}</span>`}
				${week.map((day) => dayCell(day, options))}
			</div>`
		)}
	</div>`;
}

/** The events of one day in full, shown next to the calendar when that day is picked. */
const dayDetails = (day: DayView, timeZone: string): Html => html`<section data-details="${day.date}" hidden>
	<h3>${showLongDay(day.date)}</h3>
	${day.holiday && html`<p class="holiday">Holiday: ${day.holiday}</p>`}
	${busyText(day).map((text) => html`<p class="busy">${text}</p>`)}
	${day.events.length === 0 && html`<p class="muted">Nothing planned.</p>`}
	<ul class="day-events">
		${day.events.map(
			({ event, state, works }) => html`<li>
				<p>${eventKind(event)} <span class="time">${eventHours(event, timeZone)}</span> ${stateTag(state)}</p>
				<p>${eventTitle(event)}</p>
				${event.moves > 0 && html`<p class="muted">Moved from ${showTime(event.firstStartsAt, timeZone)}</p>`}
				${works.map((work) => html`<p><a href="${workPath(work)}">Open ${work.title}</a></p>`)}
			</li>`
		)}
	</ul>
</section>`;

const busyForm = (): Html => html`<form id="busy">
	<h2>I can't attend</h2>
	<p class="hint">Pick days in the calendar, or type them here. You see what would move before anything is saved.</p>
	<div class="pair">
		<p><label for="from">First day</label><input id="from" name="from" type="date" required /></p>
		<p><label for="to">Last day</label><input id="to" name="to" type="date" required /></p>
	</div>
	<fieldset>
		<legend>Reason</legend>
		<div class="options">${BUSY_REASONS.map((reason, index) => html`<label><input type="radio" name="reason" value="${reason}" ${index === 0 && html`checked`} />${REASONS[reason]}</label>`)}</div>
	</fieldset>
	<p><label><input type="checkbox" id="some-hours" /> Only some hours</label></p>
	<div class="pair" id="hours" hidden>
		<p><label for="hours-from">From</label><input id="hours-from" type="time" value="18:00" /></p>
		<p><label for="hours-to">To</label><input id="hours-to" type="time" value="22:00" /></p>
	</div>
	<p><label><input type="checkbox" id="repeat" /> Every week</label></p>
	<p id="until" hidden><label for="repeat-until">Until</label><input id="repeat-until" type="date" /></p>
	<p><label for="note">Note, if you want</label><input id="note" name="note" maxlength="500" autocomplete="off" /></p>
	<p class="actions"><button class="button">Show what would move</button> <button type="button" class="quiet" id="clear">Clear</button></p>
</form>`;

const slotText = ({ startsAt, endsAt, holiday }: FreeSlot, timeZone: string): string => `${showTime(startsAt, timeZone)} to ${clockTime(endsAt, timeZone)}${holiday ? ` (${holiday})` : ''}`;

const moveRow = (move: Move, timeZone: string): Html => {
	const slots = [move.to, ...move.alternatives].toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
	return html`<li>
		<p><strong>${eventTitle(move)}</strong></p>
		<p class="muted">Was ${showTime(move.from.startsAt, timeZone)}</p>
		${move.kind === 'deadline'
			? html`<p>Now due ${showTime(move.to.startsAt, timeZone)}</p>`
			: html`<label for="slot-${move.eventId}">Moves to</label>
					<select id="slot-${move.eventId}" data-event="${move.eventId}">
						${slots.map((slot) => html`<option value="${slot.startsAt.toISOString()}" ${slot === move.to && html`selected`}>${slotText(slot, timeZone)}</option>`)}
					</select>`}
		${move.to.holiday && html`<p class="notice warn">That day is a holiday: ${move.to.holiday}.</p>`}
		${move.kind === 'exam' && html`<p class="notice warn">This is an exam. It can move twice at most.</p>`} ${move.emergency && html`<p class="notice warn">It has started already, so this uses one of your 3 emergencies.</p>`}
	</li>`;
};

/** Everything that would change, before anything is saved. */
export function planPreview(plan: BusyPlan, timeZone: string): Html {
	const { before, after, usesBreak } = plan.termEnd;
	const cancel = html`<button type="button" class="quiet" id="cancel">Cancel</button>`;
	return html`<h2 tabindex="-1">What would change</h2>
		${plan.moves.length === 0 ? html`<p>No class moves.</p>` : html`<ul class="moves">${plan.moves.map((move) => moveRow(move, timeZone))}</ul>`}
		${plan.kept.map((item) => html`<p class="notice bad"><strong>${eventTitle(item)}</strong> stays on ${showTime(item.at.startsAt, timeZone)}. ${item.why}.</p>`)}
		${plan.excusedCards.length > 0 && html`<p>Review cards are excused on ${count(plan.excusedCards.length, 'day')}.</p>`}
		${after > before ? html`<p class="notice warn">The term would end on ${showDay(after)} instead of ${showDay(before)}.</p>` : html`<p>The term still ends on ${showDay(before)}.${usesBreak && ' This uses your break week.'}</p>`}
		${plan.size === 'week' && html`<p class="notice warn">You would lose about a week, so your professor gets a request to review the plan.</p>`}
		${plan.size === 'big' && html`<p class="notice warn">You would lose a lot of this term, so your professor gets a request for a new plan. You choose between a longer term, fewer topics, or no side subject.</p>`}
		${plan.optional.length > 0 && html`<p>These classes could be dropped: ${plan.optional.map(({ title }) => title).join('; ')}.</p>`}
		${plan.over ? html`<p>Those days are over, so there is nothing to save.</p><p class="actions">${cancel}</p>` : html`<p class="actions"><button type="button" class="button" id="save">Save</button> ${cancel}</p>`}`;
}

const busyRow = (entry: BusyEntry): Html => html`<li>
	<p>${entry.days}${entry.note && html`<br /><span class="muted">${entry.note}</span>`}</p>
	<form data-post="/api/busy/${entry.id}/free"><button>I'm free after all</button></form>
</li>`;

export async function calendarPage({ campus, query }: Visit): Promise<Reply> {
	const { timeZone } = campus.config;
	const now = today(campus);
	const term = await currentTerm(campus);
	const readDate = (name: string): LocalDate | null => (isLocalDate(query.get(name) ?? '') ? query.get(name) : null);
	/** A day that is picked from the start, for links from other pages. */
	const picked = readDate('day');
	// Before the first class, this month would be empty
	const date = picked ?? readDate('date') ?? (term && term.startsOn > now ? term.startsOn : now);
	const mode: Mode = query.get('view') === 'week' ? 'week' : 'month';
	const { first, last, before, after, title } = rangeOf(mode, date);
	const [days, busy, change] = await Promise.all([daysView(campus, first, last), listBusy(campus), getChange(campus, query.get('change') ?? '')]);
	const link = (to: LocalDate, view: Mode = mode): string => `/calendar?view=${view}&date=${to}`;

	return page(
		layout({
			title: `${title}, calendar`,
			path: '/calendar',
			scripts: ['calendar.js'],
			wide: true,
			main: html`<header class="page-head calendar-head">
					<h1>${title}</h1>
					<nav aria-label="Dates">
						<a class="quiet" href="${link(before)}" aria-label="Previous ${mode}">←</a>
						<a class="quiet" href="${link(now)}">Today</a>
						<a class="quiet" href="${link(after)}" aria-label="Next ${mode}">→</a>
						<a class="quiet" href="${link(date, 'month')}" ${mode === 'month' && html`aria-current="true"`}>Month</a>
						<a class="quiet" href="${link(date, 'week')}" ${mode === 'week' && html`aria-current="true"`}>Week</a>
					</nav>
				</header>
				${change &&
				!change.undone &&
				html`<div class="notice good">
					<p><strong>Saved.</strong> ${change.summary}.</p>
					<p>Your phone doesn't know this yet. <a href="/calendar.ics" download="study.ics">Get the new calendar file</a> and open it on your Mac.</p>
					${change.problem ? html`<p>${change.problem}.</p>` : html`<form data-post="/api/changes/${change.id}/undo" data-go="${link(date)}"><button>Undo</button></form>`}
				</div>`}
				<div class="calendar" data-view="${mode}" data-picked="${picked}">
					${grid(days, { mode, now, month: date, timeZone })}
					<aside>
						<div id="details">${days.map((day) => dayDetails(day, timeZone))}</div>
						${busyForm()}
						<section id="preview" hidden></section>
					</aside>
				</div>
				${mode === 'month' && html`<p class="muted">Review cards are every weekday at 08:20. The week view shows them.</p>`}
				<section aria-labelledby="busy-times">
					<h2 id="busy-times">Your busy times</h2>
					${busy.length === 0 ? html`<p class="muted">None from today on.</p>` : html`<ul class="busy-list">${busy.map(busyRow)}</ul>`}
				</section>`
		})
	);
}
