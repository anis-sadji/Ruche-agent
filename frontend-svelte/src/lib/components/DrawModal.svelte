<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import Icon, { type IconName } from './Icon.svelte';

	let { open = $bindable(false), onAdd }: { open?: boolean; onAdd: (file: File) => void } = $props();

	// Vector model (not a raster <canvas>) on purpose -- lets "Télécharger"
	// export a real, scalable .svg instead of a flattened bitmap, and lets
	// zoom just scale the view without ever degrading the drawing.
	type PathEl = { kind: 'pencil'; d: string; color: string; width: number };
	type ShapeEl = { kind: 'line' | 'rect' | 'ellipse' | 'arrow'; x1: number; y1: number; x2: number; y2: number; color: string; width: number };
	type DrawEl = PathEl | ShapeEl;

	const CANVAS_WIDTH = 1200;
	const CANVAS_HEIGHT = 720;
	// A curated, modern set -- explicit request: no native OS color picker
	// anywhere, this whole popover is hand-built instead.
	const PALETTE = [
		'#1e1e1e',
		'#495057',
		'#e03131',
		'#f08c00',
		'#ffd43b',
		'#2f9e44',
		'#0ca678',
		'#1971c2',
		'#4263eb',
		'#9c36b5',
		'#e64980',
		'#ffffff'
	];
	const WIDTH_MIN = 2;
	const WIDTH_MAX = 24;
	const ZOOM_MIN = 0.5;
	const ZOOM_MAX = 3;

	let svgEl = $state<SVGSVGElement | null>(null);

	let elements = $state<DrawEl[]>([]);
	let draft = $state<DrawEl | null>(null);
	let tool = $state<'pencil' | 'eraser' | 'shape' | 'pan'>('pencil');
	let shapeKind = $state<'line' | 'rect' | 'ellipse' | 'arrow'>('rect');
	let color = $state(PALETTE[0]);
	let strokeWidth = $state(4);
	let zoom = $state(1);
	let panX = $state(0);
	let panY = $state(0);
	let showShapeFlyout = $state(false);
	let showColorPicker = $state(false);
	let toolbarCollapsed = $state(true);
	let dragging = false;
	// Screen-pixel drag tracking for the pan tool -- deliberately a
	// transform on the <svg> itself (translate, combined with the zoom
	// scale below), NOT container scrolling. The floating toolbar buttons
	// are separate overlay elements sitting on top of the canvas, not
	// inside a scrollable area with it -- panning via scroll would have
	// dragged them along with the sheet, which is exactly the bug this
	// fixes (buttons must stay fixed on screen, only the sheet moves).
	let panDragStart: { clientX: number; clientY: number; panX: number; panY: number } | null = null;

	const renderList = $derived(draft ? [...elements, draft] : elements);
	const widthFillPct = $derived(((strokeWidth - WIDTH_MIN) / (WIDTH_MAX - WIDTH_MIN)) * 100);

	$effect(() => {
		if (open) {
			elements = [];
			draft = null;
			zoom = 1;
			panX = 0;
			panY = 0;
			tool = 'pencil';
			showShapeFlyout = false;
			showColorPicker = false;
			toolbarCollapsed = true;
		}
	});

	function hslToHex(h: number, s: number, l: number): string {
		s /= 100;
		l /= 100;
		const k = (n: number) => (n + h / 30) % 12;
		const a = s * Math.min(l, 1 - l);
		const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
		const toHex = (x: number) => Math.round(255 * x)
			.toString(16)
			.padStart(2, '0');
		return `#${toHex(f(0))}${toHex(f(8))}${toHex(f(4))}`;
	}

	function pickHue(e: PointerEvent) {
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
		color = hslToHex(Math.round(frac * 360), 75, 50);
	}

	// .draw-sheet-frame is sized via CSS aspect-ratio to EXACTLY match
	// CANVAS_WIDTH:CANVAS_HEIGHT -- the <svg> inside it at width:100%/
	// height:100% therefore fills it with no internal letterboxing
	// mismatch, so getBoundingClientRect() on the svg is pixel-accurate.
	function canvasPos(e: PointerEvent): { x: number; y: number } {
		const rect = svgEl!.getBoundingClientRect();
		return {
			x: ((e.clientX - rect.left) / rect.width) * CANVAS_WIDTH,
			y: ((e.clientY - rect.top) / rect.height) * CANVAS_HEIGHT
		};
	}

	function closeFlyouts() {
		showShapeFlyout = false;
		showColorPicker = false;
	}

	function onSvgPointerDown(e: PointerEvent) {
		closeFlyouts();

		if (tool === 'pan') {
			panDragStart = { clientX: e.clientX, clientY: e.clientY, panX, panY };
			svgEl!.setPointerCapture(e.pointerId);
			return;
		}

		const p = canvasPos(e);
		svgEl!.setPointerCapture(e.pointerId);
		dragging = true;
		if (tool === 'pencil' || tool === 'eraser') {
			draft = {
				kind: 'pencil',
				// Immediately closing the path back on itself (M then L to the
				// SAME point) so a plain click-without-drag still leaves a
				// visible dot -- a zero-length round-cap segment renders as one.
				d: `M ${p.x} ${p.y} L ${p.x} ${p.y}`,
				color: tool === 'eraser' ? '#ffffff' : color,
				width: tool === 'eraser' ? strokeWidth * 3 : strokeWidth
			};
		} else {
			draft = { kind: shapeKind, x1: p.x, y1: p.y, x2: p.x, y2: p.y, color, width: strokeWidth };
		}
	}

	function onSvgPointerMove(e: PointerEvent) {
		if (panDragStart) {
			panX = panDragStart.panX + (e.clientX - panDragStart.clientX);
			panY = panDragStart.panY + (e.clientY - panDragStart.clientY);
			return;
		}
		if (!dragging || !draft) return;
		const p = canvasPos(e);
		if (draft.kind === 'pencil') {
			draft = { ...draft, d: `${draft.d} L ${p.x} ${p.y}` };
		} else {
			draft = { ...draft, x2: p.x, y2: p.y };
		}
	}

	function onSvgPointerUp() {
		panDragStart = null;
		if (!dragging || !draft) return;
		dragging = false;
		elements = [...elements, draft];
		draft = null;
	}

	function arrowHead(el: ShapeEl): string {
		const angle = Math.atan2(el.y2 - el.y1, el.x2 - el.x1);
		const headLen = Math.max(12, el.width * 3);
		const spread = 0.45;
		const p1x = el.x2 - headLen * Math.cos(angle - spread);
		const p1y = el.y2 - headLen * Math.sin(angle - spread);
		const p2x = el.x2 - headLen * Math.cos(angle + spread);
		const p2y = el.y2 - headLen * Math.sin(angle + spread);
		return `${el.x2},${el.y2} ${p1x},${p1y} ${p2x},${p2y}`;
	}

	function selectShape(kind: typeof shapeKind) {
		shapeKind = kind;
		tool = 'shape';
		showShapeFlyout = false;
	}

	function selectTool(t: typeof tool) {
		tool = t;
		closeFlyouts();
	}

	function clearAll() {
		elements = [];
		draft = null;
	}

	function zoomBy(delta: number) {
		zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, +(zoom + delta).toFixed(2)));
	}

	function close() {
		open = false;
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			if (showShapeFlyout || showColorPicker) {
				closeFlyouts();
			} else {
				close();
			}
		}
	}

	function serializeSvg(): string {
		const clone = svgEl!.cloneNode(true) as SVGSVGElement;
		clone.removeAttribute('style');
		return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
	}

	async function handleDownload() {
		const file = await svgToPngFile();
		if (!file) return;
		const url = URL.createObjectURL(file);
		const a = document.createElement('a');
		a.href = url;
		a.download = file.name;
		a.click();
		URL.revokeObjectURL(url);
	}

	// The chat attachment pipeline expects a raster image (pendingImages is
	// File[] sent as-is) -- rasterize at 2x the editing resolution here so
	// the exported PNG stays crisp regardless of what zoom level was active
	// while drawing (zoom only ever affects the view, never the model).
	async function svgToPngFile(): Promise<File | null> {
		const svgBlob = new Blob([serializeSvg()], { type: 'image/svg+xml;charset=utf-8' });
		const url = URL.createObjectURL(svgBlob);
		try {
			const img = await new Promise<HTMLImageElement>((resolve, reject) => {
				const image = new Image();
				image.onload = () => resolve(image);
				image.onerror = reject;
				image.src = url;
			});
			const scale = 2;
			const canvas = document.createElement('canvas');
			canvas.width = CANVAS_WIDTH * scale;
			canvas.height = CANVAS_HEIGHT * scale;
			const ctx = canvas.getContext('2d');
			if (!ctx) return null;
			ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
			const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
			return blob ? new File([blob], `croquis-${Date.now()}.png`, { type: 'image/png' }) : null;
		} finally {
			URL.revokeObjectURL(url);
		}
	}

	async function handleAddToChat() {
		const file = await svgToPngFile();
		if (!file) return;
		onAdd(file);
		close();
	}
