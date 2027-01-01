<script lang="ts">
	import { marked } from 'marked';
	import DOMPurify from 'dompurify';
	import { _ } from 'svelte-i18n';
	import Icon from './Icon.svelte';
	import { buildChartSvg, type ChartSpec } from '$lib/chart-svg';
	import { openLightbox } from '$lib/lightbox.svelte';
	import { openFile } from '$lib/api/runtime';
	import { displayErrorToast } from '$lib/toast.svelte';

	// streaming: true while this text is still arriving token-by-token (the
	// live reply bubble in ConversationScreen.svelte). Re-rendering a Mermaid
	// diagram against a partial, constantly-changing definition on every
	// delta was the actual cause of a flickering/deforming diagram and,
	// worse, Mermaid 11's own error path (a baked-in "bomb" SVG for invalid
	// syntax, not a JS exception -- see renderMermaidBlocks) flashing on
	// screen mid-stream, which could even end up in a manual text selection
	// if someone copied a paragraph at the wrong moment. Diagrams now only
	// render once, after the message is finalized.
	let {
		text,
		streaming = false,
		conversationId
	}: { text: string; streaming?: boolean; conversationId?: string } = $props();

	marked.setOptions({ breaks: true, gfm: true });

	// Swapping the raw code block out for a placeholder *after* {@html html}
	// already painted it (a DOM patch in the $effect further down) still let
	// the raw DSL flash on screen for a frame -- verified live, an actual
	// complaint, not a theoretical race. Doing the replacement here, on the
	// markdown source itself before marked ever turns it into a <pre><code>
	// block, means the raw text never enters the DOM in the first place:
	// matches an unterminated fence too (still streaming in, no closing
	// ``` yet), not just a complete one.
	// A raw <div>, not `> quoted text` -- CommonMark passes a block-level
	// HTML element straight through untouched (DOMPurify still sanitizes it
	// afterwards), which gives this a distinct, precisely-targetable class
	// instead of having to guess "is this blockquote the placeholder or a
	// genuine one-line quote the model actually wrote" from DOM shape alone.
	//
	// Applied unconditionally, not just while streaming -- a *loaded* past
	// conversation renders every one of its messages fresh on mount too, and
	// without this the same raw-DSL-then-diagram flash showed up there as
	// well (verified live: reopening an old conversation with a diagram in
	// it, every time, not just mid-generation). The raw definition text is
	// captured into `mermaidDefinitions` here rather than read back out of
	// the DOM later, since it no longer ends up in the DOM as text at all.
	const parsedMermaid = $derived.by(() => {
		const definitions: string[] = [];
		const replaced = text.replace(/```mermaid\n?([\s\S]*?)(```|$)/g, (_match, body: string) => {
			const index = definitions.length;
			definitions.push(body);
			return `\n\n<div class="mermaid-placeholder" data-mermaid-index="${index}">${$_('APP$DIAGRAM_GENERATING')}</div>\n\n`;
		});
		return { displayText: replaced, definitions };
	});

	// Charts (explicit request: "same behavior as the schemas") -- same
	// placeholder-before-markdown-parse trick as Mermaid above, chained on
	// its output so both fence types can appear in the same message. The
	// model writes a normal ```chart fenced block containing one JSON object
	// ({type, title, labels, series} -- see engine.ts's system prompt for the
	// exact shape), and renderChartBlocks below draws it with buildChartSvg
	// (pure, synchronous, no dynamic import needed unlike Mermaid).
	const parsedChart = $derived.by(() => {
		const definitions: string[] = [];
		const replaced = parsedMermaid.displayText.replace(/```chart\n?([\s\S]*?)(```|$)/g, (_match, body: string) => {
			const index = definitions.length;
			definitions.push(body);
			return `\n\n<div class="mermaid-placeholder" data-chart-index="${index}">${$_('APP$DIAGRAM_GENERATING')}</div>\n\n`;
		});
		return { displayText: replaced, definitions };
	});

	const html = $derived(
		typeof window === 'undefined'
			? ''
			: DOMPurify.sanitize(marked.parse(parsedChart.displayText, { async: false }) as string)
	);

	// Diagrams/schemas for explaining or planning something (explicit
	// request) -- the model writes a normal ```mermaid fenced code block
	// (marked already renders that as a plain <pre><code class="language-
	// mermaid">, same as any other language), and this replaces each one
	// with the actual rendered diagram after the markdown HTML lands in the
	// DOM. Runs as a DOM patch rather than through marked/DOMPurify's own
	// pipeline because mermaid needs a live render call, not just string
	// transformation -- `securityLevel: 'strict'` keeps mermaid's own text
	// escaping on for node labels, since this bypasses DOMPurify.
	let containerEl = $state<HTMLDivElement>();
	let mermaidInitialized = false;
	let renderId = 0;

	function downloadSvgFallback(svg: string, index: number, filenamePrefix: string) {
		const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
		const a = document.createElement('a');
		a.href = url;
		a.download = `${filenamePrefix}-${Date.now()}-${index}.svg`;
		a.click();
		URL.revokeObjectURL(url);
	}

	// PNG rather than SVG (explicit request) -- opens directly everywhere
	// (Word, e-mail, Explorer thumbnails) without needing an SVG-aware viewer.
	// Mermaid only gives us SVG, so this rasterizes it client-side: draw the
	// SVG into an off-screen <img>, then into a <canvas>, then export that.
	// 2x scale keeps thin diagram lines/text from looking blurry compared to
	// the on-screen vector version.
	//
	// Flowchart node labels render through an embedded <foreignObject> (plain
	// HTML, not SVG) whenever Mermaid's htmlLabels option is on -- rasterizing
	// that through <img>+<canvas> is exactly the combination known to throw a
	// SecurityError ("tainted canvas") in some Chromium builds despite the
	// image being entirely local, same-origin, non-external content. The
	// whole thing is wrapped so a failure anywhere still downloads *something*
	// (the raw SVG) rather than the button silently doing nothing.
	async function downloadDiagramAsPng(svg: string, index: number, filenamePrefix: string = 'diagramme') {
		try {
			// viewBox first, not the width/height attributes -- Mermaid sets
			// those to a responsive value like `width="100%"` for on-screen
			// display, and parseFloat("100%") silently evaluates to 100 (a
			// plausible-looking but completely wrong pixel width, mismatched
			// against the real height and squashing the whole export
			// horizontally -- verified live: a 100%-wide diagram exported at
			// literally 200px wide, half text-height, comically narrow).
			// viewBox is the coordinate box Mermaid actually laid the diagram
			// out in, so its aspect ratio is the real one.
			const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
			let width = 0;
			let height = 0;
			const viewBox = parsed.getAttribute('viewBox')?.split(/\s+/).map(Number);
			if (viewBox?.length === 4 && viewBox[2] > 0 && viewBox[3] > 0) {
				width = viewBox[2];
				height = viewBox[3];
			} else {
				width = parseFloat(parsed.getAttribute('width') || '') || 0;
				height = parseFloat(parsed.getAttribute('height') || '') || 0;
			}

			const img = new Image();
			await new Promise<void>((resolve, reject) => {
				img.onload = () => resolve();
				img.onerror = () => reject(new Error('svg load failed'));
				// A data: URL (vs. a blob: object URL) avoids a same-origin
				// tainting edge case some Chromium versions hit specifically
				// when the source SVG contains foreignObject/HTML content.
				img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
			});
			width = width || img.naturalWidth || 800;
			height = height || img.naturalHeight || 600;

			const scale = 2;
			const canvas = document.createElement('canvas');
			canvas.width = width * scale;
			canvas.height = height * scale;
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('no 2d context');
			// Mermaid's SVG background is transparent -- without painting white
			// first, some viewers (e.g. Windows Photos) render that as black.
			ctx.fillStyle = '#ffffff';
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

			const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
			if (!blob) throw new Error('canvas export failed');
			const pngUrl = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = pngUrl;
			a.download = `${filenamePrefix}-${Date.now()}-${index}.png`;
			a.click();
			URL.revokeObjectURL(pngUrl);
		} catch {
			downloadSvgFallback(svg, index, filenamePrefix);
		}
	}

	// Same data: URL trick used to rasterize a diagram for PNG export above,
	// reused here as the <img src> the Lightbox component (an <img>-only
	// viewer, see lightbox.svelte.ts) needs to show an inline SVG fullscreen.
	function svgToDataUrl(svg: string): string {
		return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
	}

	async function renderMermaidBlocks() {
		if (!containerEl || streaming) return;
		const placeholders = containerEl.querySelectorAll<HTMLElement>('.mermaid-placeholder[data-mermaid-index]');
		if (placeholders.length === 0) return;
		// Loaded on demand, not as a top-level import -- this is a ~500KB+
		// library that every single message bubble would otherwise pull in
		// whether or not it ever contains a diagram, and keeps any loading
		// issue in mermaid itself from being able to affect anything else on
		// the page (verified as a real risk this session: a static import
		// here coincided with unrelated UI stopping responding).
		const mermaid = (await import('mermaid')).default;
		if (!mermaidInitialized) {
			// suppressErrorRendering: without this, Mermaid 11 doesn't throw on
			// invalid syntax -- render() resolves "successfully" with a baked-in
			// SVG showing a bomb icon and "Syntax error in text", which is what
			// was actually showing up on screen (and, if copied mid-flash,
			// bleeding into the clipboard). With it set, a real syntax error
			// throws instead, so the catch block below can show something
			// actually clean.
			mermaid.initialize({
				startOnLoad: false,
				securityLevel: 'strict',
				theme: 'neutral',
				suppressErrorRendering: true
			});
			mermaidInitialized = true;
		}
		for (const placeholder of Array.from(placeholders)) {
			const defIndex = Number(placeholder.dataset.mermaidIndex);
			const definition = parsedMermaid.definitions[defIndex] ?? '';
			const index = renderId++;
			try {
				const { svg } = await mermaid.render(`mermaid-${Date.now()}-${index}`, definition);
				const wrapper = document.createElement('div');
				wrapper.className = 'mermaid-diagram';
				wrapper.innerHTML = svg;
				// Explicit request: no separate enlarge button -- clicking the
				// diagram itself opens it fullscreen, same as a deliverable image
				// (see ActionGroup.svelte). stopPropagation on the download button
				// below is what keeps "download" and "open fullscreen" from both
				// firing on the same click.
				wrapper.setAttribute('role', 'button');
				wrapper.setAttribute('tabindex', '0');
				wrapper.setAttribute('aria-label', $_('APP$FULLSCREEN_DIAGRAM'));
				wrapper.title = $_('APP$FULLSCREEN_DIAGRAM');
				wrapper.onclick = () => openLightbox(svgToDataUrl(svg));
				wrapper.onkeydown = (e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						openLightbox(svgToDataUrl(svg));
					}
				};
				const downloadBtn = document.createElement('button');
				downloadBtn.type = 'button';
				downloadBtn.className = 'mermaid-download-btn';
				downloadBtn.setAttribute('aria-label', $_('APP$DOWNLOAD_DIAGRAM'));
				downloadBtn.title = $_('APP$DOWNLOAD_DIAGRAM');
				downloadBtn.innerHTML =
					'<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
				downloadBtn.onclick = (e) => {
					e.stopPropagation();
					downloadDiagramAsPng(svg, index);
				};
				wrapper.appendChild(downloadBtn);
				placeholder.replaceWith(wrapper);
			} catch {
				// A genuinely malformed diagram from the model (rare, now that
				// this only runs once streaming is done) -- a clean themed note
				// instead of Mermaid's own bomb-icon error graphic or the raw
				// (fairly unreadable to a non-technical reader) diagram DSL.
				const fallback = document.createElement('div');
				fallback.className = 'mermaid-error';
				fallback.textContent = $_('APP$DIAGRAM_RENDER_ERROR');
				placeholder.replaceWith(fallback);
			}
		}
	}

	// Charts, same DOM-patch approach as renderMermaidBlocks -- reuses the
	// exact same 'mermaid-diagram'/'mermaid-download-btn' classes (not a
	// separate chart-* pair) so a chart is visually identical to a diagram,
	// which is the whole point (explicit request). No dynamic import needed
	// here: buildChartSvg is pure synchronous string-building, not a library
	// with its own render call like Mermaid.
	function renderChartBlocks() {
		if (!containerEl || streaming) return;
		const placeholders = containerEl.querySelectorAll<HTMLElement>('.mermaid-placeholder[data-chart-index]');
		if (placeholders.length === 0) return;
		for (const placeholder of Array.from(placeholders)) {
			const defIndex = Number(placeholder.dataset.chartIndex);
			const definition = parsedChart.definitions[defIndex] ?? '';
			const index = renderId++;
			try {
				const spec = JSON.parse(definition) as ChartSpec;
				const svg = buildChartSvg(spec);
				const wrapper = document.createElement('div');
				wrapper.className = 'chart-diagram';
				wrapper.innerHTML = svg;
				wrapper.setAttribute('role', 'button');
				wrapper.setAttribute('tabindex', '0');
				wrapper.setAttribute('aria-label', $_('APP$FULLSCREEN_DIAGRAM'));
				wrapper.title = $_('APP$FULLSCREEN_DIAGRAM');
				wrapper.onclick = () => openLightbox(svgToDataUrl(svg));
				wrapper.onkeydown = (e) => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						openLightbox(svgToDataUrl(svg));
					}
				};
				const downloadBtn = document.createElement('button');
				downloadBtn.type = 'button';
				downloadBtn.className = 'mermaid-download-btn';
				downloadBtn.setAttribute('aria-label', $_('APP$DOWNLOAD_DIAGRAM'));
				downloadBtn.title = $_('APP$DOWNLOAD_DIAGRAM');
				downloadBtn.innerHTML =
					'<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
				downloadBtn.onclick = (e) => {
					e.stopPropagation();
					downloadDiagramAsPng(svg, index, 'graphique');
				};
				wrapper.appendChild(downloadBtn);
				placeholder.replaceWith(wrapper);
			} catch {
				// Malformed JSON or an empty spec from the model -- same clean
				// themed fallback as a bad Mermaid diagram, not a raw JSON dump.
				const fallback = document.createElement('div');
				fallback.className = 'mermaid-error';
				fallback.textContent = $_('APP$DIAGRAM_RENDER_ERROR');
				placeholder.replaceWith(fallback);
			}
		}
	}

	// Explicit request: a DAX formula (or any code block) the model writes
	// in a plain reply had no way to copy just the code itself -- selecting
	// it by hand also grabs the chat bubble's surrounding text/whitespace.
	// Same DOM-patch approach as the two above -- skips mermaid/chart
	// placeholders (those get their own download button, not this one) and
	// anything already patched (re-running this effect on a streaming
	// message's growing text must not double-inject).
	function addCodeBlockCopyButtons() {
		if (!containerEl || streaming) return;
		const blocks = containerEl.querySelectorAll<HTMLPreElement>('pre:not(.mermaid-placeholder)');
		for (const pre of Array.from(blocks)) {
			if (pre.querySelector('.code-copy-btn')) continue;
			const codeEl = pre.querySelector('code');
			if (!codeEl) continue;
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'code-copy-btn';
			const label = $_('BUTTON$COPY');
			button.setAttribute('aria-label', label);
			button.title = label;
			const copyIcon =
				'<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
			const checkIcon =
				'<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
			button.innerHTML = copyIcon;
			let resetTimer: ReturnType<typeof setTimeout> | undefined;
			button.onclick = () => {
				navigator.clipboard.writeText(codeEl.textContent ?? '');
				button.innerHTML = checkIcon;
				button.title = $_('BUTTON$COPIED');
				clearTimeout(resetTimer);
				resetTimer = setTimeout(() => {
					button.innerHTML = copyIcon;
					button.title = label;
				}, 1500);
			};
			pre.appendChild(button);
		}
	}

	// Matches an absolute Windows path ending in a real file extension (a
	// bare folder has none, so this deliberately leaves those as plain,
	// unclickable text -- opening a folder path isn't the ask here).
	const WINDOWS_PATH_RE = /^[A-Za-z]:[\\/](?:[^\\/:*?"<>|\r\n]+[\\/])*[^\\/:*?"<>|\r\n]+\.[A-Za-z0-9]{1,8}$/;

	// Explicit request: "cliquer sur le chemin et ça ouvre le fichier
	// directement", with no change to how the message already looks. The
	// model already wraps file paths in backticks (an inline `code` span,
	// same styling this component already gives any other code), so this
	// only needs to find those spans and wire up a click -- no new visual
	// element, no layout change, same DOM-patch approach as
	// addCodeBlockCopyButtons above. Existence isn't checked here (that
	// would mean a network round trip per path on every render) -- openFile
	// itself 404s server-side for a stale/hallucinated path, caught below.
	function makeFilePathsClickable() {
		if (!containerEl || streaming || !conversationId) return;
		const codeEls = containerEl.querySelectorAll<HTMLElement>('code');
		for (const codeEl of Array.from(codeEls)) {
			if (codeEl.closest('pre') || codeEl.dataset.pathPatched) continue;
			const value = (codeEl.textContent ?? '').trim();
			if (!WINDOWS_PATH_RE.test(value)) continue;
			codeEl.dataset.pathPatched = 'true';
			codeEl.classList.add('file-path-link');
			codeEl.setAttribute('role', 'button');
			codeEl.setAttribute('tabindex', '0');
			const label = $_('APP$OPEN_FILE');
			codeEl.title = label;
			codeEl.setAttribute('aria-label', label);
			const handleOpen = () => {
				openFile(conversationId!, value).catch((e) =>
					displayErrorToast($_(e?.status === 403 ? 'ERROR$FILE_CAN_RUN' : 'ERROR$GENERIC'))
				);
			};
			codeEl.onclick = handleOpen;
			codeEl.onkeydown = (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					handleOpen();
				}
			};
		}
	}

	$effect(() => {
		void html;
		renderMermaidBlocks();
		renderChartBlocks();
		addCodeBlockCopyButtons();
		makeFilePathsClickable();
	});
