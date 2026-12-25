import { clockTime, DAY_MS, localDate, type LocalDate } from './time.ts';

const NAME = /^study-(\d{4}-\d{2})-(\d{2})T(\d{6})\.gz$/;
export const DAILY = 14;
export const MONTHLY = 12;
/** Every backup stays this long, so a bad save can't push out the good backup from an hour ago. */
export const ALL_DAYS = 2;

export const backupName = (date: LocalDate, time: string): string => `study-${date}T${time.replaceAll(':', '')}.gz`;
export const isBackup = (name: string): boolean => NAME.test(name);

/**
 * Keeps everything from the last 2 days, the newest backup of the last 14 backup days, and the newest of the last 12 months.
 * Returns the rest, and never lists a file it doesn't recognise.
 */
export function oldBackups(names: readonly string[], now: Date, timeZone: string): string[] {
	const backups = names.filter(isBackup).toSorted();
	const newestPer = (key: (name: string) => string, limit: number): string[] => [...new Map(backups.map((name) => [key(name), name])).values()].toSorted().slice(-limit);
	const recent = new Date(now.getTime() - ALL_DAYS * DAY_MS);
	const cutoff = backupName(localDate(recent, timeZone), `${clockTime(recent, timeZone)}:00`);
	const keep = new Set([...backups.filter((name) => name >= cutoff), ...newestPer((name) => name.slice(0, 16), DAILY), ...newestPer((name) => name.slice(0, 13), MONTHLY)]);
	return backups.filter((name) => !keep.has(name));
}
