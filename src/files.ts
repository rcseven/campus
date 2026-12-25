import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { UserError } from './config.ts';

export async function readJson(path: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(path, 'utf8'));
	} catch (error) {
		// The parser quotes the text around a mistake, and that could be an answer
		throw new UserError((error as NodeJS.ErrnoException).code === 'ENOENT' ? `There is no file ${path}` : `${path} is not valid JSON`);
	}
}

/** Writes the whole file or nothing. Returns false if it already had this text. */
export async function writeWhole(path: string, text: string): Promise<boolean> {
	if (existsSync(path) && (await readFile(path, 'utf8')) === text) return false;
	await writeFile(`${path}.new`, text);
	await rename(`${path}.new`, path);
	return true;
}
