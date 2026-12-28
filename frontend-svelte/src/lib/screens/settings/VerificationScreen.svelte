<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { onMount } from 'svelte';
	import { getSettings, saveSettings } from '$lib/api/settings';
	import { displaySuccessToast, displayErrorToast } from '$lib/toast.svelte';
	import Switch from '$lib/components/Switch.svelte';

	let loading = $state(true);
	let saving = $state(false);
	let confirmationMode = $state(false);
	let savedValue = false;

	onMount(async () => {
		try {
			const settings = await getSettings();
			// Flat top-level key on the Node backend (see
			// backend-node/settings/routes.ts + conversations/manager.ts, which
			// reads this exact key to decide whether to pause on tool calls).
			// The Node backend's settings store is flat key-value TEXT (SQLite),
			// so a saved boolean round-trips as the string "true"/"false" on
			// read even though the type says boolean -- check both forms.
			const raw = settings.confirmation_mode as boolean | string | undefined;
			confirmationMode = savedValue = raw === true || raw === 'true';
		} finally {
			loading = false;
		}
	});

	async function handleToggle(value: boolean) {
		confirmationMode = value;
		saving = true;
		try {
			await saveSettings({ confirmation_mode: value });
			savedValue = value;
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch {
			confirmationMode = savedValue;
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			saving = false;
		}
	}
</script>

<div class="mx-auto flex h-full max-w-xl flex-col p-8">
	{#if !loading}
		<h1 class="mb-6 text-xl font-semibold">{$_('SETTINGS$NAV_VERIFICATION')}</h1>
		<div
			class="flex items-center justify-between rounded-xl border p-4"
			style="border-color: var(--color-border); background-color: var(--color-card);"
		>
			<div class="flex flex-col gap-1 pr-4">
				<span class="text-sm font-medium">{$_('SETTINGS$CONFIRMATION_MODE')}</span>
				<span class="text-xs" style="color: var(--color-muted-foreground);">
					{$_('SETTINGS$CONFIRMATION_MODE_TOOLTIP')}
				</span>
			</div>
			<Switch
				checked={confirmationMode}
				onchange={handleToggle}
				label={$_('SETTINGS$CONFIRMATION_MODE')}
			/>
		</div>
	{/if}
</div>
