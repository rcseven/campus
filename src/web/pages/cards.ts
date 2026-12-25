import { showDay } from '../../rules/time.ts';
import { dueCards, nextCards } from '../../services/cards.ts';
import { html, type Html } from '../html.ts';
import { page, type Reply, type Visit } from '../http.ts';
import { layout } from '../layout.ts';
import { markdown } from '../markdown.ts';
import { count } from '../parts.ts';

/** The answer is on the page from the start. It's my own card, so there is nothing to protect. */
const card = (item: Awaited<ReturnType<typeof dueCards>>[number], index: number): Html => html`<article class="card" data-card="${item.id}" ${index > 0 && html`hidden`}>
	${item.kind === 'sql' && html`<p class="kind kind-class">SQL problem</p>`}
	<div class="front" tabindex="-1">${markdown(item.front)}</div>
	${item.kind === 'sql' &&
	html`<label for="sql-${item.id}">Write your query first. It's only for comparing, so it isn't saved</label>
		<textarea id="sql-${item.id}" class="code" rows="4" spellcheck="false" autocapitalize="off"></textarea>`}
	<button type="button" class="button" data-show>Show the answer <kbd>Space</kbd></button>
	<div class="back" hidden>
		${markdown(item.back)}
		<p class="actions"><button type="button" data-right="false">I didn't know it <kbd>1</kbd></button> <button type="button" data-right="true">I knew it <kbd>2</kbd></button></p>
	</div>
</article>`;

export async function cardsPage({ campus }: Visit): Promise<Reply> {
	const [cards, next] = await Promise.all([dueCards(campus), nextCards(campus)]);
	const done = html`<p>${next ? `Next review: ${count(next.count, 'card')} on ${showDay(next.date)}.` : 'New cards come from your lessons.'}</p>`;
	return page(
		layout({
			title: 'Cards',
			path: '/cards',
			scripts: ['cards.js'],
			main: html`<header class="page-head">
					<h1>Review cards</h1>
					<p class="lead">
						${cards.length === 0 ? 'No cards are due today.' : html`Card <span id="card-number">1</span> of ${cards.length}. Say the answer out loud before you look.`}
					</p>
				</header>
				${cards.length === 0 ? done : html`<div id="cards">${cards.map(card)}</div>`}
				<section id="cards-done" hidden>
					<h2 tabindex="-1">Done for today</h2>
					<p><span id="cards-right">0</span> of ${cards.length} known. A card you didn't know comes back tomorrow.</p>
					<p><a class="button" href="/">Back to Today</a></p>
				</section>`
		})
	);
}
