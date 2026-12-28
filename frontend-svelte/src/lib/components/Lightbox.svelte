<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import { lightboxState, closeLightbox } from '$lib/lightbox.svelte';
	import Icon from './Icon.svelte';

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') closeLightbox();
	}
</script>

<svelte:window onkeydown={lightboxState.current ? onKeydown : undefined} />

{#if lightboxState.current}
	<div
		class="fixed inset-0 z-[60] flex items-center justify-center p-6"
		style="background-color: color-mix(in srgb, black 85%, transparent);"
		role="presentation"
		onclick={(e) => {
			if (e.target === e.currentTarget) closeLightbox();
		}}
	>
		<img
			src={lightboxState.current.src}
			alt={$_('APP$ATTACHMENT_ALT')}
			class="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
		/>
		<div class="absolute top-4 right-4 flex items-center gap-2">
			<a
				href={lightboxState.current.downloadHref}
				download
				class="interactive-surface flex h-9 w-9 items-center justify-center rounded-lg"
				style="background-color: rgba(20, 20, 20, 0.75); color: white; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);"
				aria-label={$_('BUTTON$DOWNLOAD_FILE')}
				use:tooltip={$_('BUTTON$DOWNLOAD_FILE')}
			>
				<Icon name="download" size={16} />
			</a>
			<button
				type="button"
				onclick={closeLightbox}
				class="interactive-surface flex h-9 w-9 items-center justify-center rounded-lg"
				style="background-color: rgba(20, 20, 20, 0.75); color: white; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);"
				aria-label={$_('BUTTON$CLOSE')}
				use:tooltip={$_('BUTTON$CLOSE')}
			>
				<Icon name="x" size={18} />
			</button>
		</div>
	</div>
{/if}
