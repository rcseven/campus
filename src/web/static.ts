import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Route } from './http.ts';

const TYPES = { css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml' };
const FILES = ['app.css', 'app.js', 'calendar.js', 'cards.js', 'work.js', 'icon.svg'] as const;
export type PublicFile = (typeof FILES)[number];

/** A fixed list, read once at the start. A path from the browser never reaches the disk. */
const files = FILES.map((name) => {
	const body = readFileSync(join(import.meta.dirname, 'public', name));
	const type = TYPES[name.slice(name.lastIndexOf('.') + 1) as keyof typeof TYPES];
	return { name, body, type, tag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 16)}"` };
});

export const publicFiles: Route[] = files.map(({ name, body, type, tag }) => ({
	method: 'GET',
	path: `/public/${name}`,
	// The browser keeps a copy but always asks if it is still the same
	run: async ({ ifNoneMatch }) => (ifNoneMatch === tag ? { status: 304, type, body: '', headers: { ETag: tag, 'Cache-Control': 'no-cache' } } : { status: 200, type, body, headers: { ETag: tag, 'Cache-Control': 'no-cache' } })
}));
