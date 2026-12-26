import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { html } from '../src/web/html.ts';
import { matchPath } from '../src/web/http.ts';
import { markdown } from '../src/web/markdown.ts';

const ATTACK = '<img src=x onerror="alert(1)">';

test('every value is escaped, and only html itself can add markup', () => {
	assert.equal(html`<p title="${ATTACK}">${ATTACK}</p>`.text, '<p title="&lt;img src=x onerror=&quot;alert(1)&quot;&gt;">&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p>');
	assert.equal(html`<ul>${['a', 'b & c'].map((item) => html`<li>${item}</li>`)}</ul>`.text, '<ul><li>a</li><li>b &amp; c</li></ul>');
	assert.equal(html`${0}|${false}|${null}|${undefined}|${"it's"}`.text, '0||||it&#39;s');
});

test('Markdown shows HTML as text and only links to https', () => {
	assert.equal(markdown(ATTACK).text, '<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p>');
	assert.equal(markdown('`<b>` and **<i>**').text, '<p><code>&lt;b&gt;</code> and <strong>&lt;i&gt;</strong></p>');
	assert.doesNotMatch(markdown('[click](javascript:alert(1)) [x](http://a.b) [y](data:text/html,x)').text, /<a/);
	assert.match(markdown('[docs](https://nodejs.org/learn)').text, /<a href="https:\/\/nodejs\.org\/learn" target="_blank" rel="noopener noreferrer">docs<\/a>/);
	assert.doesNotMatch(markdown('[x](https://a.b/"onmouseover="alert(1))').text, /"onmouseover/);
});

test('Markdown knows paragraphs, lists, headings and code', () => {
	const source = '# Title\nFirst line\nsecond line\n\n- one\n- **two**\n\n1. first\n2. second\n\n```js\nif (a < b) {\n\n- not a list\n}\n```\nend';
	assert.equal(
		markdown(source).text,
		'<h3>Title</h3><p>First line second line</p><ul><li>one</li><li><strong>two</strong></li></ul><ol><li>first</li><li>second</li></ol><pre><code>if (a &lt; b) {\n\n- not a list\n}</code></pre><p>end</p>'
	);
	assert.equal(markdown('```\nnever closed').text, '<pre><code>never closed</code></pre>');
	assert.equal(markdown('\r\n\r\n').text, '');
});

test('Markdown knows tables, and only with a line of dashes under the first row', () => {
	assert.equal(
		markdown('Before\n\n| Work | Due |\n| --- | ---: |\n| **Quiz** | <b> |\n| Lab | |\nafter').text,
		'<p>Before</p><div class="scroll"><table><thead><tr><th>Work</th><th>Due</th></tr></thead><tbody><tr><td><strong>Quiz</strong></td><td>&lt;b&gt;</td></tr><tr><td>Lab</td><td></td></tr></tbody></table></div><p>after</p>'
	);
	assert.equal(markdown('| a | b |').text, '<p>| a | b |</p>');
	assert.equal(markdown('a || b\n| c |').text, '<p>a || b | c |</p>');
});

test('whatever I type, no tag of my own gets through', () => {
	const pieces = ['<script>', '</code>', '`', '**', '```\n', '\n', '- ', '1. ', '# ', '[', '](https://a.b', ')', '"', "'", '&', 'word ', '<a href="', '>', '\n| a | b |\n| --- | --- |\n', '| '];
	// A small generator with a fixed seed, so a failure can be repeated
	let seed = 42;
	const next = (max: number): number => (seed = (seed * 48_271) % 2_147_483_647) % max;
	for (let round = 0; round < 3_000; round++) {
		const source = Array.from({ length: 1 + next(14) }, () => pieces[next(pieces.length)]).join('');
		const left = markdown(source).text.replace(/<\/?(p|ul|ol|li|h3|pre|code|strong|table|thead|tbody|tr|th|td)>|<div class="scroll">|<\/div>|<a href="https:\/\/[^"<>]*" target="_blank" rel="noopener noreferrer">|<\/a>/g, '');
		assert.doesNotMatch(left, /[<>"]/, JSON.stringify(source));
	}
});

test('an ID in an address can only have letters, digits and dashes', () => {
	assert.deepEqual(matchPath('/quizzes/:id', '/quizzes/t1-node-quiz-1'), { id: 't1-node-quiz-1' });
	assert.deepEqual(matchPath('/api/attempts/:attempt/answers/:item', '/api/attempts/a--1/answers/q2'), { attempt: 'a--1', item: 'q2' });
	for (const path of ['/quizzes/', '/quizzes/..', '/quizzes/%2e%2e', '/quizzes/a/b', '/quizzes/a.b', '/quizzes/$ne', `/quizzes/${'a'.repeat(101)}`, '/labs/a']) assert.equal(matchPath('/quizzes/:id', path), null, path);
});

test('pages and the API only use services, never the database or the answer keys', async () => {
	const web = join(import.meta.dirname, '../src/web');
	const files = [...(await readdir(join(web, 'pages'))).map((name) => `pages/${name}`), ...(await readdir(web)).filter((name) => name.endsWith('.ts') && name !== 'server.ts')];
	assert.ok(files.length > 10);
	for (const name of files) {
		const source = await readFile(join(web, name), 'utf8');
		const loaded = [...source.matchAll(/^import (?!type )[^;]* from '([^']+)'/gm)].map((match) => match[1] ?? '');
		assert.deepEqual(loaded.filter((path) => path.includes('/db/') || path === 'mongodb'), [], name);
		assert.doesNotMatch(source, /\.store\b|\.keys\b(?!\()/, name);
	}
	const app = await readFile(join(web, 'server.ts'), 'utf8');
	assert.doesNotMatch(app, /openai|anthropic|https?:\/\/(?!campus)/, 'no AI and no outside service');
});
