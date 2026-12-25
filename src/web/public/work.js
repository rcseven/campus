// @ts-check
// A running quiz, exam, lab or assignment: saves while I type, shows the time that is left, and hands in.
import { goTo, need, Problem, say, send } from './app.js';

const form = need('#work', HTMLFormElement);
const state = need('#save-state', HTMLElement);
const progress = need('#progress', HTMLElement);
const handInButton = need('#hand-in', HTMLButtonElement);
const dialog = need('#sure', HTMLDialogElement);
const work = form.dataset.work ?? '';

const PAUSE_MS = 600;
const LONGEST_WAIT_MS = 10_000;

/** Saves the answer to one question. Only the newest text is sent, and only one request at a time. */
class Saver {
	/** @param {HTMLElement} section */
	constructor(section) {
		this.id = section.dataset.item ?? '';
		this.section = section;
		this.label = need('[data-saved]', HTMLElement, section);
		this.isSaved = true;
		/** A number that the app can't read. It would score zero. */
		this.isUnclear = this.label.classList.contains('bad');
		this.failures = 0;
		/** Set when trying again can't help, such as after the time is up. */
		this.refused = '';
		/** @type {ReturnType<typeof setTimeout> | undefined} */
		this.timer = undefined;
		/** @type {Promise<void> | null} */
		this.sending = null;
	}

	get value() {
		const value = new FormData(form).get(this.id);
		return typeof value === 'string' ? value : '';
	}

	/** Different from what the app had saved when the page was made. */
	get isTouched() {
		return [...this.section.querySelectorAll('input, textarea')].some((field) => {
			if (field instanceof HTMLTextAreaElement) return field.value !== field.defaultValue;
			return field instanceof HTMLInputElement && (field.type === 'radio' ? field.checked !== field.defaultChecked : field.value !== field.defaultValue);
		});
	}

	changed() {
		this.isSaved = false;
		this.show('Saving…');
		this.later(PAUSE_MS);
	}

	/** @param {number} wait */
	later(wait) {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.save(), wait);
	}

	/** Resolves when nothing is left to save, or when a save failed. */
	save() {
		clearTimeout(this.timer);
		this.sending ??= this.sendAll().finally(() => (this.sending = null));
		return this.sending;
	}

	async sendAll() {
		while (!this.isSaved && !this.refused) {
			const value = this.value;
			try {
				const { data } = await send('PUT', `/api/attempts/${form.dataset.attempt}/answers/${this.id}`, { value });
				this.failures = 0;
				this.isSaved = value === this.value;
				this.isUnclear = data.isUnclear;
				if (this.isSaved) this.show(`Saved ${data.savedAt}${data.note && `, ${data.note}`}`, data.isUnclear ? 'bad' : 'good');
			} catch (error) {
				this.failures += 1;
				if (error instanceof Problem && !error.canRetry) {
					this.refused = error.message;
					this.show(error.message, 'bad');
					say(error.message, 'bad');
				} else {
					this.show('Not saved. Trying again', 'bad');
					this.later(Math.min(LONGEST_WAIT_MS, 1_000 * 2 ** (this.failures - 1)));
				}
				break;
			}
		}
		showState();
	}

	/**
	 * @param {string} text
	 * @param {'' | 'good' | 'bad'} [kind]
	 */
	show(text, kind = '') {
		this.label.textContent = text;
		this.label.className = `save-state ${kind}`;
		showState();
	}
}

const savers = new Map([...form.querySelectorAll('[data-item]')].filter((section) => section instanceof HTMLElement).map((section) => [section.dataset.item, new Saver(section)]));
const typed = [...savers.values()].filter((saver) => saver.section.dataset.kind !== 'check');
const unsaved = () => typed.filter((saver) => !saver.isSaved);
const empty = () => typed.filter((saver) => saver.value.trim() === '');

function showState() {
	const waiting = unsaved();
	const failed = waiting.some((saver) => saver.failures > 0);
	const text = failed ? 'Not everything is saved' : waiting.length > 0 ? 'Saving…' : 'All answers saved';
	// A screen reader reads every change, so it only changes when it has to
	if (state.textContent !== text) state.textContent = text;
	state.className = failed ? 'bad' : '';
	progress.textContent = typed.length === 0 ? '' : `${typed.length - empty().length} of ${typed.length} answered`;
}

form.addEventListener('input', (event) => {
	const section = event.target instanceof Element ? event.target.closest('[data-item]') : null;
	if (section instanceof HTMLElement) savers.get(section.dataset.item)?.changed();
});
// Leaving a field, or picking a choice, saves at once
form.addEventListener('change', () => unsaved().forEach((saver) => saver.save()));
// Enter in a field must never hand anything in
form.addEventListener('submit', (event) => event.preventDefault());
addEventListener('online', () => unsaved().forEach((saver) => saver.save()));
document.addEventListener('visibilitychange', () => document.hidden && unsaved().forEach((saver) => saver.save()));
addEventListener('beforeunload', (event) => {
	if (unsaved().some((saver) => !saver.refused)) event.preventDefault();
});

