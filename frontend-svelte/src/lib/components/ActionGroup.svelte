<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import Icon from './Icon.svelte';
	import ConversationEvent from './ConversationEvent.svelte';
	import {
		extractSearchImageUrls,
		extractScreenshotPath,
		extractDeliverablePath,
		observationText,
		type ActionRenderItem
	} from '$lib/conversation-events';
	import { openLightbox } from '$lib/lightbox.svelte';

	let { actions, conversationId }: { actions: ActionRenderItem[]; conversationId: string } = $props();

	// Always collapsed by default, no exceptions -- a whole turn's worth of
	// tool calls used to render as a stack of always-visible rows (each
	// individually collapsed, but still a stack of rows), which is more than
	// someone who only wants the final answer asked to see. Folding the
	// whole group behind one unobtrusive strip means the default view really
	// is just "the answer, and an animation while it's working" -- unfolding
	// this still reveals the same per-step cards, for anyone who does want
	// to see what actually ran.
	let expanded = $state(false);

	// Photos are pulled OUT of the fold and shown unconditionally, right
	// below the strip -- they're the actual deliverable the person asked
	// for, not a technical detail to hide behind a click. This also doesn't
	// depend on the model's own reply text describing them correctly (it
	// sometimes writes plain links instead of embedding the images) --
	// these come straight from the tool result, deterministically.
	//
	// search_images results are many small external thumbnails browsed at
	// once -- a square grid with click-through to the source makes sense
	// there. A screenshot or a generated chart is different: ONE purposeful
	// image with its own real aspect ratio (a wide chart, a full-screen
	// capture) -- forcing it into the same square `object-cover` grid cell
	// cropped it (a pie chart's legend got cut clean off), and wrapping it in
	// a plain `<a target="_blank">` meant clicking it just navigated to the
	// raw file instead of behaving like anything else in this chat.
	// deliverableImages below instead reuses the exact layout Markdown.svelte
	// already uses for Mermaid diagrams (explicit request: "same behavior as
	// the schemas") -- centered, `max-width: 100%` so it never crops, a
	// small download button overlay instead of the whole image being a link.
	type GalleryImage = { displayUrl: string; downloadUrl: string };
	const galleryImages = $derived<GalleryImage[]>(
		actions.flatMap((a): GalleryImage[] => {
			if (a.event.tool_name !== 'search_images') return [];
			return extractSearchImageUrls(a.observation).map((url) => ({
				displayUrl: url,
				downloadUrl: `/api/conversations/${conversationId}/download-image?url=${encodeURIComponent(url)}`
			}));
		})
	);

	// create_chart/create_infographic/create_word_document/create_pdf_document
	// always start their success text with "Created "/"Regenerated " (see
	// tools.ts) -- anything else means the tool actually failed (a bad
	// argument, an internal error) and there is no real file at action.path
	// to show. Without this check, a failed call still rendered an <img>
	// pointing at a file that was never written -- a silent broken image
	// with no visible explanation, instead of falling back to the normal
	// collapsed card where the real error text is one click away.
	function toolSucceeded(a: ActionRenderItem): boolean {
		if (!a.observation) return false;
		const text = observationText(a.observation);
		return text.startsWith('Created ') || text.startsWith('Regenerated ');
	}

	type DeliverableImage = { url: string; alt: string };
	const deliverableImages = $derived<DeliverableImage[]>(
		actions.flatMap((a): DeliverableImage[] => {
			if (a.event.tool_name === 'take_screenshot') {
				const path = extractScreenshotPath(a.observation);
				if (!path) return [];
				return [{ url: `/api/conversations/${conversationId}/download?path=${encodeURIComponent(path)}`, alt: $_('APP$SCREENSHOT_ALT') }];
			}
			// Parsed from the observation text (extractDeliverablePath), not
			// action.path -- see that function's own doc comment: action.path is
			// whatever raw argument the model passed (often just a bare
			// filename now), not the real resolved location the file actually
			// landed at once Ruche auto-categorization redirects it.
			if ((a.event.tool_name === 'create_chart' || a.event.tool_name === 'create_infographic') && toolSucceeded(a)) {
				const path = extractDeliverablePath(a.observation);
				if (!path) return [];
				return [{ url: `/api/conversations/${conversationId}/download?path=${encodeURIComponent(path)}`, alt: '' }];
			}
			return [];
		})
	);

	// No download-pill treatment for create_word_document/create_pdf_document
	// -- removed 2026-08-14. This app runs directly on the user's own PC, not
	// a remote sandbox (the original reason a browser "download" affordance
	// existed) -- the file is already sitting at the real path stated in the
	// assistant's own reply, so a second "download it via the browser" button
	// for the exact same local file was pure clutter (explicit user report:
	// "si les fichiers se stockent au bon endroit pourquoi les afficher pour
	// les télécharger, ça ne sert à rien").
