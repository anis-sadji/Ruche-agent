<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { theme, setLight, setAccent, resetAccents, syncFromSettings } from '$lib/theme.svelte';
	import { getSettings, saveSettings, type SettingsUpdate } from '$lib/api/settings';
	import { onMount } from 'svelte';
	import Switch from '$lib/components/Switch.svelte';
	import { displaySuccessToast, displayErrorToast } from '$lib/toast.svelte';

	let loading = $state(true);

	onMount(async () => {
		try {
			syncFromSettings(await getSettings());
		} finally {
			loading = false;
		}
	});

	// Every choice is kept at once: there is nothing to confirm, and a colour
	// left unsaved used to disappear at the next start.
	async function persist(update: SettingsUpdate) {
		try {
			await saveSettings(update);
			displaySuccessToast($_('SETTINGS$THEME_SAVED'));
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}

	function onToggle(value: boolean) {
		setLight(value);
		persist({ light_theme_enabled: value });
	}

	function onAccentChange(e: Event) {
		const color = (e.target as HTMLInputElement).value;
		setAccent(color);
		persist(theme.isLight ? { accent_color_light: color } : { accent_color_dark: color });
	}

	function handleReset() {
		setLight(true);
		resetAccents();
		persist({ light_theme_enabled: true, accent_color_dark: null, accent_color_light: null });
	}
</script>

<div class="mx-auto flex h-full max-w-xl flex-col justify-between p-8">
	{#if !loading}
		<div class="flex flex-col gap-6">
			<div>
				<h1 class="text-xl font-semibold">{$_('SETTINGS$NAV_APPEARANCE')}</h1>
				<p class="mt-1 text-sm" style="color: var(--color-muted-foreground);">
					{$_('SETTINGS$APPEARANCE_DESCRIPTION')}
				</p>
			</div>

			<div
				class="flex items-center justify-between rounded-xl border p-4"
				style="border-color: var(--color-border); background-color: var(--color-card);"
			>
				<span class="text-sm font-medium">{$_('SETTINGS$LIGHT_THEME')}</span>
				<Switch checked={theme.isLight} onchange={onToggle} label={$_('SETTINGS$LIGHT_THEME')} />
			</div>

			<div
				class="flex items-center justify-between rounded-xl border p-4"
				style="border-color: var(--color-border); background-color: var(--color-card);"
			>
				<span class="text-sm font-medium">{$_('SETTINGS$THEME_CUSTOM_TITLE')}</span>
				<input
					type="color"
					value={theme.accent}
					onchange={onAccentChange}
					class="h-9 w-14 cursor-pointer rounded-md border"
					style="border-color: var(--color-border);"
				/>
			</div>
		</div>

		<div class="flex justify-end gap-3 pt-6">
			<button
				type="button"
				onclick={handleReset}
				class="interactive-surface rounded-lg border px-4 py-2 text-sm font-medium"
				style="border-color: var(--color-border);"
			>
				{$_('SETTINGS$THEME_RESET')}
			</button>
		</div>
	{/if}
</div>
