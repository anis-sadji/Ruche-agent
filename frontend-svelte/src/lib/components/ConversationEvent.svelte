<script lang="ts">
	import { _, locale } from 'svelte-i18n';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import Icon from './Icon.svelte';
	import Markdown from './Markdown.svelte';
	import {
		messageRole,
		messageText,
		messageImages,
		messageFiles,
		actionThought,
		actionSummary,
		observationText,
		iconForAction,
		isCorrectiveNudge,
		extractSearchImageUrls,
		extractScreenshotPath,
		textForClipboardHtml,
		textForClipboardPlainText,
		type RenderItem,
		type ProjetYEvent
	} from '$lib/conversation-events';
	import { openLightbox } from '$lib/lightbox.svelte';

	// nested: true when rendered inside ActionGroup.svelte's expanded list --
	// the group already provides the avatar-column gutter for the whole
	// stack, so an individual action card skips its own copy of it (avoiding
	// a doubled indent) and only contributes its own content.
	let { item, conversationId, nested = false }: { item: RenderItem; conversationId: string; nested?: boolean } =
		$props();

	// Collapsed by default -- this app is for non-technical employees: they
	// see the tool's name and a short summary (already enough to follow
	// along, e.g. "Filesystem -- Desktop"), and only expand a card if they
	// actually want to see the raw command/output. Starting everything open
	// was the opposite of that -- a wall of technical detail nobody asked
	// for. Image search results are the exception: the image itself (not a
	// technical detail, the actual thing that was asked for) should just be
	// visible immediately, not hidden behind an extra click.
	// create_word_document/create_pdf_document/create_chart are the same
	// case for a generated document/chart -- it's the deliverable itself,
	// not a technical detail, so its card shouldn't be hidden behind a click
	// either.
	//
	// take_screenshot deliberately does NOT get this treatment (explicit
	// request, and it never actually was a "requested deliverable" the way
	// the others are) -- a screenshot the agent takes for its OWN
	// verification (checking a file it just edited actually looks right)
	// isn't something the person asked to see, and always auto-showing it
	// meant they saw one on every internal check, not just the rare case
	// where they themselves asked for one. Collapsed like any other
	// technical action; still one click away if they want it.
	let expanded = $state(
		item.event.tool_name === 'search_images' ||
			item.event.tool_name === 'create_word_document' ||
			item.event.tool_name === 'create_pdf_document' ||
			item.event.tool_name === 'create_chart' ||
			item.event.tool_name === 'create_infographic'
	);
	let copied = $state(false);

	function toolLabel(toolName: unknown): string {
		return String(toolName || $_('APP$TOOL_FALLBACK'))
			.replace(/([a-z])([A-Z])/g, '$1 $2')
			.replace(/_/g, ' ');
	}

	// A file the agent actually wrote or read -- not list_directory, which
	// also carries a `path` (a folder, nothing to download) under the same
	// FileEditorAction kind.
	//
	// `observation` is the sibling ObservationEvent (RenderItem's own
	// `.observation`, NOT a field on the ActionEvent -- the two are separate
	// events in the wire protocol, only paired up client-side by
	// buildRenderItems). Reading `event.observation` here was the bug: it's
	// always undefined on an ActionEvent, so the screenshot path never
	// parsed and the image never rendered, no matter how the card's markup
	// looked.
	const DOWNLOADABLE_TOOLS = new Set([
		'write_file',
		'read_file',
		'take_screenshot',
		'write_excel',
		'create_word_document',
		'create_pdf_document',
		'create_chart',
		'create_infographic'
	]);

	function downloadUrl(event: Record<string, unknown>, observation: ProjetYEvent | null): string | null {
		const toolName = event.tool_name;
		if (typeof toolName !== 'string' || !DOWNLOADABLE_TOOLS.has(toolName)) return null;
		const action = event.action as Record<string, unknown> | undefined;
		const path = toolName === 'take_screenshot' ? extractScreenshotPath(observation) : action?.path;
		if (typeof path !== 'string' || !path) return null;
		return `/api/conversations/${conversationId}/download?path=${encodeURIComponent(path)}`;
	}

	function screenshotUrl(event: Record<string, unknown>, observation: ProjetYEvent | null): string | null {
		return event.tool_name === 'take_screenshot' ||
			event.tool_name === 'create_chart' ||
			event.tool_name === 'create_infographic'
			? downloadUrl(event, observation)
			: null;
	}

	// search_images (tools.ts) returns plain text with an `IMAGE_URL: <url>`
	// marker per result -- the same "backend emits a recognizable pattern,
	// frontend parses it back out" contract take_screenshot's own
	// "Screenshot saved to <path>" text uses. Unlike a screenshot these are
	// already-external URLs, so there's no local file to route through this
	// app's own download endpoint -- the <img> can just point straight at them.
	function searchImageUrls(event: Record<string, unknown>, observation: ProjetYEvent | null): string[] {
		return event.tool_name === 'search_images' ? extractSearchImageUrls(observation) : [];
	}

	async function copyMessage(text: string) {
		try {
			// Writes both a rich-text and a plain-text payload at once so the
			// paste target picks whichever it understands -- Word/Gmail/Outlook/
			// Slack render the HTML (real bold, real lists), while a plain
			// text box falls back to the syntax-stripped plain text instead of
			// literal markdown source. ClipboardItem isn't universally
			// supported (older Safari in particular) -- falls back to the old
			// plain writeText() behavior rather than failing the copy outright.
			if (typeof ClipboardItem !== 'undefined') {
				await navigator.clipboard.write([
					new ClipboardItem({
						'text/html': new Blob([textForClipboardHtml(text)], { type: 'text/html' }),
						'text/plain': new Blob([textForClipboardPlainText(text)], { type: 'text/plain' })
					})
				]);
			} else {
				await navigator.clipboard.writeText(textForClipboardPlainText(text));
			}
		} catch {
			return;
		}
		copied = true;
		setTimeout(() => (copied = false), 1500);
	}
