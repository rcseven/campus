import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { UserError } from '../config.ts';
import { newId } from '../db/store.ts';
import type { Assessment, CheckRun } from '../db/types.ts';
import type { CheckLine } from '../rules/scoring.ts';
import type { Campus } from './campus.ts';

const TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 200_000;

/** Reads "PASS name" and "FAIL name". Everything else a script prints is ignored. */
export const readCheckLines = (output: string): CheckLine[] =>
	output.split('\n').flatMap((line) => {
		const match = /^(PASS|FAIL)[ :]+(.+)$/.exec(line.trim());
		return match?.[2] ? [{ ok: match[1] === 'PASS', name: match[2].trim() }] : [];
	});

/** The path comes from the database entry of the lab, never from the browser. */
export function checkScript(campus: Campus, work: Pick<Assessment, 'title' | 'folder'>): string {
	const labs = join(campus.config.courseDir, 'labs');
	const folder = resolve(labs, work.folder ?? '');
	if (!work.folder || !folder.startsWith(labs + sep)) throw new UserError(`${work.title} has no check`);
	const script = join(folder, 'check.sh');
	if (!existsSync(script)) throw new UserError(`check.sh is missing in labs/${work.folder}`);
	return script;
}

function run(script: string, timeoutMs: number): Promise<{ output: string; errors: string; problem: string | null }> {
	return new Promise((done) => {
		// Its own process group, so a server the lab started is stopped too. No settings or passwords are passed on
		const { PATH, HOME, LANG, TMPDIR } = process.env;
		const child = spawn('/bin/bash', [script], { cwd: resolve(script, '..'), env: { PATH, HOME, LANG, TMPDIR }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
		const stop = (): void => {
			try {
				if (child.pid) process.kill(-child.pid, 'SIGKILL');
			} catch {
				// Already gone
			}
		};
		let output = '';
		let errors = '';
		let problem: string | null = null;
		child.stdout.setEncoding('utf8').on('data', (text: string) => {
			output += text;
			if (output.length > MAX_OUTPUT) {
				problem = 'The check printed too much';
				stop();
			}
		});
		child.stderr.setEncoding('utf8').on('data', (text: string) => (errors = (errors + text).slice(-2_000)));
		const timer = setTimeout(() => {
			problem = `The check took longer than ${Math.round(timeoutMs / 1_000)} seconds`;
			stop();
		}, timeoutMs);
		child.on('error', (error) => (problem = error.message));
		child.on('close', () => {
			clearTimeout(timer);
			stop();
			done({ output, errors, problem });
		});
	});
}

export const lastCheck = async ({ store }: Pick<Campus, 'store'>, assessmentId: string): Promise<CheckRun | null> => (await store.checks.list({ assessmentId }, { sort: 'at', newestFirst: true, limit: 1 }))[0] ?? null;

const running = new Set<string>();

export async function runCheck(campus: Campus, work: Assessment, timeoutMs = TIMEOUT_MS): Promise<CheckRun> {
	if (campus.config.mode === 'cloud') throw new UserError(`Checks only run on your Mac. Run: ./study check ${work.id}`);
	const script = checkScript(campus, work);
	if (running.has(work.id)) throw new UserError('This check is already running');
	running.add(work.id);
	try {
		const started = performance.now();
		const { output, errors, problem } = await run(script, timeoutMs);
		const lines = readCheckLines(output);
		const row: CheckRun = {
			id: newId(),
			assessmentId: work.id,
			at: campus.now(),
			lines,
			problem: problem ?? (lines.length === 0 ? `The check printed no result. ${errors.trim().split('\n').at(-1) ?? ''}`.trim() : null),
			ms: Math.round(performance.now() - started)
		};
		await campus.store.checks.add(row);
		return row;
	} finally {
		running.delete(work.id);
	}
}
