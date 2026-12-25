import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { UserError, type Config } from '../config.ts';
import { isDatabaseDown, openDatabase } from '../db/client.ts';
import { log } from '../log.ts';
import { RuleError } from '../rules/schedule.ts';
import type { Campus } from '../services/campus.ts';
import { api } from './api.ts';
import { checkRequest, HEADERS, readBody } from './guard.ts';
import { HttpError, json, matchPath, page, type Reply, type Route } from './http.ts';
import { errorPage } from './layout.ts';
import { pages } from './pages/index.ts';
import { publicFiles } from './static.ts';

const routes: readonly Route[] = [...pages, ...api, ...publicFiles];

async function run(campus: Campus, request: IncomingMessage, url: URL): Promise<Reply> {
	checkRequest(request);
	const method = request.method === 'HEAD' ? 'GET' : request.method;
	const found = routes.flatMap((route) => {
		const params = matchPath(route.path, url.pathname);
		return params ? [{ route, params }] : [];
	});
	const match = found.find(({ route }) => route.method === method);
	if (!match) throw found.length > 0 ? new HttpError(405, 'This address does not work that way') : new HttpError(404, 'There is no such page');
	return match.route.run({ campus, params: match.params, query: url.searchParams, body: await readBody(request), ifNoneMatch: request.headers['if-none-match'] });
}

const isApi = (path: string): boolean => path.startsWith('/api/') || path === '/healthz';

/** What went wrong, in words I can use. Only unknown errors go to the log, because the others are not bugs. */
function explain(error: unknown, path: string): { status: number; message: string } {
	if (error instanceof HttpError) return { status: error.status, message: error.message };
	if (isDatabaseDown(error)) return { status: 503, message: "The study database can't be reached, so nothing was saved. Start it with: ./study db start" };
	if (error instanceof UserError || error instanceof RuleError) return { status: isApi(path) ? 400 : 404, message: error.message };
	log.error('request failed', error, { path });
	return { status: 500, message: 'Something broke in the app, so nothing was saved. The details are in the log of ./study web' };
}

async function answer(campus: Campus, request: IncomingMessage, response: ServerResponse): Promise<void> {
	const started = performance.now();
	// The path only. A full address in the first line would otherwise change the host
	const url = new URL(`http://campus/${(request.url ?? '/').replace(/^\/+/, '')}`);
	let reply: Reply;
	try {
		reply = await run(campus, request, url);
	} catch (error) {
		const { status, message } = explain(error, url.pathname);
		reply = isApi(url.pathname) ? json(null, message, status) : page(errorPage(status, message), status);
	}
	// A body that was refused is still on its way, so this connection can't be used again
	const headers = { ...HEADERS, 'Content-Type': reply.type, ...(request.complete ? {} : { Connection: 'close' }), ...reply.headers };
	response.writeHead(reply.status, headers).end(reply.body);
	if (campus.config.mode === 'cloud') log.info('request', { method: request.method, path: url.pathname, status: reply.status, ms: Math.round(performance.now() - started) });
}

export const createApp = (campus: Campus): Server => createServer((request, response) => void answer(campus, request, response).catch((error) => log.error('no answer sent', error)));

/** Waits for Ctrl+C or a stop from the host, finishes the requests that are running, then closes the database. */
async function untilStopped(server: Server): Promise<void> {
	const signal = await new Promise<string>((stop) => {
		for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => stop(name));
	});
	log.info('stopping', { signal });
	const tooLong = setTimeout(() => server.closeAllConnections(), 10_000);
	await new Promise((closed) => server.close(closed));
	clearTimeout(tooLong);
}

export async function startWeb(config: Config, onReady: () => void = () => {}): Promise<void> {
	if (config.mode === 'cloud') {
		if (!config.sessionSecret || !config.ownerPasswordHash) throw new UserError('Cloud mode needs SESSION_SECRET and OWNER_PASSWORD_HASH');
		throw new UserError('Cloud mode needs a login, and the login is not built yet. Use APP_MODE=local');
	}
	const database = await openDatabase(config, { timeoutMs: 3_000 });
	try {
		const server = createApp({ store: database.store, config, now: () => new Date() });
		await new Promise<void>((ready, failed) => {
			server.once('error', (error: NodeJS.ErrnoException) => failed(error.code === 'EADDRINUSE' ? new UserError(`Another program already uses port ${config.port}`) : error));
			// Only this Mac can connect. Not even a phone in the same Wi-Fi
			server.listen(config.port, '127.0.0.1', ready);
		});
		onReady();
		await untilStopped(server);
	} finally {
		await database.close();
	}
}