/** @param {boolean} on */
function lock(on) {
	for (const field of form.elements) if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.disabled = on;
	handInButton.disabled = on;
}

let handingIn = false;

/** @param {boolean} timeIsUp */
async function handIn(timeIsUp) {
	if (handingIn) return;
	handingIn = true;
	try {
		await Promise.all(unsaved().map((saver) => saver.save()));
		// With time left, I decide what to do about an answer that isn't saved
		if (!timeIsUp && unsaved().length > 0) throw new Problem('Some answers are not saved yet, so nothing was handed in. Try again in a moment', true);
		lock(true);
		state.textContent = 'Handing in…';
		const { message, data } = await send('POST', `/api/work/${work}/submit`);
		unsaved().forEach((saver) => (saver.refused = 'Handed in'));
		goTo(data.go, message);
	} catch (error) {
		handingIn = false;
		if (timeIsUp && error instanceof Problem && !error.canRetry) {
			// The app was faster and has handed it in already
			goTo(location.pathname);
			return;
		}
		say(error instanceof Error ? error.message : String(error), 'bad');
		if (timeIsUp) setTimeout(() => handIn(true), 3_000);
		else lock(false);
	}
}

handInButton.addEventListener('click', async () => {
	// The last answer may still be on its way, and only the app knows how it reads a number
	await Promise.all(unsaved().map((saver) => saver.save()));
	if (handingIn || dialog.open) return;
	/**
	 * @param {Saver[]} some
	 * @param {string} one
	 * @param {string} more
	 */
	const about = (some, one, more) => (some.length === 0 ? [] : [`${some.length === 1 ? 'Question' : 'Questions'} ${some.map((saver) => [...savers.values()].indexOf(saver) + 1).join(', ')} ${some.length === 1 ? one : more}.`]);
	const unclear = typed.filter((saver) => saver.isUnclear && saver.value.trim() !== '');
	const problems = [...about(empty(), 'has no answer yet', 'have no answer yet'), ...about(unclear, 'is not a number, so it scores zero', 'are not numbers, so they score zero')];
	need('#sure-text', HTMLElement).textContent = problems.join(' ') || 'Every question has an answer.';
	if (typed.length === 0) need('#sure-text', HTMLElement).textContent = 'The check runs one last time, and that result counts.';
	dialog.showModal();
});
need('#no', HTMLButtonElement).addEventListener('click', () => dialog.close());
need('#yes', HTMLButtonElement).addEventListener('click', () => {
	dialog.close();
	handIn(false);
});

const timeLeft = document.querySelector('#time-left');
if (timeLeft instanceof HTMLElement && form.dataset.closes) {
	// The server decides when time is up. This clock only shows it, and corrects for a wrong clock on this device
	const ahead = Date.parse(form.dataset.now ?? '') - Date.now();
	const closes = Date.parse(form.dataset.closes);
	// The clock says it when the page opens. These are for when I am busy with an answer
	const warnings = [10, 5, 1].filter((minutes) => closes - Date.now() - ahead > minutes * 60_000 + 1_000);
	const tick = () => {
		const seconds = Math.max(0, Math.ceil((closes - Date.now() - ahead) / 1_000));
		timeLeft.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
		timeLeft.className = `number ${seconds <= 60 ? 'bad' : seconds <= 300 ? 'warn' : ''}`;
		while (warnings[0] !== undefined && seconds <= warnings[0] * 60) {
			const minutes = warnings.shift();
			// After a sleep of the Mac, several can be over at once
			if (seconds > ((minutes ?? 0) - 1) * 60 && seconds > 0) say(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'} left`);
		}
		if (seconds > 0) return;
		clearInterval(clock);
		dialog.close();
		say('Time is up. Your saved answers are handed in');
		handIn(true);
	};
	const clock = setInterval(tick, 1_000);
	tick();
}

const checkButton = document.querySelector('#run-check');
if (checkButton instanceof HTMLButtonElement) {
	const result = need('#check-result', HTMLElement);
	checkButton.addEventListener('click', async () => {
		checkButton.disabled = true;
		result.textContent = 'The check is running. This can take up to a minute.';
		try {
			const { data } = await send('POST', `/api/work/${work}/check`);
			// Made and escaped by the app
			result.innerHTML = data.html;
		} catch (error) {
			result.textContent = error instanceof Error ? error.message : String(error);
		} finally {
			checkButton.disabled = false;
		}
	});
}

// Some browsers show the page before this script is there, so I may have typed something already
typed.filter((saver) => saver.isTouched).forEach((saver) => saver.changed());
showState();
