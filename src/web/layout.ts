import { html, type Html } from './html.ts';
import type { PublicFile } from './static.ts';

const ICONS = {
	today: html`<path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z" />`,
	calendar: html`<path d="M5 6.5h14V20H5zM5 10.5h14M9 4v4M15 4v4" />`,
	cards: html`<path d="M4 9h11v11H4zM8 9V4h12v11h-5" />`,
	quizzes: html`<path d="M5 4h14v16H5zM8 9l1.5 1.5L12 8M14.5 9.5H16M8 15l1.5 1.5L12 14M14.5 15.5H16" />`,
	labs: html`<path d="M9.5 4h5M10.5 4v5.5L5.5 18.6A1 1 0 0 0 6.4 20h11.2a1 1 0 0 0 .9-1.4l-5-9.1V4M8.3 14.5h7.4" />`,
	grades: html`<path d="M6 20v-8M12 20V5M18 20v-5" />`,
	rules: html`<path d="M19 17V4H7a2 2 0 0 0-2 2v12.5M19 17H6.5a1.5 1.5 0 0 0 0 3H19zM9 8h6M9 11h4" />`
};

const NAV = [
	{ path: '/', name: 'Today', icon: ICONS.today },
	{ path: '/calendar', name: 'Calendar', icon: ICONS.calendar },
	{ path: '/cards', name: 'Cards', icon: ICONS.cards },
	{ path: '/quizzes', name: 'Quizzes', icon: ICONS.quizzes },
	{ path: '/labs', name: 'Labs', icon: ICONS.labs },
	{ path: '/grades', name: 'Grades', icon: ICONS.grades },
	{ path: '/rules', name: 'Rules', icon: ICONS.rules }
] as const;

interface PageParts {
	title: string;
	/** The page in the menu this one belongs to. */
	path: (typeof NAV)[number]['path'];
	main: Html;
	scripts?: PublicFile[];
	/** Uses the whole width of a large screen. */
	wide?: boolean;
	/** Hides the menu while a test is running, so one wrong tap doesn't leave the page. */
	focus?: boolean;
}

/** The browser shows a page only when its scripts are ready, so nothing that I type or press too early gets lost. */
export const layout = ({ title, path, main, scripts = [], wide = false, focus = false }: PageParts): Html => html`<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<title>${title} · Campus</title>
		<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
		<meta name="color-scheme" content="light dark" />
		<link rel="icon" href="/public/icon.svg" type="image/svg+xml" />
		<link rel="stylesheet" href="/public/app.css" />
		${['app.js', ...scripts].map((file) => html`<script type="module" blocking="render" src="/public/${file}"></script>`)}
	</head>
	<body class="${focus && 'focus'}">
		<a class="skip" href="#main">Skip to the content</a>
		${!focus &&
		html`<header class="top">
			<a class="brand" href="/">Campus</a>
			<nav aria-label="Pages">
				${NAV.map(
					(item) =>
						html`<a href="${item.path}" ${item.path === path && html`aria-current="page"`}><svg viewBox="0 0 24 24" aria-hidden="true">${item.icon}</svg><span>${item.name}</span></a>`
				)}
			</nav>
		</header>`}
		<main id="main" class="${wide && 'wide'}" tabindex="-1">
			<noscript><p class="notice bad">This page needs JavaScript. Without it, no answer is saved.</p></noscript>
			${main}
		</main>
		<p id="message" role="status" hidden></p>
	</body>
</html>`;

const TITLES: Readonly<Record<number, string>> = { 403: 'Not allowed', 404: 'Not found', 503: 'The database is not running' };

/** Doesn't read anything, because the database can be the thing that is broken. */
export const errorPage = (status: number, message: string): Html =>
	layout({
		title: TITLES[status] ?? 'Something broke',
		path: '/',
		main: html`<header class="page-head">
				<h1>${TITLES[status] ?? 'Something broke'}</h1>
				<p class="lead">${message}</p>
			</header>
			<p><a class="button" href="">Try again</a></p>`
	});
