<script lang="ts">
	import { onMount } from 'svelte';
	import { locale, isLoading } from 'svelte-i18n';
	import Sidebar from '$lib/components/Sidebar.svelte';
	import ToastHost from '$lib/components/ToastHost.svelte';
	import ConfirmDialog from '$lib/components/ConfirmDialog.svelte';
	import Lightbox from '$lib/components/Lightbox.svelte';
	import { syncFromSettings } from '$lib/theme.svelte';
	import { getSettings } from '$lib/api/settings';
	import { cacheLocale } from '$lib/i18n';
	import { nav } from '$lib/nav.svelte';
	import HomeScreen from '$lib/screens/HomeScreen.svelte';
	import ConversationsScreen from '$lib/screens/ConversationsScreen.svelte';
	import ConversationScreen from '$lib/screens/ConversationScreen.svelte';
	import SettingsShell from '$lib/screens/settings/SettingsShell.svelte';

	// One page, one entry point: a single root component that
	// switches between screens via a plain reactive store (see nav.svelte.ts),
	// not SvelteKit file-based routing. The backend remains the single source
	// of truth for language and theme, fetched once here.
	onMount(async () => {
		try {
			const settings = await getSettings();
			syncFromSettings(settings);
			if (settings.language) {
				locale.set(settings.language);
				cacheLocale(settings.language);
			}
		} catch (e) {
			console.error('Failed to load settings', e);
		}
	});
</script>

{#if !$isLoading}
	<div class="flex h-screen">
		<Sidebar />
		<main class="min-w-0 flex-1 overflow-auto">
			{#if nav.view === 'home'}
				<HomeScreen />
			{:else if nav.view === 'conversations'}
				<ConversationsScreen />
			{:else if nav.view === 'conversation' && nav.conversationId}
				{#key nav.conversationId}
					<ConversationScreen id={nav.conversationId} />
				{/key}
			{:else if nav.view.startsWith('settings')}
				<SettingsShell />
			{/if}
		</main>
	</div>
	<ToastHost />
	<ConfirmDialog />
	<Lightbox />
{/if}
