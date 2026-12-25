import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Assessment } from '../src/db/types.ts';
import { checkScript, readCheckLines, runCheck } from '../src/services/checks.ts';
import { testCampus, withClock } from './helpers.ts';

const campus = withClock(await testCampus('checks', { small: true }), '2027-01-09T01:00:00Z');
const labs = join(campus.config.courseDir, 'labs');
const lab = (folder: string | null): Assessment => ({ id: `lab-${folder}`, term: 1, subject: 'node', kind: 'lab', part: 'lab', half: null, title: 'Lab', eventId: null, practice: true, retakeOf: null, publishedAt: null, instructions: '', timeLimitMin: null, items: [], maxPoints: 0, folder });
const write = async (folder: string, script: string) => {
	await mkdir(join(labs, folder), { recursive: true });
	await writeFile(join(labs, folder, 'check.sh'), script);
	return lab(folder);
};

test('only PASS and FAIL lines count', () => {
	assert.deepEqual(readCheckLines('hello\nPASS one\n  FAIL: two words\nPASSED three\nPASS\n'), [{ ok: true, name: 'one' }, { ok: false, name: 'two words' }]);
});

test('a folder outside labs/ is refused', () => {
	for (const folder of ['../secrets', '..', '/etc', '', null, 'a/../../b']) assert.throws(() => checkScript(campus, lab(folder)), /has no check/, String(folder));
});

test('a check that hangs is stopped together with everything it started', async () => {
	const marker = `campus-test-${process.pid}`;
	const work = await write('node/hangs', `bash -c 'exec -a ${marker} sleep 30' & echo "PASS started"; wait`);
	const started = performance.now();
	const result = await runCheck(campus, work, 400);
	assert.ok(performance.now() - started < 5_000);
	assert.match(result.problem ?? '', /took longer/);
	const { execFileSync } = await import('node:child_process');
	assert.throws(() => execFileSync('pgrep', ['-f', marker]), 'nothing is left running');
});

test('settings and passwords are not passed on to a lab', async () => {
	process.env['MONGODB_URI'] = 'mongodb://user:password@somewhere';
	const result = await runCheck(campus, await write('node/env', 'if env | grep -q MONGODB; then echo "FAIL clean"; else echo "PASS clean"; fi'));
	delete process.env['MONGODB_URI'];
	assert.deepEqual(result.lines, [{ ok: true, name: 'clean' }]);
});

test('a broken check says so, and a cloud host never runs one', async () => {
	assert.match((await runCheck(campus, await write('node/broken', 'nosuchcommand'))).problem ?? '', /printed no result.*nosuchcommand/);
	await assert.rejects(runCheck({ ...campus, config: { ...campus.config, mode: 'cloud' } }, lab('node/env')), /study check lab-node/);
	assert.match((await runCheck(campus, await write('node/noisy', 'yes "a long line that never ends"'))).problem ?? '', /too much/);
});
