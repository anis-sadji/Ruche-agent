<script lang="ts">
	import { _, locale } from 'svelte-i18n';
	import { onMount } from 'svelte';
	import { getSettings, saveSettings } from '$lib/api/settings';
	import { displaySuccessToast, displayErrorToast } from '$lib/toast.svelte';
	import Switch from '$lib/components/Switch.svelte';
	import Select from '$lib/components/Select.svelte';
	import { SUPPORTED_LOCALES, cacheLocale } from '$lib/i18n';

	const LANGUAGE_LABELS: Record<string, string> = {
		en: 'English',
		ja: '日本語',
		'zh-CN': '简体中文',
		'zh-TW': '繁體中文',
		'ko-KR': '한국어',
		no: 'Norsk',
		ar: 'العربية',
		de: 'Deutsch',
		fr: 'Français',
		it: 'Italiano',
		pt: 'Português',
		es: 'Español',
		ca: 'Català',
		tr: 'Türkçe',
		uk: 'Українська'
	};

	let loading = $state(true);
	let saving = $state(false);
	let language = $state('en');
	let analyticsEnabled = $state(true);
	let soundNotifications = $state(false);

	onMount(async () => {
		try {
			const settings = await getSettings();
			language = settings.language || 'en';
			// null means "not answered yet" -- analytics is opt-in by default.
			analyticsEnabled = settings.user_consents_to_analytics ?? true;
			soundNotifications = !!settings.enable_sound_notifications;
		} finally {
			loading = false;
		}
	});

	async function persist(update: Record<string, unknown>) {
		saving = true;
		try {
			await saveSettings(update);
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			saving = false;
		}
	}

	function handleLanguageChange(next: string) {
		language = next;
		locale.set(next);
		// Keep the startup cache in step so the next app load boots straight
		// into this language (see i18n.ts).
		cacheLocale(next);
		persist({ language: next });
	}

	function handleAnalyticsToggle(value: boolean) {
		analyticsEnabled = value;
		persist({ user_consents_to_analytics: value });
	}

	function handleSoundToggle(value: boolean) {
		soundNotifications = value;
		persist({ enable_sound_notifications: value });
	}
</script>

<div class="mx-auto flex h-full max-w-xl flex-col gap-6 p-8">
	<h1 class="text-xl font-semibold">{$_('SETTINGS$NAV_APPLICATION')}</h1>

	{#if !loading}
		<label class="flex flex-col gap-1.5">
			<span class="text-sm font-medium">{$_('SETTINGS$LANGUAGE')}</span>
			<Select
				value={language}
				onchange={handleLanguageChange}
				disabled={saving}
				options={SUPPORTED_LOCALES.map((code) => ({ value: code, label: LANGUAGE_LABELS[code] ?? code }))}
				ariaLabel={$_('SETTINGS$LANGUAGE')}
			/>
		</label>

		<div
			class="flex items-center justify-between rounded-xl border p-4"
			style="border-color: var(--color-border); background-color: var(--color-card);"
		>
			<span class="text-sm font-medium">{$_('SETTINGS$SOUND_NOTIFICATIONS')}</span>
			<Switch checked={soundNotifications} onchange={handleSoundToggle} />
		</div>

		<div
			class="flex items-center justify-between rounded-xl border p-4"
			style="border-color: var(--color-border); background-color: var(--color-card);"
		>
			<span class="text-sm font-medium">{$_('ANALYTICS$SEND_ANONYMOUS_DATA')}</span>
			<Switch checked={analyticsEnabled} onchange={handleAnalyticsToggle} />
		</div>
	{/if}
</div>
