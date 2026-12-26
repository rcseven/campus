import { GUIDES, search, type Guide } from '../../rules/guide.ts';
import { handbook, type Section } from '../../services/handbook.ts';
import { html, type Html } from '../html.ts';
import { page, type Reply, type Visit } from '../http.ts';
import { layout } from '../layout.ts';
import { inline, markdown } from '../markdown.ts';

const EXAMPLES = ['busy', 'sick', 'vacation', 'study ahead', 'early exam', 'late', 'retake'];
const LONGEST_QUESTION = 200;

const list = (name: string, kind: 'do' | 'dont', lines: readonly string[]): Html => html`<div class="${kind}">
	<h4>${name}</h4>
	<ul>${lines.map((line) => html`<li>${inline(line)}</li>`)}</ul>
</div>`;

const guide = (item: Guide, open: boolean): Html => html`<details class="rule" id="${item.id}" ${open && html`open`}>
	<summary><h3>${item.title}</h3></summary>
	<p class="answer-short">${inline(item.answer)}</p>
	<div class="dos">${list('Do', 'do', item.dos)} ${list("Don't", 'dont', item.donts)}</div>
	${(item.page || item.command) && html`<p class="actions">${item.page && html`<a class="button" href="${item.page.path}">${item.page.name}</a>`} ${item.command && html`<button type="button" class="quiet" data-copy="${item.command}">Copy ${item.command}</button>`}</p>`}
</details>`;

const section = ({ title, text }: Section, open: boolean): Html => html`<details class="rule" ${open && html`open`}>
	<summary><h3>${title}</h3></summary>
	${markdown(text)}
</details>`;

const guides = GUIDES.flatMap((group) => group.guides).map((item) => ({ ...item, text: [item.answer, ...item.dos, ...item.donts].join(' ') }));

function everything(book: Awaited<ReturnType<typeof handbook>>): Html {
	return html`${GUIDES.map((group) => html`<section><h2>${group.name}</h2>${group.guides.map((item) => guide(item, false))}</section>`)}
		<section>
			<h2>The full handbook</h2>
			${book ? html`${markdown(book.intro)} ${book.sections.map((item) => section(item, false))}` : html`<p class="muted">handbook.md is not in the course folder, so only the short rules are here.</p>`}
		</section>`;
}

/** The best answer is open already. The others only show their title. */
const results = (found: readonly Guide[], inBook: readonly Section[]): Html => html`${found.length > 0 && html`<section><h2>What to do</h2>${found.map((item, index) => guide(item, index === 0))}</section>`}
	${inBook.length > 0 && html`<section><h2>In the handbook</h2>${inBook.map((item, index) => section(item, found.length === 0 && index === 0))}</section>`}`;

export async function rulesPage({ campus, query }: Visit): Promise<Reply> {
	const book = await handbook(campus);
	const question = (query.get('q') ?? '').trim().slice(0, LONGEST_QUESTION);
	const found = search(guides, question);
	const inBook = search((book?.sections ?? []).map((item) => ({ ...item, words: '' })), question);
	const nothing = found?.length === 0 && inBook?.length === 0;
	return page(
		layout({
			title: 'Rules',
			path: '/rules',
			main: html`<div class="reading">
				<header class="page-head">
					<h1>Rules</h1>
					<p class="lead">What to do and what not to do, for each situation, and the full handbook.</p>
				</header>
				<form class="search" role="search" action="/rules">
					<label for="q">What happened, or what do you want to do?</label>
					<div><input id="q" name="q" type="search" value="${question}" maxlength="${LONGEST_QUESTION}" autocomplete="off" /> <button class="button">Search</button></div>
					<p class="hint">Try ${EXAMPLES.map((example, index) => html`${index > 0 && ', '}<a href="/rules?q=${encodeURIComponent(example)}">${example}</a>`)}.</p>
				</form>
				${nothing && html`<p class="notice" role="status">No rule matches “${question}”. Try another word, or <a href="/#inbox">ask your professor</a>. Here are all the rules.</p>`}
				${found && inBook && !nothing ? html`${results(found, inBook)}<p><a href="/rules">Show all the rules</a></p>` : everything(book)}
			</div>`
		})
	);
}
