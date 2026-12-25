// @ts-check
// Shared by every page: talking to the app, short messages, and forms that need no script of their own.

/**
 * @template {Element} T
 * @param {string} selector
 * @param {new () => T} type
 * @param {ParentNode} [root]
 * @returns {T}
 */
export function need(selector, type, root = document) {
	const element = root.querySelector(selector);
	if (!(element instanceof type)) throw new Error(`${selector} is missing on this page`);
	return element;
}

const message = need('#message', HTMLElement);
/** @type {ReturnType<typeof setTimeout> | undefined} */
let hideLater;

/**
 * @param {string} text
 * @param {'good' | 'bad'} [kind]
 */
export function say(text, kind = 'good') {
	clearTimeout(hideLater);
	message.textContent = text;
	message.className = kind;
	message.hidden = false;
	// A problem stays until something else happens
	if (kind === 'good') hideLater = setTimeout(() => (message.hidden = true), 6_000);
}

/** Something the app refused, or could not do. */
export class Problem extends Error {
	/**
	 * @param {string} text
	 * @param {boolean} canRetry True if the same request may work in a moment.
	 * @param {any} [data]
	 */
	constructor(text, canRetry, data = null) {
		super(text);
		this.canRetry = canRetry;
		this.data = data;
	}
}

/**
 * Resolves only if the app says that it worked. Everything else is a Problem, so nothing can look saved when it isn't.
 * @param {'POST' | 'PUT'} method
 * @param {string} path
 * @param {object} [body]
 * @returns {Promise<{ message: string, data: any }>}
 */
export async function send(method, path, body = {}) {
	/** @type {Response} */
	let response;
	try {
		response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
	} catch {
		throw new Problem("The app can't be reached, so nothing was saved. Is ./study web still running?", true);
	}
	const reply = await response.json().catch(() => null);
	if (response.ok && reply?.success) return reply;
	throw new Problem(reply?.message || 'Something broke, so nothing was saved', response.status >= 500, reply?.data);
}

/**
 * Opens a page and shows a message there. Text only, and never from the address, so a link can't fake one.
 * @param {string} path
 * @param {string} [text]
 */
export function goTo(path, text) {
	if (text) sessionStorage.setItem('message', text);
	if (path === location.pathname + location.search) location.reload();
	else location.assign(path);
}

const left = sessionStorage.getItem('message');
if (left) {
	sessionStorage.removeItem('message');
	say(left);
}

// <form data-post="/api/..."> sends its fields. The app says where to go next, or the page loads again
document.addEventListener('submit', async (event) => {
	const form = event.target;
	if (!(form instanceof HTMLFormElement) || !form.dataset.post) return;
	event.preventDefault();
	const button = need('button', HTMLButtonElement, form);
	if (button.disabled) return;
	button.disabled = true;
	try {
		const { message: text, data } = await send('POST', form.dataset.post, Object.fromEntries(new FormData(form)));
		goTo(data?.go ?? form.dataset.go ?? location.pathname + location.search, text);
	} catch (error) {
		// What I typed stays in the form
		say(error instanceof Error ? error.message : String(error), 'bad');
		button.disabled = false;
	}
});

document.addEventListener('click', async (event) => {
	const button = event.target instanceof Element ? event.target.closest('button[data-copy]') : null;
	if (!(button instanceof HTMLButtonElement)) return;
	const text = button.dataset.copy ?? '';
	try {
		await navigator.clipboard.writeText(text);
		say(`Copied ${text}`);
	} catch {
		say(`Your browser refused to copy. Type ${text} yourself`, 'bad');
	}
});
