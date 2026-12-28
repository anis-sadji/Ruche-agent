<script lang="ts">
	import Icon from './Icon.svelte';
	import { _ } from 'svelte-i18n';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import { nav, navigate, type View } from '$lib/nav.svelte';

	const items: { view: View; icon: 'chat' | 'settings'; label: string }[] = [
		{ view: 'conversations', icon: 'chat', label: 'SIDEBAR$CONVERSATIONS' },
		{ view: 'settings-llm', icon: 'settings', label: 'SIDEBAR$SETTINGS' }
	];

	function isActive(view: View) {
		if (view === 'settings-llm') return nav.view.startsWith('settings');
		if (view === 'conversations') return nav.view === 'conversations' || nav.view === 'conversation';
		return nav.view === view;
	}
</script>

<nav
	class="flex h-full w-16 flex-col items-center gap-2 border-r py-4"
	style="border-color: var(--color-border); background-color: var(--color-card);"
>
	<button
		type="button"
		onclick={() => navigate('home')}
		class="interactive-surface mb-4 flex h-9 w-9 items-center justify-center rounded-lg border-0 p-0"
		style="background-color: var(--color-primary); color: var(--color-primary-foreground);"
		aria-label={$_('APP$NAV_HOME')}
		use:tooltip={$_('APP$NAV_HOME')}
	>
		<Icon name="ruche" size={18} />
	</button>

	{#each items as item (item.view)}
		<button
			type="button"
			onclick={() => navigate(item.view)}
			class="interactive-surface flex h-11 w-11 items-center justify-center rounded-xl border-0 p-0 transition-colors"
			style={isActive(item.view)
				? `background-color: var(--color-active-bg); color: var(--color-active-text); `
				: 'color: var(--color-muted-foreground);'}
			use:tooltip={$_(item.label)}
		>
			<Icon name={item.icon} />
		</button>
	{/each}
</nav>
