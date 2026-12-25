// Background jobs on this Mac: reminders and the daily backup. Nothing is installed until ./study jobs on.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { UserError, type Config } from '../config.ts';

const run = promisify(execFile);

interface Job {
	label: string;
	about: string;
	command: string;
	/** Hours and minutes on the clock of this Mac. */
	times: readonly (readonly [hour: number, minute: number])[];
	/** 1 is Monday. Without it, every day. */
	weekdays?: readonly number[];
}

export const JOBS: readonly Job[] = [
	{
		label: 'campus.study.remind',
		about: 'Reminders at 08:10, 18:30 and 20:20 from Monday to Saturday. Silent if nothing is due',
		command: 'remind',
		times: [
			[8, 10],
			[18, 30],
			[20, 20]
		],
		weekdays: [1, 2, 3, 4, 5, 6]
	},
	{ label: 'campus.study.backup', about: 'A tested backup every day at 21:50, with the second copy', command: 'backup', times: [[21, 50]] }
];

const FOLDER = join(homedir(), 'Library/LaunchAgents');
const pathOf = (job: Job): string => join(FOLDER, `${job.label}.plist`);
const target = (label = ''): string => `gui/${process.getuid?.() ?? 501}${label && `/${label}`}`;

const escape = (text: string): string => text.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`);
const string = (text: string): string => `<string>${escape(text)}</string>`;
const integers = (entries: Record<string, number>): string => `<dict>${Object.entries(entries).map(([key, value]) => `<key>${key}</key><integer>${value}</integer>`).join('')}</dict>`;

/** The settings file for launchd. If the Mac was asleep, launchd runs the job once when it wakes up. */
export function jobFile(job: Job, courseDir: string): string {
	const log = string(join(courseDir, 'data/jobs.log'));
	const times = job.times.flatMap(([Hour, Minute]) => (job.weekdays ?? [null]).map((Weekday) => integers({ ...(Weekday === null ? {} : { Weekday }), Hour, Minute })));
	const entries = [
		['Label', string(job.label)],
		['ProgramArguments', `<array>${string(join(courseDir, 'study'))}${string(job.command)}</array>`],
		['StartCalendarInterval', `<array>\n\t\t${times.join('\n\t\t')}\n\t</array>`],
		['ProcessType', string('Background')],
		// The database it may have to start has to stay when the job ends
		['AbandonProcessGroup', '<true/>'],
		['StandardOutPath', log],
		['StandardErrorPath', log]
	];
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${entries.map(([key, value]) => `\t<key>${key}</key>\n\t${value}`).join('\n')}
</dict>
</plist>
`;
}

const isLoaded = (job: Job): Promise<boolean> =>
	run('launchctl', ['print', target(job.label)]).then(
		() => true,
		() => false
	);

export async function jobStates(): Promise<{ about: string; on: boolean }[]> {
	return Promise.all(JOBS.map(async (job) => ({ about: job.about, on: await isLoaded(job) })));
}

export async function switchOn(config: Config): Promise<void> {
	await mkdir(FOLDER, { recursive: true });
	for (const job of JOBS) {
		if (await isLoaded(job)) await run('launchctl', ['bootout', target(job.label)]);
		await writeFile(pathOf(job), jobFile(job, config.courseDir));
		await run('launchctl', ['bootstrap', target(), pathOf(job)]);
		if (!(await isLoaded(job))) throw new UserError(`macOS did not accept ${job.label}. Remove it with: ./study jobs off`);
	}
}

/** Stops the jobs and removes their files, also if only one of the two is left. */
export async function switchOff(): Promise<void> {
	for (const job of JOBS) {
		if (await isLoaded(job)) await run('launchctl', ['bootout', target(job.label)]);
		if (existsSync(pathOf(job))) await rm(pathOf(job));
	}
}

/** Runs a job right now, the way macOS would start it. */
export async function runNow(command: string): Promise<void> {
	const job = JOBS.find((entry) => entry.command === command);
	if (!job) throw new UserError(`The jobs are ${JOBS.map((entry) => entry.command).join(' and ')}`);
	if (!(await isLoaded(job))) throw new UserError('The jobs are off. Switch them on first with: ./study jobs on');
	await run('launchctl', ['kickstart', target(job.label)]);
}
