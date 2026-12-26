import { calendarText } from '../../services/calendar.ts';
import type { Route } from '../http.ts';
import { calendarPage } from './calendar.ts';
import { cardsPage } from './cards.ts';
import { gradesPage } from './grades.ts';
import { rulesPage } from './rules.ts';
import { todayPage } from './today.ts';
import { taskPage, tasksPage, testPage, testsPage } from './work.ts';

export const pages: Route[] = [
	{ method: 'GET', path: '/', run: todayPage },
	{ method: 'GET', path: '/calendar', run: calendarPage },
	{ method: 'GET', path: '/cards', run: cardsPage },
	{ method: 'GET', path: '/quizzes', run: testsPage },
	{ method: 'GET', path: '/quizzes/:id', run: testPage },
	{ method: 'GET', path: '/labs', run: tasksPage },
	{ method: 'GET', path: '/labs/:id', run: taskPage },
	{ method: 'GET', path: '/grades', run: gradesPage },
	{ method: 'GET', path: '/rules', run: rulesPage },
	{
		method: 'GET',
		path: '/calendar.ics',
		run: async ({ campus }) => ({ status: 200, type: 'text/calendar; charset=utf-8', body: (await calendarText(campus)).text, headers: { 'Content-Disposition': 'attachment; filename="study.ics"' } })
	}
];