</script>

{#snippet floatBtn(icon: IconName, active: boolean, label: string, onclick: () => void, accent = false)}
	<button
		type="button"
		{onclick}
		class="draw-float-btn"
		class:draw-float-btn-active={active}
		class:draw-float-btn-accent={accent}
		aria-pressed={active}
		aria-label={label}
		use:tooltip={label}
	>
		<Icon name={icon} size={16} />
	</button>
{/snippet}

<svelte:window onkeydown={open ? onKeydown : undefined} />

{#if open}
	<div
		class="fixed inset-0 z-[60] flex items-center justify-center p-4"
		style="background-color: color-mix(in srgb, black 85%, transparent);"
		role="presentation"
		onclick={(e) => {
			if (e.target === e.currentTarget) close();
		}}
	>
		<div class="draw-modal-shell" style="border: 1px solid var(--color-border);">
			<div class="draw-canvas-wrap">
				<div class="draw-sheet-frame">
					<svg
						bind:this={svgEl}
						role="presentation"
						viewBox="0 0 {CANVAS_WIDTH} {CANVAS_HEIGHT}"
						style="width: 100%; height: 100%; transform: translate({panX}px, {panY}px) scale({zoom}); touch-action: none; cursor: {tool ===
							'pan'
							? 'grab'
							: 'crosshair'};"
						onpointerdown={onSvgPointerDown}
						onpointermove={onSvgPointerMove}
						onpointerup={onSvgPointerUp}
						onpointerleave={onSvgPointerUp}
					>
						<rect x="0" y="0" width={CANVAS_WIDTH} height={CANVAS_HEIGHT} fill="#ffffff" />
						{#each renderList as el, i (i)}
							{#if el.kind === 'pencil'}
								<path d={el.d} stroke={el.color} stroke-width={el.width} fill="none" stroke-linecap="round" stroke-linejoin="round" />
							{:else if el.kind === 'line'}
								<line x1={el.x1} y1={el.y1} x2={el.x2} y2={el.y2} stroke={el.color} stroke-width={el.width} stroke-linecap="round" />
							{:else if el.kind === 'rect'}
								<rect
									x={Math.min(el.x1, el.x2)}
									y={Math.min(el.y1, el.y2)}
									width={Math.abs(el.x2 - el.x1)}
									height={Math.abs(el.y2 - el.y1)}
									stroke={el.color}
									stroke-width={el.width}
									fill="none"
								/>
							{:else if el.kind === 'ellipse'}
								<ellipse
									cx={(el.x1 + el.x2) / 2}
									cy={(el.y1 + el.y2) / 2}
									rx={Math.abs(el.x2 - el.x1) / 2}
									ry={Math.abs(el.y2 - el.y1) / 2}
									stroke={el.color}
									stroke-width={el.width}
									fill="none"
								/>
							{:else if el.kind === 'arrow'}
								<line x1={el.x1} y1={el.y1} x2={el.x2} y2={el.y2} stroke={el.color} stroke-width={el.width} stroke-linecap="round" />
								<polygon points={arrowHead(el)} fill={el.color} />
							{/if}
						{/each}
					</svg>

					<!-- Top-right floating cluster: primary action + secondary actions -->
					<div class="draw-float-cluster absolute top-3 right-3 flex items-center gap-1.5">
						{@render floatBtn('download', false, $_('BUTTON$DOWNLOAD_FILE'), handleDownload)}
						{@render floatBtn('check', false, $_('DRAW$ADD_TO_CHAT'), handleAddToChat, true)}
						{@render floatBtn('x', false, $_('BUTTON$CLOSE'), close)}
					</div>

					<!-- Toggle stays in ONE fixed spot regardless of state -- explicit
					     correction after an earlier attempt moved the button itself,
					     which was wrong. Only the chevron's rotation (below) changes:
					     pointing up while collapsed, down while expanded. -->
					<div class="draw-toolbar-dock absolute bottom-2 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1">
						{#if !toolbarCollapsed}
							<div class="draw-float-cluster draw-toolbar flex items-center gap-1">
								{@render floatBtn('pencil', tool === 'pencil', $_('DRAW$TOOL_PENCIL'), () => selectTool('pencil'))}
								{@render floatBtn('eraser', tool === 'eraser', $_('DRAW$TOOL_ERASER'), () => selectTool('eraser'))}
								<div class="relative">
									{@render floatBtn('shapes', tool === 'shape', $_('DRAW$TOOL_SHAPES'), () => {
										showColorPicker = false;
										showShapeFlyout = !showShapeFlyout;
									})}
									{#if showShapeFlyout}
										<div class="draw-popover draw-shape-flyout">
											<button
												type="button"
												onclick={() => selectShape('line')}
												class="draw-mini-btn"
												aria-label={$_('DRAW$SHAPE_LINE')}
												use:tooltip={$_('DRAW$SHAPE_LINE')}
											>
												<svg
													width="16"
													height="16"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="1.75"
													stroke-linecap="round"><line x1="5" y1="19" x2="19" y2="5" /></svg
												>
											</button>
											<button
												type="button"
												onclick={() => selectShape('rect')}
												class="draw-mini-btn"
												aria-label={$_('DRAW$SHAPE_RECT')}
												use:tooltip={$_('DRAW$SHAPE_RECT')}
											>
												<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"
													><rect x="4" y="5" width="16" height="14" rx="1.5" /></svg
												>
											</button>
											<button
												type="button"
												onclick={() => selectShape('ellipse')}
												class="draw-mini-btn"
												aria-label={$_('DRAW$SHAPE_ELLIPSE')}
												use:tooltip={$_('DRAW$SHAPE_ELLIPSE')}
											>
												<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"
													><ellipse cx="12" cy="12" rx="8" ry="6" /></svg
												>
											</button>
											<button
												type="button"
												onclick={() => selectShape('arrow')}
												class="draw-mini-btn"
												aria-label={$_('DRAW$SHAPE_ARROW')}
												use:tooltip={$_('DRAW$SHAPE_ARROW')}
											>
												<svg
													width="16"
													height="16"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="1.75"
													stroke-linecap="round"
													stroke-linejoin="round"
													><line x1="5" y1="19" x2="19" y2="5" /><polyline points="9 5 19 5 19 15" /></svg
												>
											</button>
										</div>
									{/if}
								</div>
								{@render floatBtn('move', tool === 'pan', $_('DRAW$TOOL_PAN'), () => selectTool('pan'))}

								<div class="draw-float-divider"></div>

								<div class="relative">
									<button
										type="button"
										onclick={() => {
											showShapeFlyout = false;
											showColorPicker = !showColorPicker;
										}}
										class="draw-color-dot"
										style="background-color: {color};"
										aria-label={$_('DRAW$COLOR')}
										use:tooltip={$_('DRAW$COLOR')}
									></button>
									{#if showColorPicker}
										<div class="draw-popover draw-color-popover">
											<div class="draw-swatch-grid">
												{#each PALETTE as c (c)}
													<button
														type="button"
														onclick={() => {
															color = c;
															showColorPicker = false;
														}}
														class="draw-swatch"
														class:draw-swatch-selected={color === c}
														style="background-color: {c};"
														aria-label={c}
													></button>
												{/each}
											</div>
											<div
												class="draw-hue-bar"
												role="button"
												aria-label={$_('DRAW$COLOR')}
												tabindex="0"
												onpointerdown={pickHue}
												onpointermove={(e) => {
													if (e.buttons === 1) pickHue(e);
												}}
											></div>
										</div>
									{/if}
								</div>

								<div class="draw-float-divider"></div>

								<input
									type="range"
									min={WIDTH_MIN}
									max={WIDTH_MAX}
									bind:value={strokeWidth}
									class="draw-range"
									style="background: linear-gradient(to right, var(--color-primary) {widthFillPct}%, rgba(255,255,255,0.28) {widthFillPct}%);"
									aria-label={$_('DRAW$STROKE_WIDTH')}
									use:tooltip={$_('DRAW$STROKE_WIDTH')}
								/>

								<div class="draw-float-divider"></div>

								{@render floatBtn('zoom-out', false, $_('DRAW$ZOOM_OUT'), () => zoomBy(-0.25))}
								{@render floatBtn('zoom-in', false, $_('DRAW$ZOOM_IN'), () => zoomBy(0.25))}

								<div class="draw-float-divider"></div>

								{@render floatBtn('trash', false, $_('DRAW$CLEAR'), clearAll)}
							</div>
						{/if}
						<button
							type="button"
							onclick={() => (toolbarCollapsed = !toolbarCollapsed)}
							class="draw-toolbar-toggle"
							aria-label={$_('DRAW$TOOLBAR_TOGGLE')}
							use:tooltip={$_('DRAW$TOOLBAR_TOGGLE')}
						>
							<!-- Inline style bound directly to state, not a "rotate-180"
							     class -- that name collides with Tailwind's own built-in
							     utility of the same name, which was silently winning over
							     the scoped CSS rule and made the icon look static. -->
							<span
								class="draw-toolbar-toggle-icon"
								style="transform: rotate({toolbarCollapsed ? 180 : 0}deg);"
							>
								<Icon name="chevron-down" size={14} />
							</span>
						</button>
					</div>
				</div>
			</div>
		</div>
	</div>
{/if}

<style>
	.draw-modal-shell {
		display: flex;
		flex-direction: column;
		width: 98vw;
		height: 96vh;
		max-width: none;
		border-radius: 0.75rem;
		overflow: hidden;
		box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5);
	}
	.draw-canvas-wrap {
		position: relative;
		flex: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		background-color: var(--color-background);
	}
	/* Forces the DOM box to exactly match CANVAS_WIDTH:CANVAS_HEIGHT --
	   the largest box of that ratio that fits the wrap. Everything
	   floating (buttons, popovers) anchors to THIS element, so they
	   always land on the visible sheet, never in the themed margin the
	   wrap shows around it on a mismatched-ratio window. */
	.draw-sheet-frame {
		position: relative;
		height: 100%;
		max-width: 100%;
		aspect-ratio: 1200 / 720;
		overflow: hidden;
	}
	.draw-sheet-frame svg {
		display: block;
		transform-origin: center center;
	}

	.draw-toolbar-toggle {
		display: flex;
		height: 22px;
		width: 34px;
		align-items: center;
		justify-content: center;
		border-radius: 999px;
		background-color: rgba(24, 24, 27, 0.78);
		backdrop-filter: blur(6px);
		color: rgba(255, 255, 255, 0.85);
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
	}
	.draw-toolbar-toggle:hover {
		background-color: rgba(24, 24, 27, 0.92);
	}
	.draw-toolbar-toggle-icon {
		display: flex;
		transition: transform 0.15s ease;
	}

	/* Every floating cluster/popover is a deliberately fixed dark glass
	   pill, not var(--color-*) tokens -- it always sits on top of the
	   drawing surface itself, which is always plain white paper regardless
	   of app theme, so a theme-following chrome could go low-contrast
	   against it. Same reasoning Lightbox already uses for its own
	   floating download/close buttons over arbitrary image content. */
	.draw-float-cluster {
		background-color: rgba(24, 24, 27, 0.78);
		backdrop-filter: blur(6px);
		border-radius: 0.75rem;
		padding: 0.3rem;
		box-shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
	}
	.draw-float-btn {
		display: flex;
		height: 34px;
		width: 34px;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		border-radius: 0.5rem;
		color: rgba(255, 255, 255, 0.85);
		background-color: transparent;
		transition: background-color 0.12s ease;
	}
	.draw-float-btn:hover {
		background-color: rgba(255, 255, 255, 0.14);
	}
	.draw-float-btn-active {
		color: white;
		background-color: color-mix(in srgb, var(--color-primary) 65%, transparent);
	}
	.draw-float-btn-accent {
		color: white;
		background-color: var(--color-primary);
	}
	.draw-float-btn-accent:hover {
		background-color: var(--color-primary);
		filter: brightness(1.1);
	}
	.draw-float-divider {
		width: 1px;
		height: 22px;
		background-color: rgba(255, 255, 255, 0.2);
		margin: 0 0.15rem;
		flex-shrink: 0;
	}
	.draw-color-dot {
		height: 22px;
		width: 22px;
		flex-shrink: 0;
		border-radius: 50%;
		border: 2px solid rgba(255, 255, 255, 0.7);
		margin: 0 0.2rem;
	}
	.draw-popover {
		position: absolute;
		bottom: calc(100% + 0.5rem);
		left: 50%;
		transform: translateX(-50%);
		background-color: rgba(24, 24, 27, 0.92);
		backdrop-filter: blur(6px);
		border-radius: 0.75rem;
		padding: 0.5rem;
		box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
	}
	.draw-shape-flyout {
		display: flex;
		align-items: center;
		gap: 0.15rem;
		padding: 0.3rem;
	}
	.draw-mini-btn {
		display: flex;
		height: 30px;
		width: 30px;
		align-items: center;
		justify-content: center;
		border-radius: 0.4rem;
		color: rgba(255, 255, 255, 0.85);
	}
	.draw-mini-btn:hover {
		background-color: rgba(255, 255, 255, 0.14);
	}
	.draw-color-popover {
		width: 168px;
	}
	.draw-swatch-grid {
		display: grid;
		grid-template-columns: repeat(6, 1fr);
		gap: 0.4rem;
		margin-bottom: 0.5rem;
	}
	.draw-swatch {
		height: 20px;
		width: 20px;
		border-radius: 50%;
		border: 1px solid rgba(255, 255, 255, 0.25);
	}
	.draw-swatch-selected {
		outline: 2px solid white;
		outline-offset: 1px;
	}
	.draw-hue-bar {
		height: 14px;
		border-radius: 999px;
		cursor: pointer;
		background: linear-gradient(to right, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000);
	}
	.draw-range {
		-webkit-appearance: none;
		appearance: none;
		width: 90px;
		height: 5px;
		border-radius: 999px;
		outline: none;
	}
	.draw-range::-webkit-slider-thumb {
		-webkit-appearance: none;
		appearance: none;
		width: 14px;
		height: 14px;
		border-radius: 50%;
		background: white;
		cursor: pointer;
		box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.3);
	}
	.draw-range::-moz-range-thumb {
		width: 14px;
		height: 14px;
		border-radius: 50%;
		background: white;
		cursor: pointer;
		border: none;
		box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.3);
	}
	.draw-range::-moz-range-track {
		height: 5px;
		border-radius: 999px;
		background: transparent;
	}
</style>