</script>

<div class="markdown text-sm leading-relaxed" bind:this={containerEl}>
	{@html html}
</div>

<style>
	.markdown :global(p) {
		margin: 0 0 0.6em;
	}
	.markdown :global(p:last-child) {
		margin-bottom: 0;
	}
	.markdown :global(strong) {
		font-weight: 600;
	}
	/* Explicit bug, root-caused: Tailwind's Preflight resets `list-style` to
	   `none` on every <ul>/<ol> site-wide, so a rendered markdown list had NO
	   visible bullet or number at all -- not a color/styling question, the
	   marker itself was missing (not a Tailwind-free default stylesheet).
	   Restored explicitly here, plain/neutral --
	   went back and forth on an accent color for the marker (tried it, tried
	   removing it, asked for it back) and landed on no color, final answer
	   ("la couleur ça vire, c'est moche"). */
	/* Explicit follow-up: no visible numbers on a numbered list either --
	   every list (whether the model wrote it as "1. / 2." or "- / -") shows
	   the same plain bullet dot, never a digit. */
	.markdown :global(ul),
	.markdown :global(ol) {
		list-style: disc;
	}
	.markdown :global(ul),
	.markdown :global(ol) {
		margin: 0 0 0.6em;
		padding-left: 1.4em;
	}
	.markdown :global(li) {
		margin: 0.3em 0;
	}
	.markdown :global(h1),
	.markdown :global(h2),
	.markdown :global(h3) {
		font-weight: 600;
		margin: 0.8em 0 0.4em;
		line-height: 1.3;
	}
	.markdown :global(h1) {
		font-size: 1.2em;
	}
	.markdown :global(h2) {
		font-size: 1.1em;
	}
	.markdown :global(h3) {
		font-size: 1em;
	}
	.markdown :global(a) {
		text-decoration: underline;
	}
	.markdown :global(code) {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		font-size: 0.85em;
		background-color: color-mix(in srgb, var(--color-foreground) 8%, transparent);
		padding: 0.1em 0.35em;
		border-radius: 0.3em;
	}
	/* Same look as any other inline code span (explicit request: no layout/
	   appearance change) -- only the cursor hints it's clickable. */
	.markdown :global(code.file-path-link) {
		cursor: pointer;
	}
	.markdown :global(pre) {
		position: relative;
		background-color: color-mix(in srgb, var(--color-foreground) 6%, transparent);
		border: 1px solid var(--color-border);
		border-radius: 0.6em;
		padding: 0.7em 2.4em 0.7em 0.9em;
		margin: 0 0 0.6em;
		/* Kept as a fallback for genuinely wide content wrapping can't help
		   (an ASCII table, a long unbroken token) -- with the code element's
		   own wrapping below, this now only ever kicks in when actually
		   needed, not on every merely-long single-line formula. */
		overflow-x: auto;
	}
	.markdown :global(pre code) {
		background: none;
		padding: 0;
		font-size: 0.82em;
		/* Explicit bug report: a long single-line formula (a DAX measure,
		   e.g.) forced a horizontal scrollbar even when wrapping it would
		   have fit fine -- pre's own default (white-space: pre) never
		   wraps, no matter how long a "line" gets. Wrapping instead means
		   the scrollbar only ever shows up on genuinely wide content (an
		   ASCII table, deeply nested code), not on a single long formula. */
		white-space: pre-wrap;
		overflow-wrap: break-word;
	}
	.markdown :global(.code-copy-btn) {
		position: absolute;
		top: 0.5em;
		right: 0.5em;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 1.8em;
		height: 1.8em;
		border: 1px solid var(--color-border);
		border-radius: 0.4em;
		background-color: var(--color-card);
		color: var(--color-muted-foreground);
		cursor: pointer;
	}
	.markdown :global(.code-copy-btn:hover) {
		color: var(--color-foreground);
		background-color: color-mix(in srgb, var(--color-foreground) 8%, transparent);
	}
	.markdown :global(blockquote) {
		border-left: 3px solid var(--color-border);
		padding-left: 0.8em;
		margin: 0 0 0.6em;
		color: var(--color-muted-foreground);
	}
	.markdown :global(table) {
		border-collapse: collapse;
		margin: 0 0 0.6em;
		font-size: 0.9em;
	}
	.markdown :global(th),
	.markdown :global(td) {
		border: 1px solid var(--color-border);
		padding: 0.3em 0.6em;
	}
	/* Diagrams (Mermaid) -- wrapped in their own scroll container, never the
	   chat bubble/page, since a wide flowchart or sequence diagram easily
	   exceeds the message column's width. */
	.markdown :global(.mermaid-diagram) {
		position: relative;
		display: flex;
		justify-content: center;
		margin: 0 0 0.6em;
		padding: 0.75em;
		overflow-x: auto;
		border-radius: 0.6em;
		background-color: color-mix(in srgb, var(--color-foreground) 4%, transparent);
		border: 1px solid var(--color-border);
		cursor: pointer;
	}
	.markdown :global(.mermaid-diagram svg) {
		max-width: 100%;
		height: auto;
	}
	.markdown :global(.mermaid-download-btn) {
		position: absolute;
		top: 0.5em;
		right: 0.5em;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 1.8em;
		height: 1.8em;
		border: 1px solid var(--color-border);
		border-radius: 0.4em;
		background-color: var(--color-card);
		color: var(--color-muted-foreground);
		cursor: pointer;
	}
	.markdown :global(.mermaid-download-btn:hover) {
		/* Bug: this class is shared by Mermaid diagrams (mostly-transparent
		   SVG over a dark tinted card -- an 8%-opacity near-white tint over
		   that reads as a subtle highlight) AND chart code blocks (an opaque
		   WHITE canvas right underneath, see .chart-diagram's own doc comment
		   below) -- on a chart, that same "8% white, 92% transparent" hover
		   let the white canvas show straight through, so the button visibly
		   turned white on hover instead of highlighting. Mixed with
		   --color-card (opaque, no transparent component) instead, so the
		   hover state is a real color regardless of what's rendered behind
		   the button -- same fix as ActionGroup.svelte's
		   .deliverable-download-btn (create_chart/create_infographic's own
		   download button) for the identical root cause. */
		color: var(--color-foreground);
		background-color: color-mix(in srgb, var(--color-card) 80%, var(--color-foreground) 20%);
	}
	/* Charts -- deliberately NOT the same background/border as
	   .mermaid-diagram above: a Mermaid SVG is mostly transparent
	   whitespace, so that tinted card IS its only background. A chart's
	   own canvas already paints a full opaque white rect (readable axis
	   text needs it, see chart-svg.ts), so wrapping it in a second card
	   just doubled up as a visible "white box inside a gray frame" that
	   Mermaid diagrams never show -- explicit complaint, fixed by not
	   drawing a second frame around an image that's already its own. */
	.markdown :global(.chart-diagram) {
		position: relative;
		display: flex;
		justify-content: center;
		margin: 0 0 0.6em;
		max-width: 32rem;
		cursor: pointer;
	}
	.markdown :global(.chart-diagram svg) {
		max-width: 100%;
		height: auto;
		border-radius: 0.5em;
		border: 1px solid var(--color-border);
	}
	.markdown :global(.mermaid-error) {
		margin: 0 0 0.6em;
		padding: 0.75em;
		border-radius: 0.6em;
		font-style: italic;
		color: var(--color-muted-foreground);
		background-color: color-mix(in srgb, var(--color-foreground) 4%, transparent);
		border: 1px solid var(--color-border);
	}
	.markdown :global(.mermaid-placeholder) {
		margin: 0 0 0.6em;
		padding: 0.75em;
		border-radius: 0.6em;
		font-size: 0.85em;
		color: var(--color-muted-foreground);
		background-color: color-mix(in srgb, var(--color-foreground) 4%, transparent);
		border: 1px solid var(--color-border);
		animation: mermaid-placeholder-pulse 1.4s ease-in-out infinite;
	}
	@keyframes mermaid-placeholder-pulse {
		0%,
		100% {
			opacity: 0.6;
		}
		50% {
			opacity: 1;
		}
	}
</style>
