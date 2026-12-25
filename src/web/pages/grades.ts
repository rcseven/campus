import { PASS, type Part, type PartResult } from '../../rules/grades.ts';
import { showDay, showTime } from '../../rules/time.ts';
import { currentTerm } from '../../services/campus.ts';
import { reportCard, type ReportCard, type SubjectCard } from '../../services/grades.ts';
import { closeExpired, type WorkView } from '../../services/work.ts';
import { html, type Html } from '../html.ts';
import { page, type Reply, type Visit } from '../http.ts';
import { layout } from '../layout.ts';
import { count, score, workPath } from '../parts.ts';
import { lostPoints } from './work.ts';

const PARTS: Readonly<Record<Part, string>> = { quiz: 'Quizzes', lab: 'Graded labs', assignment: 'Assignments', midterm: 'Midterm exam', final: 'Final exam' };

const partRow = ({ part, weight, counted, planned, average }: PartResult): Html => html`<tr>
	<th scope="row">${PARTS[part]}</th>
	<td class="number">${weight}%</td>
	<td class="number">${counted} of ${planned}</td>
	<td class="number">${score(average)}</td>
	<td class="wide">${average !== null && html`<meter min="0" max="100" low="75" high="75" optimum="100" value="${average / 100}">${score(average)}</meter>`}</td>
</tr>`;

/** What still stands between me and a pass. */
function verdict({ result }: SubjectCard, ended: boolean): Html | false {
	if (result.grade !== null) return html`<p class="notice ${result.passed ? 'good' : 'bad'}">Final grade ${score(result.grade)}. ${result.passed ? 'Passed.' : 'Failed. A pass needs 75 in total, 75 on the hands-on final, and every lab handed in.'}</p>`;
	if (ended && result.waiting.length > 0) return html`<p class="notice warn">No final grade yet. ${count(result.waiting.length, 'piece', 'pieces')} of work still wait for a grade or for the questions.</p>`;
	return result.total !== null && result.total < PASS && html`<p class="notice warn">Below 75, so this would be a fail today.</p>`;
}

const gradedWork = (view: WorkView, timeZone: string): Html | false =>
	view.grade !== null &&
	html`<li>
		<details>
			<summary><span>${view.work.title}</span><span class="muted">${showTime(view.grade.gradedAt, timeZone)}</span><strong class="number">${score(view.grade.score)}</strong></summary>
			${lostPoints(view)}
			<p><a href="${workPath(view.work)}">See your answers, or appeal</a></p>
		</details>
	</li>`;

const subjectSection = (card: SubjectCard, ended: boolean, timeZone: string): Html => {
	const { subject, result, works, zeros, attendance } = card;
	const graded = works.filter(({ grade }) => grade !== null).toSorted((a, b) => (b.grade?.gradedAt.getTime() ?? 0) - (a.grade?.gradedAt.getTime() ?? 0));
	return html`<section id="${subject.key}" class="subject" aria-labelledby="${subject.key}-title">
		<header>
			<h2 id="${subject.key}-title">${subject.name}</h2>
			<p><strong class="big">${score(result.total)}</strong> <span class="muted">${count(subject.units, 'unit')}</span></p>
		</header>
		${verdict(card, ended)}
		<table>
			<thead><tr><th scope="col">Part</th><th scope="col" class="number">Weight</th><th scope="col" class="number">Graded</th><th scope="col" class="number">Average</th><td class="wide"></td></tr></thead>
			<tbody>${result.parts.map(partRow)}</tbody>
		</table>
		<p class="muted">
			${count(attendance.attended, 'class', 'classes')} attended, ${count(attendance.absent + attendance.missed, 'absence')}, ${attendance.moved} moved, ${attendance.planned} to come.
		</p>
		${graded.length > 0 && html`<h3>Graded work</h3><ul class="graded">${graded.map((view) => gradedWork(view, timeZone))}</ul>`}
		${zeros.length > 0 &&
		html`<h3>Not handed in, counts as zero</h3>
			<ul>${zeros.map(({ work }) => html`<li><a href="${workPath(work)}">${work.title}</a>${work.kind === 'lab' && ', still open'}</li>`)}</ul>
			${zeros.some(({ work }) => work.kind === 'lab') && html`<p class="hint">You need every lab to pass the subject, so hand them in even for zero points.</p>`}`}
	</section>`;
};

function summary(card: ReportCard): Html {
	const { standing } = card;
	if (standing?.average) {
		const advice = standing.stopNewMaterial ? ' Two subjects failed, so no new material until they are fixed.' : standing.lightenNextTerm ? ' That is worse than 2.50, so the next term gets lighter.' : '';
		return html`<p class="lead">General average ${score(standing.average)}, weighted by units.${advice}</p>`;
	}
	return html`<p class="lead">${card.average === null ? 'No grades yet. The first quiz and lab start them.' : html`Average so far <strong class="big">${score(card.average)}</strong>, weighted by units.`} You pass a subject with 75.00.</p>`;
}

export async function gradesPage({ campus }: Visit): Promise<Reply> {
	const { problems } = await closeExpired(campus);
	const term = await currentTerm(campus);
	const card = term && (await reportCard(campus, term));
	return page(
		layout({
			title: 'Grades',
			path: '/grades',
			main: html`<header class="page-head">
					<h1>${card ? `Report card, term ${card.term.term}` : 'Report card'}</h1>
					${card ? html`<p>${showDay(card.term.startsOn)} to ${showDay(card.term.endsOn)}</p>${summary(card)}` : html`<p class="lead">No term is planned yet.</p>`}
				</header>
				${problems.map((problem) => html`<p class="notice bad">${problem}</p>`)} ${card && card.subjects.map((subject) => subjectSection(subject, card.ended, campus.config.timeZone))}`
		})
	);
}
