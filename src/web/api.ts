import { UserError } from '../config.ts';
import { log } from '../log.ts';
import { reviewDay } from '../rules/cards.ts';
import type { BusyReason } from '../rules/schedule.ts';
import { clockTime, showDay } from '../rules/time.ts';
import { confirmBusy, freeAgain, PlanChanged, previewBusy, undoBusy, type BusyForm } from '../services/busy.ts';
import { saveCalendar } from '../services/calendar.ts';
import { dataVersion, type Campus } from '../services/campus.ts';
import { answerCard } from '../services/cards.ts';
import { runCheck } from '../services/checks.ts';
import { askQuestion } from '../services/journal.ts';
import { appealGrade, getWork, saveAnswer, startWork, submitWork } from '../services/work.ts';
import { readText } from './guard.ts';
import { HttpError, json, type Reply, type Route, type Visit } from './http.ts';
import { planPreview } from './pages/calendar.ts';
import { checkResult, workPath } from './parts.ts';

type Body = Visit['body'];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The rules check the dates and hours again. This only makes sure that every part has the right type. */
function readBusy(body: Body): BusyForm {
	const hours = isObject(body['hours']) ? body['hours'] : null;
	const choices = Object.entries(isObject(body['choices']) ? body['choices'] : {}).map(([eventId, value]): [string, Date] => {
		const at = new Date(typeof value === 'string' ? value : '');
		if (Number.isNaN(at.getTime())) throw new HttpError(400, 'Pick one of the free slots');
		return [eventId, at];
	});
	return {
		from: readText(body, 'from'),
		to: readText(body, 'to'),
		hours: hours && { from: readText(hours, 'from'), to: readText(hours, 'to') },
		repeatUntil: readText(body, 'repeatUntil') || null,
		reason: readText(body, 'reason') as BusyReason,
		note: readText(body, 'note', 500),
		choices: Object.fromEntries(choices)
	};
}

/** The change is already in the database, so a problem with the file must not look like a failed save. */
async function updateCalendarFile(campus: Campus): Promise<string> {
	try {
		await saveCalendar(campus);
		return '';
	} catch (error) {
		log.error('calendar.ics not written', error);
		return '. The change is saved, but calendar.ics could not be written. Run: ./study calendar';
	}
}

const preview = async ({ campus, body }: Visit): Promise<Reply> => {
	const plan = await previewBusy(campus, readBusy(body));
	return json({ html: planPreview(plan, campus.config.timeZone).text, fingerprint: plan.fingerprint });
};

const confirm = async ({ campus, body }: Visit): Promise<Reply> => {
	const form = readBusy(body);
	try {
		const { changeId } = await confirmBusy(campus, form, readText(body, 'fingerprint'));
		await updateCalendarFile(campus);
		return json({ go: `/calendar?view=${body['view'] === 'week' ? 'week' : 'month'}&date=${form.from}&change=${changeId}` });
	} catch (error) {
		if (!(error instanceof PlanChanged)) throw error;
		return json({ html: planPreview(error.plan, campus.config.timeZone).text, fingerprint: error.plan.fingerprint }, `${error.message}.`, 409);
	}
};

const undo = async ({ campus, params }: Visit): Promise<Reply> => {
	await undoBusy(campus, params['id'] ?? '');
	return json(null, `Undone. Your schedule is as it was before${await updateCalendarFile(campus)}`);
};

const free = async ({ campus, params }: Visit): Promise<Reply> => {
	const { movedBack, why } = await freeAgain(campus, params['id'] ?? '');
	return json(null, `${movedBack ? 'You are free again, and the classes are back where they were' : `The busy time is gone, and the classes stay where they are. ${why}`}${await updateCalendarFile(campus)}`);
};

const answer = async ({ campus, params, body }: Visit): Promise<Reply> => {
	if (typeof body['right'] !== 'boolean') throw new HttpError(400, 'Say if you knew it');
	const card = await answerCard(campus, params['id'] ?? '', body['right']);
	return json(null, `Saved. Next review on ${showDay(reviewDay(card))}`);
};

const start = async ({ campus, params }: Visit): Promise<Reply> => {
	const id = params['id'] ?? '';
	await startWork(campus, id);
	return json({ go: workPath((await getWork(campus, id)).work) });
};

/** The page shows "Saved" only after this answer, so it never says so too early. */
const save = async ({ campus, params, body }: Visit): Promise<Reply> => {
	const { savedAt, read } = await saveAnswer(campus, params['attempt'] ?? '', params['item'] ?? '', readText(body, 'value', 20_000));
	return json({ savedAt: clockTime(savedAt, campus.config.timeZone), note: read?.text ?? '', isUnclear: read?.isNumber === false });
};

const submit = async ({ campus, params }: Visit): Promise<Reply> => {
	const { work, waiting } = await submitWork(campus, params['id'] ?? '');
	return json({ go: workPath(work) }, waiting > 0 ? 'Handed in. The open answers wait for grading' : 'Handed in');
};

/** The browser only sends the ID of the lab. Which script runs is in the database. */
const check = async ({ campus, params }: Visit): Promise<Reply> => {
	const { work, state } = await getWork(campus, params['id'] ?? '');
	if (state !== 'running') throw new UserError(`Start ${work.title} first`);
	const result = await runCheck(campus, work);
	return json({ html: checkResult(result, campus.config.timeZone).text });
};

const appeal = async ({ campus, params, body }: Visit): Promise<Reply> => {
	await appealGrade(campus, params['id'] ?? '', readText(body, 'text', 5_000));
	return json(null, 'Your appeal is in the inbox');
};

const question = async ({ campus, body }: Visit): Promise<Reply> => {
	await askQuestion(campus, readText(body, 'text', 5_000), readText(body, 'about') || null);
	return json(null, 'Your question is in the inbox');
};

/** For the host, and for ./study to see that this app runs. Reads one row, so it also notices a dead database. */
const health = async ({ campus }: Visit): Promise<Reply> => {
	return json({ app: 'campus', dataVersion: await dataVersion(campus) });
};

export const api: Route[] = [
	{ method: 'POST', path: '/api/busy/preview', run: preview },
	{ method: 'POST', path: '/api/busy/confirm', run: confirm },
	{ method: 'POST', path: '/api/busy/:id/free', run: free },
	{ method: 'POST', path: '/api/changes/:id/undo', run: undo },
	{ method: 'POST', path: '/api/cards/:id/answer', run: answer },
	{ method: 'POST', path: '/api/work/:id/start', run: start },
	{ method: 'POST', path: '/api/work/:id/submit', run: submit },
	{ method: 'POST', path: '/api/work/:id/check', run: check },
	{ method: 'POST', path: '/api/work/:id/appeal', run: appeal },
	{ method: 'POST', path: '/api/questions', run: question },
	{ method: 'PUT', path: '/api/attempts/:attempt/answers/:item', run: save },
	{ method: 'GET', path: '/healthz', run: health }
];
