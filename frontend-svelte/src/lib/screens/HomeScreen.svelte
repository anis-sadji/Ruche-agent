<script lang="ts">
	import { _ } from 'svelte-i18n';
	import Icon from '$lib/components/Icon.svelte';
	import RucheLogo from '$lib/components/RucheLogo.svelte';
	import { navigate } from '$lib/nav.svelte';
</script>

<!-- Neutral landing page -- distinct from the conversations screen (start/list
     chats). Home must not just duplicate that screen. -->
<div class="flex h-full flex-col items-center justify-center gap-6 p-8 text-center">
	<div class="flex h-20 w-48 items-center justify-center">
		<RucheLogo />
	</div>
	<div>
		<h1 class="text-xl font-semibold">{$_('APP$HOME_WELCOME_TITLE')}</h1>
		<p class="mt-1 text-sm" style="color: var(--color-muted-foreground);">
			{$_('APP$HOME_WELCOME_SUBTITLE')}
		</p>
	</div>
	<div class="flex gap-3">
		<button
			type="button"
			onclick={() => navigate('conversations')}
			class="interactive-primary flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium"
		>
			<Icon name="chat" size={16} />
			{$_('APP$HOME_MY_CONVERSATIONS')}
		</button>
		<button
			type="button"
			onclick={() => navigate('settings-llm')}
			class="interactive-surface flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium"
			style="border-color: var(--color-border);"
		>
			<Icon name="settings" size={16} />
			{$_('SIDEBAR$SETTINGS')}
		</button>
	</div>
</div>
