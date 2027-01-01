// Shows answers in a real browser, and checks that nothing in them reaches
// another site on its own while the usual formatting stays.
// Needs Chrome: node scripts/check-safe-html.mjs
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { build } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
const output = await build({
	configFile: false,
	logLevel: 'error',
	build: { write: false, lib: { entry: path.join(root, 'src/lib/safe-html.ts'), formats: ['es'], fileName: 'a' } }
});
const code = [output].flat()[0].output[0].code;

const reached = [];
const outside = http.createServer((req, res) => {
	reached.push(req.url);
	res.end();
});
await new Promise((resolve) => outside.listen(0, '127.0.0.1', resolve));
const evil = `http://127.0.0.1:${outside.address().port}`;

const answer = `# Titre

**gras** et [lien](https://exemple.fr/a)

| a | b |
|---|---|
| 1 | 2 |

- [x] fait

![photo](${evil}/markdown)
<img src="${evil}/html" srcset="${evil}/srcset 2x">
<img src="/api/conversations/c/download-image?url=${evil}/proxy">
<div style="background:url(${evil}/style)">texte</div>
<svg><image href="${evil}/svg"/></svg>
<video src="${evil}/video" poster="${evil}/poster"></video>
<input type="image" src="${evil}/input">
<style>body{background:url(${evil}/css)}</style>
<iframe src="${evil}/iframe"></iframe>
<table background="${evil}/table"><tr><td>x</td></tr></table>

![fichier](/api/conversations/c/download?path=graphique.png)

<div class="mermaid-placeholder" data-mermaid-index="0">schema</div>
`;
const policy = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(fs.readFileSync(path.join(root, 'src/app.html'), 'utf8'))?.[0];
const page = `<!doctype html><head><meta charset="utf-8">${policy}</head><body><main></main><script type="module">
import { markdownToSafeHtml } from '/code.js';
document.querySelector('main').innerHTML = markdownToSafeHtml(${JSON.stringify(answer).replace(/</g, '\\u003c')});
// What the policy of the page stops by itself, even without the cleaning.
new Image().src = '${evil}/policy';
</script></body>`;
const site = http.createServer((req, res) => {
	res.setHeader('content-type', req.url === '/code.js' ? 'text/javascript' : 'text/html');
	res.end(req.url === '/code.js' ? code : req.url === '/' ? page : '');
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));

const html = await new Promise((resolve, reject) =>
	execFile(
		process.env.CHROME ?? 'google-chrome',
		['--headless=new', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=4000', '--dump-dom', `http://127.0.0.1:${site.address().port}/`],
		{ timeout: 60_000, maxBuffer: 1e7 },
		(error, stdout) => (error ? reject(error) : resolve(stdout))
	)
);
const shown = /<main>([\s\S]*?)<\/main>/.exec(html)?.[1] ?? '';
const problems = reached.map((url) => `reached another site: ${url}`);
for (const expected of ['<h1>Titre</h1>', '<strong>gras</strong>', 'href="https://exemple.fr/a"', '<td>1</td>', 'type="checkbox"', `href="${evil}/markdown"`, '/download?path=graphique.png"', 'data-mermaid-index="0"', 'class="mermaid-placeholder"', 'texte'])
	if (!shown.includes(expected)) problems.push(`missing: ${expected}`);
if (/<(?:iframe|svg|video|style)|download-image\?url=[^"]*"[^>]*>(?!\/)/.test(shown.replace(/<a [^>]*>/g, ''))) problems.push('something forbidden is still there');
if (!policy) problems.push('app.html has no policy');
if (problems.length > 0) {
	console.error(problems.join('\n'), '\n', shown);
	process.exit(1);
}
console.log('Answers are shown safely');
process.exit(0);
