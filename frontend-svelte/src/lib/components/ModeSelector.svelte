<script lang="ts">
	import { _ } from 'svelte-i18n';
	import Icon from './Icon.svelte';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import type { ConversationMode } from '$lib/api/conversation';

	let {
		mode,
		disabled = false,
		onchange
	}: { mode: ConversationMode; disabled?: boolean; onchange: (mode: ConversationMode) => void } = $props();

	const modes: { id: ConversationMode; icon: 'zap' | 'notebook' | 'pencil'; label: string; hint: string }[] = [
		{ id: 'auto', icon: 'zap', label: $_('CONVERSATION$MODE_AUTO'), hint: $_('CONVERSATION$MODE_AUTO_HINT') },
		{ id: 'plan', icon: 'notebook', label: $_('CONVERSATION$MODE_PLAN'), hint: $_('CONVERSATION$MODE_PLAN_HINT') },
		{
			id: 'modification',
			icon: 'pencil',
			label: $_('CONVERSATION$MODE_MODIFICATION'),
			hint: $_('CONVERSATION$MODE_MODIFICATION_HINT')
		}
	];
</script>

<div
	class="flex items-center gap-0.5 rounded-lg border p-0.5"
	style="border-color: var(--color-border);"
	role="radiogroup"
	aria-label={$_('CONVERSATION$MODE_GROUP_LABEL')}
>
	{#each modes as m (m.id)}
		<button
			type="button"
			{disabled}
			onclick={() => onchange(m.id)}
			class="interactive-surface flex items-center justify-center rounded-md p-1.5 disabled:opacity-50"
			style={mode === m.id
				? 'background-color: var(--color-active-bg); color: var(--color-active-text); '
				: 'color: var(--color-muted-foreground);'}
			aria-label={m.label}
			aria-pressed={mode === m.id}
			use:tooltip={`${m.label} : ${m.hint}`}
		>
			<Icon name={m.icon} size={15} />
		</button>
	{/each}
</div>
