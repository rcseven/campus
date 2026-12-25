import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { slotProblem } from '../src/rules/schedule.ts';
import { addMinutes, toInstant } from '../src/rules/time.ts';
import { JOBS, jobFile } from '../src/services/jobs.ts';
import { TZ } from './term-fixture.ts';

const options = { skip: process.platform !== 'darwin' && 'only macOS has launchd' };

const read = (text: string): Record<string, unknown> => JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', '-'], { input: text, encoding: 'utf8' }));

test('macOS can read the job files, and every path in them is absolute', options, () => {
	for (const job of JOBS) {
		const file = read(jobFile(job, '/Users/me/Tom & Co <course>'));
		assert.equal(file['Label'], job.label);
		assert.deepEqual(file['ProgramArguments'], ['/Users/me/Tom & Co <course>/study', job.command]);
		assert.equal(file['StandardErrorPath'], '/Users/me/Tom & Co <course>/data/jobs.log');
		assert.equal(file['RunAtLoad'], undefined, 'nothing runs the moment it is installed');
	}
});

test('reminders come at the three agreed times, never on a Sunday and never in work hours', options, () => {
	const file = read(jobFile(JOBS[0] as (typeof JOBS)[number], '/course'));
	const times = file['StartCalendarInterval'] as { Weekday: number; Hour: number; Minute: number }[];
	assert.equal(times.length, 18);
	assert.deepEqual([...new Set(times.map(({ Hour, Minute }) => `${Hour}:${Minute}`))], ['8:10', '18:30', '20:20']);
	for (const { Weekday, Hour, Minute } of times) {
		const at = toInstant(`2027-01-0${3 + Weekday}`, `${String(Hour).padStart(2, '0')}:${Minute}`, TZ);
		assert.equal(slotProblem({ startsAt: at, endsAt: addMinutes(at, 1) }, TZ), null);
	}
});
