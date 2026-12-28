<script lang="ts">
	import { _ } from 'svelte-i18n';
	import Icon from './Icon.svelte';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import type { OrchestrationMode } from '$lib/api/conversation';

	let {
		orchestration,
		disabled = false,
		onchange
	}: { orchestration: OrchestrationMode; disabled?: boolean; onchange: (value: OrchestrationMode) => void } =
		$props();

	// 'decompose' deliberately hidden for now (explicit request) -- not
	// removed, just not offered here or usable by the agent (see
	// switch_conversation_orchestration's tool schema in tools.ts). Re-adding
	// it later is just uncommenting this entry, the backend logic for it
	// still exists untouched.
	const options: { id: OrchestrationMode; icon: 'brain' | 'list-checks' | 'users'; label: string; hint: string }[] = [
		{
			id: 'single',
			icon: 'brain',
			label: $_('CONVERSATION$ORCHESTRATION_SINGLE'),
			hint: $_('CONVERSATION$ORCHESTRATION_SINGLE_HINT')
		},
		{
			id: 'team',
			icon: 'users',
			label: $_('CONVERSATION$ORCHESTRATION_TEAM'),
			hint: $_('CONVERSATION$ORCHESTRATION_TEAM_HINT')
		}
	];

	// A dropdown, not a 3-icon button group like ModeSelector right next to
	// it -- that group-of-icon-buttons look was easy to mistake for a second
	// copy of the mode switch (auto/plan/modification), since both ended up
	// as bare icons in identical pill containers side by side. Showing the
	// current choice as a labeled trigger (icon + name, like the model
	// picker) makes it read as its own distinct control instead of visually
	// competing with the one next to it.
	let open = $state(false);
	let rootEl = $state<HTMLDivElement>();

	const selected = $derived(options.find((o) => o.id === orchestration) ?? options[0]);

	function select(id: OrchestrationMode) {
		open = false;
		if (id !== orchestration) onchange(id);
	}

	function handleWindowClick(e: MouseEvent) {
		if (open && rootEl && !rootEl.contains(e.target as Node)) open = false;
	}
</script>

<svelte:window
	onclick={handleWindowClick}
	onkeydown={(e) => {
		if (e.key === 'Escape') open = false;
	}}
/>

<div bind:this={rootEl} class="relative">
	<button
		type="button"
		{disabled}
		onclick={() => (open = !open)}
		class="interactive-surface flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm outline-none disabled:opacity-50"
		style={open
			? 'border-color: var(--color-primary); background-color: var(--color-active-bg); color: var(--color-active-text);'
			: 'border-color: var(--color-border); background-color: var(--color-card); color: var(--color-foreground);'}
		aria-label={$_('CONVERSATION$ORCHESTRATION_GROUP_LABEL')}
		aria-haspopup="listbox"
		aria-expanded={open}
		use:tooltip={selected.hint}
	>
		<Icon name={selected.icon} size={14} />
		<span class="max-w-24 truncate">{selected.label}</span>
		<Icon name="chevron-down" size={13} />
	</button>
	{#if open}
		<div
			class="absolute right-0 z-50 mt-1 w-48 overflow-hidden rounded-lg border py-1 shadow-lg"
			style="border-color: var(--color-border); background-color: var(--color-card);"
			role="listbox"
		>
			{#each options as opt (opt.id)}
				<button
					type="button"
					role="option"
					aria-selected={opt.id === orchestration}
					onclick={() => select(opt.id)}
					use:tooltip={opt.hint}
					class="interactive-surface flex w-full items-center gap-2 px-3 py-2 text-left"
					style={opt.id === orchestration
						? 'background-color: var(--color-active-bg); color: var(--color-active-text); '
						: 'color: var(--color-foreground);'}
				>
					<Icon name={opt.icon} size={14} />
					<span class="min-w-0 truncate text-sm font-medium">{opt.label}</span>
				</button>
			{/each}
		</div>
	{/if}
</div>
