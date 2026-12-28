<script lang="ts">
	import '../app.css';
	import favicon from '$lib/assets/favicon.svg';
	import { initI18n } from '$lib/i18n';
	import { initThemeFromCache } from '$lib/theme.svelte';

	initI18n();
	initThemeFromCache();

	let { children } = $props();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

{@render children()}
