import type { Campus } from '../services/campus.ts';
import type { Html } from './html.ts';

export interface Visit {
	campus: Campus;
	/** The parts of the path that have a name, such as the ID in /quizzes/:id. */
	params: Readonly<Record<string, string>>;
	query: URLSearchParams;
	/** What the browser sent. Empty for GET. */
	body: Readonly<Record<string, unknown>>;
	/** The version of a file the browser already has. */
	ifNoneMatch: string | undefined;
}

export interface Reply {
	status: number;
	type: string;
	body: string | Buffer;
	headers?: Readonly<Record<string, string>>;
}

export interface Route {
	method: 'GET' | 'POST' | 'PUT';
	path: string;
	run(visit: Visit): Promise<Reply>;
}

export class HttpError extends Error {
	override name = 'HttpError';
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

export const page = (content: Html, status = 200): Reply => ({ status, type: 'text/html; charset=utf-8', body: content.text });
export const json = (data: unknown, message = '', status = 200): Reply => ({ status, type: 'application/json; charset=utf-8', body: JSON.stringify({ success: status < 400, message, data }) });
export const goTo = (path: string): Reply => ({ status: 303, type: 'text/plain; charset=utf-8', body: '', headers: { Location: path } });

/** Compares a path with a pattern such as /quizzes/:id. IDs only have letters, digits and dashes, so nothing gets decoded. */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
	const names = pattern.split('/');
	const parts = path.split('/');
	if (names.length !== parts.length) return null;
	const params: Record<string, string> = {};
	for (const [index, name] of names.entries()) {
		const part = parts[index] ?? '';
		if (!name.startsWith(':')) {
			if (name !== part) return null;
		} else if (/^[A-Za-z0-9-]{1,100}$/.test(part)) params[name.slice(1)] = part;
		else return null;
	}
	return params;
}
