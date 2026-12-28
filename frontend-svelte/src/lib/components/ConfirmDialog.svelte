<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { confirmState, resolveConfirmDialog } from '$lib/confirm.svelte';
</script>

{#if confirmState.current}
	<div
		class="fixed inset-0 z-50 flex items-center justify-center p-4"
		style="background-color: color-mix(in srgb, black 50%, transparent);"
		role="presentation"
		onclick={(e) => {
			if (e.target === e.currentTarget) resolveConfirmDialog(false);
		}}
	>
		<div
			class="flex w-full max-w-sm flex-col gap-4 rounded-xl border p-5 shadow-lg"
			style="background-color: var(--color-card); border-color: var(--color-border); color: var(--color-foreground);"
			role="alertdialog"
			aria-modal="true"
		>
			<p class="text-sm">{confirmState.current.message}</p>
			<div class="flex justify-end gap-2">
				<button
					type="button"
					onclick={() => resolveConfirmDialog(false)}
					class="interactive-surface rounded-lg border px-3 py-1.5 text-sm font-medium"
					style="border-color: var(--color-border);"
				>
					{$_('SETTINGS_FORM$CANCEL_LABEL')}
				</button>
				<button
					type="button"
					onclick={() => resolveConfirmDialog(true)}
					class="interactive-primary rounded-lg px-3 py-1.5 text-sm font-medium"
				>
					{$_('BUTTON$CONFIRM')}
				</button>
			</div>
		</div>
	</div>
{/if}
