<script lang="ts">
	import { toasts, dismissToast } from '$lib/toast.svelte';
	import { _ } from 'svelte-i18n';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import Icon from './Icon.svelte';
</script>

<div class="pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2">
	{#each toasts as toast (toast.id)}
		<div
			class="pointer-events-auto flex items-start gap-2 rounded-lg border py-2.5 pr-2.5 pl-4 text-sm shadow-lg"
			style="background-color: var(--color-card); border-color: {toast.kind === 'error'
				? 'var(--color-destructive)'
				: 'var(--color-border)'}; color: {toast.kind === 'error'
				? 'var(--color-destructive)'
				: 'var(--color-foreground)'};"
		>
			<span class="flex-1">{toast.text}</span>
			<button
				type="button"
				onclick={() => dismissToast(toast.id)}
				class="interactive-surface flex h-5 w-5 shrink-0 items-center justify-center rounded-md opacity-70 hover:opacity-100"
				aria-label={$_('BUTTON$CLOSE')}
				use:tooltip={$_('BUTTON$CLOSE')}
			>
				<Icon name="x" size={12} />
			</button>
		</div>
	{/each}
</div>
