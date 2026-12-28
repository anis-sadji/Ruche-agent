<script lang="ts">
	import { _ } from 'svelte-i18n';
	import {
		theme,
		setLight,
		setAccent,
		resetAccents,
		DEFAULT_ACCENT_DARK,
		DEFAULT_ACCENT_LIGHT
	} from '$lib/theme.svelte';
	import { getSettings, saveSettings } from '$lib/api/settings';
	import { onMount } from 'svelte';
	import Switch from '$lib/components/Switch.svelte';
	import { displaySuccessToast, displayErrorToast } from '$lib/toast.svelte';

	let loading = $state(true);
	let saving = $state(false);
	let hasChanged = $state(false);
	let savedLight = $state(true);
	let savedAccentDark = $state(DEFAULT_ACCENT_DARK);
	let savedAccentLight = $state(DEFAULT_ACCENT_LIGHT);

	function parseBool(value: unknown): boolean {
		return value === true || value === 'true';
	}

	function parseAccent(value: unknown, fallback: string): string {
		return typeof value === 'string' && value && value !== 'null' ? value : fallback;
	}

	onMount(async () => {
		try {
			const settings = await getSettings();
			savedLight = parseBool(settings.light_theme_enabled);
			savedAccentDark = parseAccent(settings.accent_color_dark, DEFAULT_ACCENT_DARK);
			savedAccentLight = parseAccent(settings.accent_color_light, DEFAULT_ACCENT_LIGHT);
			// Keep reactive state aligned with what was loaded from backend
			setLight(savedLight);
			hasChanged =
				theme.accentDark !== savedAccentDark ||
				theme.accentLight !== savedAccentLight;
		} finally {
			loading = false;
		}
	});

	function checkChanged() {
		hasChanged =
			theme.isLight !== savedLight ||
			theme.accentDark !== savedAccentDark ||
			theme.accentLight !== savedAccentLight;
	}

	async function onToggle(value: boolean) {
		setLight(value);
		checkChanged();
		// Persist immediately so toggling dark/light mode survives reload/restart
		// even if the user doesn't click "Save changes".
		try {
			await saveSettings({ light_theme_enabled: value });
			savedLight = value;
			checkChanged();
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}

	function onAccentChange(e: Event) {
		setAccent((e.target as HTMLInputElement).value);
		checkChanged();
	}

	async function persist(payload: {
		light_theme_enabled: boolean;
		accent_color_dark: string | null;
		accent_color_light: string | null;
	}) {
		saving = true;
		try {
			await saveSettings(payload);
			savedLight = payload.light_theme_enabled;
			savedAccentDark = payload.accent_color_dark || DEFAULT_ACCENT_DARK;
			savedAccentLight = payload.accent_color_light || DEFAULT_ACCENT_LIGHT;
			hasChanged = false;
			displaySuccessToast($_('SETTINGS$THEME_SAVED'));
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			saving = false;
		}
	}

	function handleSave() {
		persist({
			light_theme_enabled: theme.isLight,
			accent_color_dark: theme.accentDark,
			accent_color_light: theme.accentLight
		});
	}

	function handleReset() {
		setLight(true);
		resetAccents();
		checkChanged();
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
				disabled={saving}
				onclick={handleReset}
				class="interactive-surface rounded-lg border px-4 py-2 text-sm font-medium"
				style="border-color: var(--color-border);"
			>
				{$_('SETTINGS$THEME_RESET')}
			</button>
			<button
				type="button"
				disabled={saving || !hasChanged}
				onclick={handleSave}
				class="interactive-primary rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
			>
				{saving ? $_('SETTINGS$SAVING') : $_('SETTINGS$SAVE_CHANGES')}
			</button>
		</div>
	{/if}
</div>
