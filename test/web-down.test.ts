import assert from 'node:assert/strict';
import { connect as openSocket, createServer, type AddressInfo, type Socket } from 'node:net';
import { after, test } from 'node:test';
import { connect } from '../src/db/client.ts';
import { createStore } from '../src/db/store.ts';
import { publish, startWork } from '../src/services/work.ts';
import { TEST_URI, testCampus, withClock } from './helpers.ts';
import { serve } from './web-helpers.ts';

/** Sits between the app and the database, so a test can cut the line without stopping the real server. */
async function cable() {
	const { hostname, port } = new URL(TEST_URI);
	const open = new Set<Socket>();
	const start = (on: number) => {
		const server = createServer((from) => {
			const to = openSocket(Number(port || 27_017), hostname);
			for (const [one, other] of [[from, to], [to, from]] as const) {
				open.add(one);
				one.pipe(other);
				one.on('error', () => other.destroy());
				one.on('close', () => (open.delete(one), other.destroy()));
			}
		});
		return new Promise<typeof server>((ready) => server.listen(on, '127.0.0.1', () => ready(server)));
	};
	let server = await start(0);
	const own = (server.address() as AddressInfo).port;
	return {
		port: own,
		cut: () =>
			new Promise<void>((done) => {
				server.close(() => done());
				for (const socket of open) socket.destroy();
			}),
		repair: async () => void (server = await start(own))
	};
}

const base = await testCampus('web_down');
const line = await cable();
const client = await connect(`mongodb://127.0.0.1:${line.port}/?directConnection=true`, 700);
after(async () => {
	await client.close();
	await line.cut();
});
const campus = withClock({ ...base, store: createStore(client, client.db(base.db.databaseName)) }, '2027-01-04T10:00:00Z');
const { call, get } = await serve(campus);

test('when the database is gone, the app says that nothing was saved, and works again as soon as it is back', async () => {
	await publish(campus, { id: 'practice-line', practice: true, kind: 'quiz', subject: 'node', title: 'Line', items: [{ id: 'q1', kind: 'exact', points: 1, prompt: 'One?', answers: ['1'], why: 'One' }] });
	const { id } = await startWork(campus, 'practice-line');
	const save = (value: string) => call('PUT', `/api/attempts/${id}/answers/q1`, { body: { value } });
	const inDatabase = async () => (await base.store.attempts.get(id))?.answers['q1'];
	assert.equal((await save('before')).status, 200);

	await line.cut();
	const [lost, page, health] = await Promise.all([save('while it is down'), get('/'), get('/healthz')]);
	assert.equal(lost.status, 503);
	assert.equal(lost.json.success, false);
	assert.match(lost.json.message, /nothing was saved/);
	assert.equal(page.status, 503);
	assert.match(page.text, /The database is not running[^]*\.\/study db start/);
	assert.equal(health.status, 503);
	assert.equal(await inDatabase(), 'before');

	await line.repair();
	assert.equal((await save('after')).status, 200);
	assert.equal(await inDatabase(), 'after');
	assert.equal((await get('/')).status, 200);
});
