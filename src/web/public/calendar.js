// @ts-check
// Pick days with the mouse, a finger or the keyboard. The two date fields are the only place that holds what is picked.
import { goTo, need, Problem, say, send } from './app.js';

const root = need('.calendar', HTMLElement);
const grid = need('#days', HTMLElement);
const form = need('#busy', HTMLFormElement);
const preview = need('#preview', HTMLElement);
const from = need('#from', HTMLInputElement);
const to = need('#to', HTMLInputElement);
const someHours = need('#some-hours', HTMLInputElement);
const repeat = need('#repeat', HTMLInputElement);
const cells = [...grid.querySelectorAll('[data-date]')].filter((cell) => cell instanceof HTMLElement);
const dates = cells.map((cell) => cell.dataset.date ?? '');

/** The free slots I picked myself: event ID to start time. */
/** @type {Record<string, string>} */
let choices = {};
let fingerprint = '';
/** The day where a selection started. */
let anchor = '';

/** @param {string} date */
function makeReachable(date) {
	// Only one day at a time is in the tab order. The arrow keys do the rest
	const target = cells.find((cell) => cell.dataset.date === date) ?? cells.find((cell) => !cell.classList.contains('is-outside'));
	for (const cell of cells) cell.tabIndex = cell === target ? 0 : -1;
	return target;
}

function closePreview() {
	preview.hidden = true;
	preview.replaceChildren();
	fingerprint = '';
	choices = {};
	form.hidden = false;
}

function showPicked() {
	const [first, last] = [from.value, to.value || from.value];
	for (const cell of cells) cell.setAttribute('aria-selected', String(first !== '' && (cell.dataset.date ?? '') >= first && (cell.dataset.date ?? '') <= last));
	for (const details of root.querySelectorAll('[data-details]')) {
		if (details instanceof HTMLElement) details.hidden = first === '' || (details.dataset.details ?? '') < first || (details.dataset.details ?? '') > last;
	}
}

/**
 * @param {string} one
 * @param {string} other
 */
function pick(one, other) {
	[from.value, to.value] = one <= other ? [one, other] : [other, one];
	closePreview();
	showPicked();
}

function clear() {
	anchor = '';
	pick('', '');
}

/** @param {EventTarget | null} target */
const dateOf = (target) => {
	const cell = target instanceof Element ? target.closest('[data-date]') : null;
	return cell instanceof HTMLElement ? (cell.dataset.date ?? '') : '';
};

// Drag with the mouse. A finger scrolls, so on a phone I tap one day and set the last day in the form
let dragging = false;
grid.addEventListener('pointerdown', (event) => {
	const date = dateOf(event.target);
	if (!date || event.button !== 0 || event.pointerType !== 'mouse') return;
	dragging = true;
	if (!event.shiftKey || !anchor) anchor = date;
	pick(anchor, date);
});
grid.addEventListener('pointerover', (event) => {
	const date = dateOf(event.target);
	if (dragging && date) pick(anchor, date);
});
addEventListener('pointerup', () => (dragging = false));
grid.addEventListener('click', (event) => {
	const date = dateOf(event.target);
	if (!date) return;
	makeReachable(date)?.focus();
	if (event instanceof PointerEvent && event.pointerType === 'mouse') return;
	anchor = date;
	pick(date, date);
});

/** @type {Record<string, number>} */
const STEPS = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
grid.addEventListener('keydown', (event) => {
	const date = dateOf(event.target);
	if (!date) return;
	const at = dates.indexOf(date);
	const step = STEPS[event.key] ?? (event.key === 'Home' ? -(at % 7) : event.key === 'End' ? 6 - (at % 7) : null);
	if (step !== null) {
		event.preventDefault();
		const next = dates[at + step];
		if (!next) return;
		makeReachable(next)?.focus();
		if (event.shiftKey) {
			anchor ||= date;
			pick(anchor, next);
		}
	} else if (event.key === 'Enter' || event.key === ' ') {
		event.preventDefault();
		anchor = date;
		pick(date, date);
	} else if (event.key === 'Escape') clear();
});

need('#clear', HTMLButtonElement).addEventListener('click', clear);
from.addEventListener('change', () => {
	if (!to.value || to.value < from.value) to.value = from.value;
	anchor = from.value;
	showPicked();
});
to.addEventListener('change', showPicked);
someHours.addEventListener('change', () => (need('#hours', HTMLElement).hidden = !someHours.checked));
repeat.addEventListener('change', () => (need('#until', HTMLElement).hidden = !repeat.checked));

const request = () => ({
	from: from.value,
	to: to.value || from.value,
	hours: someHours.checked ? { from: need('#hours-from', HTMLInputElement).value, to: need('#hours-to', HTMLInputElement).value } : null,
	repeatUntil: repeat.checked ? need('#repeat-until', HTMLInputElement).value : '',
	reason: new FormData(form).get('reason'),
	note: need('#note', HTMLInputElement).value,
	choices,
	view: root.dataset.view
});

/** @param {{ html: string, fingerprint: string }} plan */
function showPlan(plan) {
	// Made and escaped by the app
	preview.innerHTML = plan.html;
	fingerprint = plan.fingerprint;
	preview.hidden = false;
	form.hidden = true;
}

/** Nothing is saved here. The app only works out what would change. */
async function loadPreview() {
	try {
		if (repeat.checked && !need('#repeat-until', HTMLInputElement).value) throw new Problem('Say until which date it repeats', false);
		const { data } = await send('POST', '/api/busy/preview', request());
		showPlan(data);
		return true;
	} catch (error) {
		say(error instanceof Error ? error.message : String(error), 'bad');
		return false;
	}
}

form.addEventListener('submit', async (event) => {
	event.preventDefault();
	if (await loadPreview()) need('h2', HTMLElement, preview).focus();
});

preview.addEventListener('change', async (event) => {
	const select = event.target;
	if (!(select instanceof HTMLSelectElement) || !select.dataset.event) return;
	const { id } = select;
	const before = choices;
	choices = { ...choices, [select.dataset.event]: select.value };
	// Another slot can push other classes around, so the whole plan is worked out again
	if (!(await loadPreview())) {
		choices = before;
		await loadPreview();
	}
	document.getElementById(id)?.focus();
});

preview.addEventListener('click', async (event) => {
	const button = event.target instanceof Element ? event.target.closest('button') : null;
	if (button?.id === 'cancel') {
		closePreview();
		from.focus();
	}
	if (button?.id !== 'save') return;
	button.disabled = true;
	try {
		const { data } = await send('POST', '/api/busy/confirm', { ...request(), fingerprint });
		goTo(data.go);
	} catch (error) {
		say(error instanceof Error ? error.message : String(error), 'bad');
		// The schedule changed in between, so this is the new plan
		if (error instanceof Problem && error.data?.html) showPlan(error.data);
		else button.disabled = false;
	}
});

const { picked } = root.dataset;
if (picked) pick(picked, picked);
makeReachable(picked || (cells.find((cell) => cell.classList.contains('is-today'))?.dataset.date ?? ''));
