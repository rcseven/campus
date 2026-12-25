/** Markup that is already safe. Every other value gets escaped. */
export class Html {
	readonly text: string;
	constructor(text: string) {
		this.text = text;
	}
}

export type Value = Html | string | number | false | null | undefined | readonly Value[];

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);

function show(value: Value): string {
	if (value === null || value === undefined || value === false) return '';
	if (value instanceof Html) return value.text;
	return Array.isArray(value) ? value.map(show).join('') : escapeHtml(String(value));
}

/** html`<p>${text}</p>` escapes every value that wasn't made by html itself, so no page can forget it. */
export const html = (strings: TemplateStringsArray, ...values: Value[]): Html => new Html(strings.map((text, index) => text + show(values[index])).join(''));
