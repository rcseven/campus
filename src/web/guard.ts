// Who may talk to this app, and how much they may send. In local mode there is no login, so these checks are the lock on the door.
import type { IncomingMessage } from 'node:http';
import { HttpError } from './http.ts';

export const HEADERS: Readonly<Record<string, string>> = {
	// Only this app's own files may run. Text from a quiz or a card can't add a script, even if escaping failed
	'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'same-origin',
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Resource-Policy': 'same-origin',
	'Cache-Control': 'no-store'
};

const isRead = (method: string | undefined): boolean => method === 'GET' || method === 'HEAD';

/**
 * Any website I visit can send requests to 127.0.0.1, so listening only on this Mac is not enough.
 * - Host: a site can point its own name at 127.0.0.1 (DNS rebinding). The browser then sends that name here.
 * - Origin: a site can send a form or fetch without being able to read the answer (CSRF). The browser adds where it came from.
 */
export function checkRequest(request: IncomingMessage): void {
	const { host, origin } = request.headers;
	const port = request.socket.localPort;
	if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new HttpError(403, 'This app only answers on its own address');
	if (request.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Other websites can not use this app');
	if (!isRead(request.method) && origin !== `http://${host}`) throw new HttpError(403, 'Other websites can not use this app');
}

/** Two long answers of 20,000 characters fit, even with every character escaped. */
const MAX_BODY = 256 * 1024;

export async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
	if (isRead(request.method)) return {};
	if (!/^application\/json\b/.test(request.headers['content-type'] ?? '')) throw new HttpError(415, 'This app only takes JSON');
	const tooMuch = new HttpError(413, 'That is too much text at once. Nothing was saved');
	if (Number(request.headers['content-length'] ?? 0) > MAX_BODY) throw tooMuch;
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request as AsyncIterable<Buffer>) {
		size += chunk.length;
		if (size > MAX_BODY) throw tooMuch;
		chunks.push(chunk);
	}
	try {
		const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
		if (typeof data === 'object' && data !== null && !Array.isArray(data)) return data as Record<string, unknown>;
	} catch {
		// Falls through to the same message
	}
	throw new HttpError(400, 'This is not a JSON object');
}

/** Types in the code say nothing about what a browser really sends, so every value is checked here. */
export function readText(body: Readonly<Record<string, unknown>>, name: string, max = 200): string {
	const value = body[name] ?? '';
	if (typeof value !== 'string' || value.length > max) throw new HttpError(400, `"${name}" must be text with ${max.toLocaleString('en')} characters at most. Nothing was saved`);
	return value;
}
