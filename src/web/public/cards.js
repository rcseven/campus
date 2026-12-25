// @ts-check
import { need, say, send } from './app.js';

const cards = [...document.querySelectorAll('.card')].filter((card) => card instanceof HTMLElement);
let at = 0;
let right = 0;
let busy = false;

function showAnswer() {
	const card = cards[at];
	const back = card && need('.back', HTMLElement, card);
	if (!card || !back?.hidden) return;
	back.hidden = false;
	need('[data-show]', HTMLButtonElement, card).hidden = true;
	need('[data-right="true"]', HTMLButtonElement, card).focus();
}

function next() {
	const last = cards[at];
	if (last) last.hidden = true;
	at += 1;
	const card = cards[at];
	if (card) {
		card.hidden = false;
		need('#card-number', HTMLElement).textContent = String(at + 1);
		need('.front', HTMLElement, card).focus();
		return;
	}
	need('.lead', HTMLElement).hidden = true;
	need('#cards-right', HTMLElement).textContent = String(right);
	const done = need('#cards-done', HTMLElement);
	done.hidden = false;
	need('h2', HTMLElement, done).focus();
}

/** @param {boolean} knew */
async function answer(knew) {
	const card = cards[at];
	if (!card || busy || need('.back', HTMLElement, card).hidden) return;
	busy = true;
	try {
		// The next card waits until this answer is in the database
		const { message } = await send('POST', `/api/cards/${card.dataset.card}/answer`, { right: knew });
		if (knew) right += 1;
		say(message);
		next();
	} catch (error) {
		say(error instanceof Error ? error.message : String(error), 'bad');
	} finally {
		busy = false;
	}
}

document.addEventListener('click', (event) => {
	const button = event.target instanceof Element ? event.target.closest('button') : null;
	if (button?.dataset.show !== undefined) showAnswer();
	else if (button?.dataset.right) answer(button.dataset.right === 'true');
});

document.addEventListener('keydown', (event) => {
	if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
	const inside = event.target instanceof Element ? event.target.closest('textarea, a, button') : null;
	// Space on a button already clicks it
	if (inside instanceof HTMLTextAreaElement || (inside && event.key === ' ')) return;
	if (event.key === ' ') {
		event.preventDefault();
		showAnswer();
	} else if (event.key === '1') answer(false);
	else if (event.key === '2') answer(true);
});
