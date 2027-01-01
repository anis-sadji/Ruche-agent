// Compares the translation files with the keys used in the code.
//   npm run check:locales           fails if a used key is missing in a language,
//                                   and lists the keys that nothing uses
//   npm run check:locales -- --fix  removes the keys that nothing uses
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..', '..');
const localesDir = path.join(root, 'frontend-svelte', 'static', 'locales');
const SOURCES = ['frontend-svelte/src', 'backend-node'];
const SKIPPED = new Set(['node_modules', 'dist', 'models', 'embedding', 'ocr-cache', 'vendor']);

function sourceFiles(dir) {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : sourceFiles(full);
		return /\.(ts|js|svelte|html)$/.test(entry.name) ? [full] : [];
	});
}
const code = SOURCES.flatMap((dir) => sourceFiles(path.join(root, dir)))
	.map((file) => fs.readFileSync(file, 'utf8'))
	.join('\n')
	.replace(/^\s*\/\/.*$/gm, '');

// Keys look like SETTINGS$SAVED. Some are built from a prefix, such as
// `MCP$DESC_${name}`: every key that starts with one of these is kept.
const KEY = '[A-Z][A-Z0-9_]*(?:\\$[A-Z0-9_]+)+';
const literalKeys = new Set([...code.matchAll(new RegExp(`(['"\`])(${KEY})\\1`, 'g'))].map((m) => m[2]));
const prefixes = [...new Set([...code.matchAll(/([A-Z][A-Z0-9_]*\$[A-Z0-9_$]*)\$\{/g)].map((m) => m[1]))];
const isUsed = (key) => code.includes(key) || prefixes.some((prefix) => key.startsWith(prefix));

const fix = process.argv.includes('--fix');
let missingCount = 0;
const unused = new Set();
for (const language of fs.readdirSync(localesDir)) {
	const file = path.join(localesDir, language, 'translation.json');
	const content = fs.readFileSync(file, 'utf8');
	const translations = JSON.parse(content);

	const missing = [...literalKeys].filter((key) => !(key in translations));
	missingCount += missing.length;
	if (missing.length > 0) console.error(`${language}: missing ${missing.join(', ')}`);

	const unusedHere = Object.keys(translations).filter((key) => !isUsed(key));
	unusedHere.forEach((key) => unused.add(key));
	if (fix && unusedHere.length > 0) {
		unusedHere.forEach((key) => delete translations[key]);
		fs.writeFileSync(file, JSON.stringify(translations, null, 2) + (content.endsWith('\n') ? '\n' : ''));
	}
}

if (unused.size > 0) console.log(`${unused.size} unused key(s)${fix ? ' removed' : `: ${[...unused].join(', ')}`}`);
else console.log('No unused key.');
if (missingCount > 0) process.exit(1);
