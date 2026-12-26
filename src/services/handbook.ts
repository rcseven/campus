import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Campus } from './campus.ts';

export interface Section {
	title: string;
	/** Markdown. */
	text: string;
}

/** Splits a Markdown file at its "## " headings. The text before the first one is the introduction. */
export function readSections(source: string): { intro: string; sections: Section[] } {
	const [first = '', ...rest] = source.replace(/\r\n?/g, '\n').split(/^## /m);
	const sections = rest.map((part) => {
		const [title = '', ...lines] = part.split('\n');
		return { title: title.trim(), text: lines.join('\n').trim() };
	});
	return { intro: first.replace(/^# .*\n/, '').trim(), sections };
}

/** handbook.md as it is now, or null when the course folder isn't here. */
export async function handbook({ config }: Campus): Promise<ReturnType<typeof readSections> | null> {
	try {
		return readSections(await readFile(join(config.courseDir, 'handbook.md'), 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}
