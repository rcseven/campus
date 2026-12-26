/** The timetable is 8 hours 45 minutes a week. This is well above it. */
export const MANY_HOURS = 12;
export const MANY_ABSENCES = 3;
export const MANY_LATE = 3;

export interface Load {
	minutesThisWeek: number;
	/** In the last 14 days. */
	absences: number;
	late: number;
}

/** Signs that the course takes too much from sleep and family time. */
export function overloadSigns({ minutesThisWeek, absences, late }: Load): string[] {
	const signs: string[] = [];
	if (minutesThisWeek > MANY_HOURS * 60) signs.push(`${Math.floor(minutesThisWeek / 60)} hours of study this week`);
	if (absences >= MANY_ABSENCES) signs.push(`${absences} missed classes in two weeks`);
	if (late >= MANY_LATE) signs.push(`${late} pieces of late work in two weeks`);
	return signs;
}
