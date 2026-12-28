<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { nav, navigate, type View } from '$lib/nav.svelte';
	import LlmScreen from './LlmScreen.svelte';
	import AppearanceScreen from './AppearanceScreen.svelte';
	import ApplicationScreen from './ApplicationScreen.svelte';
	import UserScreen from './UserScreen.svelte';
	import SkillsScreen from './SkillsScreen.svelte';
	import MemoryScreen from './MemoryScreen.svelte';
	import McpScreen from './McpScreen.svelte';
	import SecretsScreen from './SecretsScreen.svelte';
	import VerificationScreen from './VerificationScreen.svelte';

	const tabs: { view: View; label: string }[] = [
		{ view: 'settings-llm', label: 'SETTINGS$NAV_LLM' },
		{ view: 'settings-appearance', label: 'SETTINGS$NAV_APPEARANCE' },
		{ view: 'settings-application', label: 'SETTINGS$NAV_APPLICATION' },
		{ view: 'settings-user', label: 'SETTINGS$NAV_USER' },
		{ view: 'settings-skills', label: 'SETTINGS$NAV_SKILLS' },
		{ view: 'settings-memory', label: 'SETTINGS$NAV_MEMORY' },
		{ view: 'settings-mcp', label: 'SETTINGS$NAV_MCP' },
		{ view: 'settings-secrets', label: 'SETTINGS$NAV_SECRETS' },
		{ view: 'settings-verification', label: 'SETTINGS$NAV_VERIFICATION' }
	];
</script>

<div class="flex h-full">
	<nav
		class="flex w-52 shrink-0 flex-col gap-0.5 border-r p-3"
		style="border-color: var(--color-border);"
	>
		{#each tabs as tab (tab.view)}
			<button
				type="button"
				onclick={() => navigate(tab.view)}
				class="interactive-surface rounded-lg border-0 px-3 py-2 text-left text-sm"
				style={nav.view === tab.view
					? 'background-color: var(--color-active-bg); color: var(--color-active-text); font-weight: 500;'
					: ''}
			>
				{$_(tab.label)}
			</button>
		{/each}
	</nav>
	<div class="min-w-0 flex-1 overflow-y-auto">
		{#if nav.view === 'settings-llm'}
			<LlmScreen />
		{:else if nav.view === 'settings-appearance'}
			<AppearanceScreen />
		{:else if nav.view === 'settings-application'}
			<ApplicationScreen />
		{:else if nav.view === 'settings-user'}
			<UserScreen />
		{:else if nav.view === 'settings-skills'}
			<SkillsScreen />
		{:else if nav.view === 'settings-memory'}
			<MemoryScreen />
		{:else if nav.view === 'settings-mcp'}
			<McpScreen />
		{:else if nav.view === 'settings-secrets'}
			<SecretsScreen />
		{:else if nav.view === 'settings-verification'}
			<VerificationScreen />
		{/if}
	</div>
</div>
