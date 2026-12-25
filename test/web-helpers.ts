import { request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after } from 'node:test';
import type { Campus } from '../src/services/campus.ts';
import { createApp } from '../src/web/server.ts';

export interface Answer {
	status: number;
	headers: IncomingHttpHeaders;
	text: string;
	/** Only for addresses that answer with JSON. */
	json: { success: boolean; message: string; data: Record<string, string> | null };
}

/** Starts the app on a free port. `call` sends what the app's own pages send, unless the test says otherwise. */
export async function serve(campus: Campus) {
	const server = createApp(campus);
	await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
	after(() => {
		server.closeAllConnections();
		server.close();
	});
	const { port } = server.address() as AddressInfo;
	const own = { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' };

	const call = (method: string, path: string, { body, headers = {} }: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Answer> =>
		new Promise((done, failed) => {
			const message = request({ host: '127.0.0.1', port, method, path, headers: { ...(method === 'GET' || method === 'HEAD' ? {} : own), ...headers } }, (response) => {
				const chunks: Buffer[] = [];
				response.on('data', (chunk: Buffer) => chunks.push(chunk));
				response.on('error', failed);
				response.on('end', () => {
					const text = Buffer.concat(chunks).toString('utf8');
					const isJson = response.headers['content-type']?.startsWith('application/json') ?? false;
					done({ status: response.statusCode ?? 0, headers: response.headers, text, json: isJson && text ? JSON.parse(text) : { success: false, message: '', data: null } });
				});
			});
			message.on('error', failed);
			message.end(typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body));
		});
	return { call, port, get: (path: string) => call('GET', path), post: (path: string, body: unknown = {}) => call('POST', path, { body }) };
}