</script>

<div class="flex gap-2.5">
	<div class="w-7 shrink-0"></div>
	<div class="flex flex-col gap-1.5">
		<button
			type="button"
			onclick={() => (expanded = !expanded)}
			class="interactive-surface flex items-center gap-1.5 self-start rounded-full border px-2.5 py-1 text-xs"
			style="border-color: var(--color-border); background-color: var(--color-card); color: var(--color-muted-foreground);"
		>
			<Icon name="wrench" size={12} />
			<span>{actions.length} {actions.length > 1 ? $_('APP$STEP_PLURAL') : $_('APP$STEP_SINGULAR')}</span>
			<span style="transform: rotate({expanded ? 180 : 0}deg);">
				<Icon name="chevron-down" size={12} />
			</span>
		</button>
		{#if galleryImages.length > 0}
			<div class="grid max-w-[85%] grid-cols-3 gap-1.5">
				{#each galleryImages as img (img.displayUrl)}
					<div
						class="relative overflow-hidden rounded-lg border"
						style="border-color: var(--color-border); background-color: var(--color-card);"
					>
						<a href={img.displayUrl} target="_blank" rel="noopener noreferrer" class="block">
							<img src={img.downloadUrl} alt="" loading="lazy" class="aspect-square h-full w-full object-cover" />
						</a>
						<a
							href={img.downloadUrl}
							download
							class="interactive-surface absolute top-1 right-1 flex h-6 w-6 items-center justify-center rounded-md"
							style="background-color: var(--color-card); color: var(--color-muted-foreground);"
							aria-label={$_('BUTTON$DOWNLOAD_FILE')}
							use:tooltip={$_('BUTTON$DOWNLOAD_FILE')}
						>
							<Icon name="download" size={12} />
						</a>
					</div>
				{/each}
			</div>
		{/if}
		{#if deliverableImages.length > 0}
			{#each deliverableImages as img (img.url)}
				<div class="deliverable-image">
					<button type="button" class="deliverable-image-btn" onclick={() => openLightbox(img.url)}>
						<img src={img.url} alt={img.alt} loading="lazy" />
					</button>
					<a
						href={img.url}
						download
						class="deliverable-download-btn"
						aria-label={$_('BUTTON$DOWNLOAD_FILE')}
						use:tooltip={$_('BUTTON$DOWNLOAD_FILE')}
					>
						<Icon name="download" size={13} />
					</a>
				</div>
			{/each}
		{/if}
		{#if expanded}
			<div class="flex flex-col gap-1.5">
				{#each actions as action (action.event.id)}
					<ConversationEvent item={action} {conversationId} nested />
				{/each}
			</div>
		{/if}
	</div>
</div>

<style>
	/* Same shape Markdown.svelte uses for Mermaid diagrams/charts (explicit
	   request: "same behavior as the schemas") -- centered, never cropped
	   (max-width instead of a forced aspect ratio), a small download button
	   instead of the whole thing being a link. No padding/background/border
	   on the WRAPPER, though -- a screenshot or chart PNG already paints its
	   own opaque background, so wrapping it in a second tinted/bordered card
	   just doubled up as a visible frame Mermaid's own (mostly transparent)
	   diagrams never show -- explicit complaint. The thin border lives
	   directly on the image instead, a plain edge, not a filled frame. */
	.deliverable-image {
		position: relative;
		display: flex;
		justify-content: center;
		margin: 0 0 0.375rem;
		max-width: 32rem;
	}
	.deliverable-image-btn {
		display: block;
		min-width: 0;
		padding: 0;
		border: none;
		background: none;
		cursor: pointer;
	}
	.deliverable-image img {
		max-width: 100%;
		height: auto;
		border-radius: 0.5em;
		border: 1px solid var(--color-border);
	}
	.deliverable-download-btn {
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
	.deliverable-download-btn:hover {
		/* Bug: this copied Markdown.svelte's Mermaid hover style verbatim, but
		   that one sits on Mermaid's own dark tinted card -- an 8%-opacity
		   near-white tint over that reads as a subtle highlight. This button
		   instead sits directly on top of a create_chart/create_infographic
		   PNG, which paints its own solid WHITE background right underneath --
		   the same "8% white, 92% transparent" hover let that white show
		   straight through, so the button visibly turned white on hover
		   instead of highlighting. Mixed with --color-card (opaque, no
		   transparent component) instead, so the hover state is a real color
		   regardless of what's rendered behind the button. */
		color: var(--color-foreground);
		background-color: color-mix(in srgb, var(--color-card) 80%, var(--color-foreground) 20%);
	}
</style>
