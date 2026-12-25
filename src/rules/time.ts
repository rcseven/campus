// Times are stored in UTC. The timetable thinks in local dates and clock times.
// Every conversion between the two happens in this file.

/** A calendar date without a time, such as 2027-01-04. */
export type LocalDate = string;
/** A clock time, such as 20:30. */
export type ClockTime = string;

export interface Slot {
	startsAt: Date;
	endsAt: Date;
}

export interface Holiday {
	date: LocalDate;
	name: string;
}

export const MINUTE_MS = 60_000;
export const DAY_MS = 24 * 60 * MINUTE_MS;

const zoned = (at: Date, timeZone: string) => Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);

export const toInstant = (date: LocalDate, time: ClockTime, timeZone: string): Date =>
	new Date(Temporal.PlainDate.from(date).toZonedDateTime({ timeZone, plainTime: Temporal.PlainTime.from(time) }).epochMilliseconds);

export const localDate = (at: Date, timeZone: string): LocalDate => zoned(at, timeZone).toPlainDate().toString();
export const clockTime = (at: Date, timeZone: string): ClockTime => zoned(at, timeZone).toPlainTime().toString({ smallestUnit: 'minute' });

export const addDays = (date: LocalDate, days: number): LocalDate => Temporal.PlainDate.from(date).add({ days }).toString();
export const addMinutes = (at: Date, minutes: number): Date => new Date(at.getTime() + minutes * MINUTE_MS);
export const daysBetween = (from: LocalDate, to: LocalDate): number => Temporal.PlainDate.from(from).until(Temporal.PlainDate.from(to), { largestUnit: 'day' }).days;

export const holidayOn = (date: LocalDate, holidays: readonly Holiday[] = []): string | null => holidays.find((holiday) => holiday.date === date)?.name ?? null;

/** 1 is Monday, 7 is Sunday. */
export const dayOfWeek = (date: LocalDate): number => Temporal.PlainDate.from(date).dayOfWeek;
export const mondayOf = (date: LocalDate): LocalDate => addDays(date, 1 - dayOfWeek(date));

export const isLocalDate = (text: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
	try {
		Temporal.PlainDate.from(text, { overflow: 'reject' });
		return true;
	} catch {
		return false;
	}
};
export const isClockTime = (text: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(text);

/** Two slots that only touch, such as 20:00 to 20:30 and 20:30 to 21:45, don't overlap. */
export const overlaps = (a: Slot, b: Slot): boolean => a.startsAt < b.endsAt && b.startsAt < a.endsAt;
export const minutesIn = (slot: Slot): number => (slot.endsAt.getTime() - slot.startsAt.getTime()) / MINUTE_MS;

/** From midnight to midnight, local time. */
export const wholeDay = (date: LocalDate, timeZone: string): Slot => ({ startsAt: toInstant(date, '00:00', timeZone), endsAt: toInstant(addDays(date, 1), '00:00', timeZone) });

const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

/** 2027-01-04 becomes "Mon 4 Jan". */
export const showDay = (date: LocalDate): string => dayFormat.format(new Date(`${date}T00:00:00Z`)).replace(',', '');
export const showTime = (at: Date, timeZone: string): string => `${showDay(localDate(at, timeZone))}, ${clockTime(at, timeZone)}`;

const longFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** 2027-01-04 becomes "Monday 4 January". */
export const showLongDay = (date: LocalDate): string => longFormat.format(new Date(`${date}T00:00:00Z`)).replace(',', '');
/** 2027-01-04 becomes "January 2027". */
export const showMonth = (date: LocalDate): string => monthFormat.format(new Date(`${date}T00:00:00Z`));