</script>

{#if item.kind === 'message'}
	{@const role = messageRole(item.event)}
	{@const text = messageText(item.event)}
	{@const images = messageImages(item.event)}
	{@const files = messageFiles(item.event)}
	{#if isCorrectiveNudge(item.event)}
		<!-- Framework-internal retry nudge, not something the person typed --
		     see isCorrectiveNudge for why it otherwise looks identical to a
		     real user message on the wire. Shown as a neutral system note,
		     not attributed to either side of the conversation. -->
		<div class="flex items-center justify-center gap-1.5 py-1 text-xs" style="color: var(--color-muted-foreground);">
			<Icon name="refresh" size={12} />
			<span>{$_('APP$AGENT_RETRY_NUDGE')}</span>
		</div>
	{:else if text || images.length || files.length}
		{@const queued = item.event.queued === true}
		{#if role === 'user'}
			<div class="flex justify-end gap-2.5">
				<div class="flex max-w-[75%] flex-col items-end gap-1.5 group/msg">
					{#if files.length}
						<div class="flex flex-wrap justify-end gap-1.5">
							{#each files as file (file.path)}
								<a
									href={`/api/conversations/${conversationId}/download?path=${encodeURIComponent(file.path)}`}
									download
									class="interactive-surface flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs"
									style="border-color: var(--color-border); background-color: var(--color-card); color: var(--color-foreground);"
									aria-label={$_('APP$ATTACHMENT_ALT')}
									use:tooltip={$_('BUTTON$DOWNLOAD_FILE')}
								>
									<Icon name="file" size={13} />
									<span class="max-w-48 truncate">{file.name}</span>
								</a>
							{/each}
						</div>
					{/if}
					{#if images.length}
						<div class="flex flex-wrap justify-end gap-1.5">
							{#each images as src, i (i)}
								<div class="group/img relative h-24 w-24 overflow-hidden rounded-lg">
									<button type="button" onclick={() => openLightbox(src)} class="block h-full w-full">
										<img {src} alt={$_('APP$ATTACHMENT_ALT')} class="h-full w-full object-cover" />
									</button>
									<a
										href={src}
										download
										class="interactive-surface absolute top-1 right-1 flex h-6 w-6 items-center justify-center rounded-md opacity-0 transition-opacity group-hover/img:opacity-100"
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
					{#if text}
						<div
							class="group relative rounded-2xl rounded-tr-sm px-4 py-2.5 pr-9 text-sm whitespace-pre-wrap"
							style="background-color: var(--color-primary); color: var(--color-primary-foreground); opacity: {queued
								? 0.55
								: 1};"
						>
							{text}
							<button
								type="button"
								onclick={() => copyMessage(text)}
								class="absolute top-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-md opacity-0 transition-opacity group-hover:opacity-100"
								style="background-color: color-mix(in srgb, var(--color-primary-foreground) 18%, transparent); color: var(--color-primary-foreground);"
								aria-label={$_('BUTTON$COPY')}
								use:tooltip={$_('BUTTON$COPY')}
							>
								<Icon name={copied ? 'check' : 'copy'} size={12} />
							</button>
						</div>
					{/if}
					{#if item.event.timestamp && !isNaN(new Date(item.event.timestamp as string).getTime())}
						<div class="flex items-center justify-end text-[10px] opacity-0 group-hover/msg:opacity-70 transition-opacity duration-200" style="color: var(--color-muted-foreground);">
							{new Intl.DateTimeFormat($locale || 'fr', { hour: '2-digit', minute: '2-digit' }).format(new Date(item.event.timestamp as string))}
						</div>
					{/if}
					{#if queued}
						<span class="flex items-center gap-1 text-xs" style="color: var(--color-muted-foreground);">
							<Icon name="refresh" size={11} />
							{$_('CHAT_INTERFACE$MESSAGE_QUEUED')}
						</span>
					{/if}
				</div>
				<div
					class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
					style="background-color: var(--color-card); border: 1px solid var(--color-border); color: var(--color-muted-foreground);"
				>
					<Icon name="user" size={14} />
				</div>
			</div>
		{:else}
			<div class="flex gap-2.5 group/msg">
				<div
					class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
					style="background-color: var(--color-primary); color: var(--color-primary-foreground);"
				>
					<Icon name="ruche" size={14} />
				</div>
				<div class="flex flex-col gap-1.5 max-w-[75%]">
					<div
						class="group relative rounded-2xl rounded-tl-sm px-4 py-2.5 pr-9"
						style="background-color: var(--color-card); border: 1px solid var(--color-border);"
					>
						<Markdown {text} {conversationId} />
						<button
							type="button"
							onclick={() => copyMessage(text)}
							class="interactive-surface absolute top-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-md opacity-0 transition-opacity group-hover:opacity-100"
							style="color: var(--color-muted-foreground);"
							aria-label={$_('BUTTON$COPY')}
							use:tooltip={$_('BUTTON$COPY')}
						>
							<Icon name={copied ? 'check' : 'copy'} size={12} />
						</button>
					</div>
					{#if item.event.timestamp && !isNaN(new Date(item.event.timestamp as string).getTime())}
						<div class="flex items-center justify-start ml-1 text-[10px] opacity-0 group-hover/msg:opacity-70 transition-opacity duration-200" style="color: var(--color-muted-foreground);">
							{new Intl.DateTimeFormat($locale || 'fr', { hour: '2-digit', minute: '2-digit' }).format(new Date(item.event.timestamp as string))}
						</div>
					{/if}
				</div>
			</div>
		{/if}
	{/if}
{:else if item.kind === 'action'}
	{@const thought = actionThought(item.event)}
	{@const result = item.observation ? observationText(item.observation) : ''}
	{@const fileUrl = downloadUrl(item.event, item.observation)}
	{@const imgUrl = screenshotUrl(item.event, item.observation)}
	{@const imageUrls = searchImageUrls(item.event, item.observation)}
	{#snippet actionCard()}
		<div class="flex max-w-[85%] flex-col gap-1.5">
			{#if thought}
				<p class="text-sm italic" style="color: var(--color-muted-foreground);">{thought}</p>
			{/if}
			<div
				class="overflow-hidden rounded-xl border text-xs"
				style="border-color: var(--color-border); background-color: var(--color-card);"
			>
				<button
					type="button"
					onclick={() => (expanded = !expanded)}
					class="interactive-surface flex w-full items-start gap-2 border-0 bg-transparent px-3 py-2 text-left"
					style="color: var(--color-muted-foreground);"
				>
					<span class="mt-0.5 shrink-0"><Icon name={iconForAction(item.event)} size={14} /></span>
					<span class="font-medium" style="color: var(--color-foreground);"
						>{toolLabel(item.event.tool_name)}</span
					>
					<span class="min-w-0 font-mono break-words" style="color: var(--color-muted-foreground);"
						>{actionSummary(item.event)}</span
					>
					{#if result}
						<span class="mt-0.5 ml-auto shrink-0" style="transform: rotate({expanded ? 0 : -90}deg);">
							<Icon name="chevron-down" size={14} />
						</span>
					{/if}
				</button>
				{#if item.review?.allowed}
					<p class="flex items-start gap-1.5 px-3 pb-2" style="color: var(--color-muted-foreground);">
						<span class="mt-0.5 shrink-0"><Icon name="check" size={12} /></span>
						<span class="min-w-0 break-words"
							>{$_('REVIEW$ALLOWED')}{item.review.reason ? ` : ${item.review.reason}` : ''}</span
						>
					</p>
				{/if}
				{#if imgUrl && expanded && !nested}
					<div class="relative border-t p-2" style="border-color: var(--color-border);">
						<button type="button" onclick={() => openLightbox(imgUrl)} class="block w-full">
							<img src={imgUrl} alt={$_('APP$SCREENSHOT_ALT')} class="max-h-80 w-full rounded-lg object-contain" />
						</button>
						<a
							href={imgUrl}
							download
							class="interactive-surface absolute top-3.5 right-3.5 flex h-6 w-6 items-center justify-center rounded-md"
							style="background-color: var(--color-card); color: var(--color-muted-foreground);"
							aria-label={$_('BUTTON$DOWNLOAD_FILE')}
							use:tooltip={$_('BUTTON$DOWNLOAD_FILE')}
						>
							<Icon name="download" size={13} />
						</a>
					</div>
				{/if}
				{#if imageUrls.length > 0 && expanded && !nested}
					<div class="grid grid-cols-3 gap-1.5 border-t p-2" style="border-color: var(--color-border);">
						{#each imageUrls as url (url)}
							<div class="relative overflow-hidden rounded-lg" style="background-color: var(--color-background);">
								<button
									type="button"
									onclick={() =>
										openLightbox(`/api/conversations/${conversationId}/download-image?url=${encodeURIComponent(url)}`)}
									class="block"
								>
									<img src={`/api/conversations/${conversationId}/download-image?url=${encodeURIComponent(url)}`} alt="" loading="lazy" class="aspect-square h-full w-full object-cover" />
								</button>
								<a
									href={`/api/conversations/${conversationId}/download-image?url=${encodeURIComponent(url)}`}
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
				{#if result && expanded && (nested || (!imgUrl && imageUrls.length === 0))}
					<div class="relative border-t" style="border-color: var(--color-border);">
						<pre
							class="max-h-64 overflow-y-auto overflow-x-hidden px-3 py-2 pr-9 font-mono whitespace-pre-wrap break-words"
							style="color: var(--color-muted-foreground);">{result}</pre>
						{#if fileUrl}
							<a
								href={fileUrl}
								download
								class="interactive-surface absolute top-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-md"
								style="background-color: var(--color-card); color: var(--color-muted-foreground);"
								aria-label={$_('BUTTON$DOWNLOAD_FILE')}
								use:tooltip={$_('BUTTON$DOWNLOAD_FILE')}
							>
								<Icon name="download" size={13} />
							</a>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	{/snippet}
	{#if nested}
		{@render actionCard()}
	{:else}
		<div class="flex gap-2.5">
			<div class="w-7 shrink-0"></div>
			{@render actionCard()}
		</div>
	{/if}
{:else if item.kind === 'error'}
	<div class="flex gap-2.5">
		<div
			class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
			style="background-color: color-mix(in srgb, var(--color-destructive) 15%, transparent); color: var(--color-destructive);"
		>
			<Icon name="alert" size={14} />
		</div>
		<div
			class="max-w-[75%] rounded-2xl rounded-tl-sm px-4 py-2.5 text-sm"
			style="background-color: color-mix(in srgb, var(--color-destructive) 8%, transparent); border: 1px solid var(--color-destructive); color: var(--color-destructive);"
		>
			{(item.event.error as string) || (item.event.detail as string) || $_('APP$STATUS_ERROR')}
		</div>
	</div>
{/if}
