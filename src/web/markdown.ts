import { html, type Html } from './html.ts';

const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g;

/** `code`, **bold** and [links](https://...). Everything else is plain text. */
export function inline(text: string): Html[] {
	const parts: Html[] = [];
	let done = 0;
	for (const match of text.matchAll(INLINE)) {
		const [all, code, bold, label, address] = match;
		parts.push(html`${text.slice(done, match.index)}`);
		if (code !== undefined) parts.push(html`<code>${code}</code>`);
		else if (bold !== undefined) parts.push(html`<strong>${bold}</strong>`);
		else parts.push(html`<a href="${address}" target="_blank" rel="noopener noreferrer">${label}</a>`);
		done = match.index + all.length;
	}
	return [...parts, html`${text.slice(done)}`];
}

const FENCE = /^\s*```/;
const HEADING = /^#{1,6}\s+/;
const BULLET = /^\s*[-*]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;
const startsBlock = (line: string): boolean => line.trim() === '' || [FENCE, HEADING, BULLET, NUMBER].some((pattern) => pattern.test(line));

/** The small part of Markdown that questions, lab texts and cards need. HTML in the text is shown, never run. */
export function markdown(source: string): Html {
	const lines = source.replace(/\r\n?/g, '\n').split('\n');
	const blocks: Html[] = [];
	let at = 0;
	const take = (matches: (line: string) => boolean): string[] => {
		const from = at;
		while (at < lines.length && matches(lines[at] ?? '')) at++;
		return lines.slice(from, at);
	};
	const list = (pattern: RegExp): Html[] => take((line) => pattern.test(line)).map((line) => html`<li>${inline(line.replace(pattern, ''))}</li>`);

	while (at < lines.length) {
		const line = lines[at] ?? '';
		if (line.trim() === '') at++;
		else if (FENCE.test(line)) {
			at++;
			const code = take((text) => !FENCE.test(text)).join('\n');
			at++;
			blocks.push(html`<pre><code>${code}</code></pre>`);
		} else if (HEADING.test(line)) {
			at++;
			blocks.push(html`<h3>${inline(line.replace(HEADING, ''))}</h3>`);
		} else if (BULLET.test(line)) blocks.push(html`<ul>${list(BULLET)}</ul>`);
		else if (NUMBER.test(line)) blocks.push(html`<ol>${list(NUMBER)}</ol>`);
		else blocks.push(html`<p>${inline(take((text) => !startsBlock(text)).join(' '))}</p>`);
	}
	return html`${blocks}`;
}
