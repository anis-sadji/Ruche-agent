<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { onMount } from 'svelte';
	import { getDockerState, getSettings, saveSettings } from '$lib/api/settings';
	import { displaySuccessToast, displayErrorToast } from '$lib/toast.svelte';
	import Switch from '$lib/components/Switch.svelte';

	type ToggleKey = 'confirm_sensitive_actions' | 'confirmation_mode' | 'isolate_commands';
	const TOGGLES: { key: ToggleKey; label: string; hint: string }[] = [
		{
			key: 'confirm_sensitive_actions',
			label: 'SETTINGS$CONFIRM_SENSITIVE',
			hint: 'SETTINGS$CONFIRM_SENSITIVE_TOOLTIP'
		},
		{
			key: 'confirmation_mode',
			label: 'SETTINGS$CONFIRMATION_MODE',
			hint: 'SETTINGS$CONFIRMATION_MODE_TOOLTIP'
		},
		{
			key: 'isolate_commands',
			label: 'SETTINGS$ISOLATE_COMMANDS',
			hint: 'SETTINGS$ISOLATE_COMMANDS_TOOLTIP'
		}
	];

	let loading = $state(true);
	let values = $state<Record<ToggleKey, boolean>>({
		confirm_sensitive_actions: true,
		confirmation_mode: false,
		isolate_commands: false
	});
	let docker = $state<'ready' | 'stopped' | 'missing'>('missing');
	// The app does not need Docker: without it, this option is not shown. It
	// stays visible when it is on, so that it can always be turned off.
	const shownToggles = $derived(
		TOGGLES.filter(({ key }) => key !== 'isolate_commands' || values.isolate_commands || docker !== 'missing')
	);
	let alwaysAllowed = $state<string[]>([]);

	onMount(async () => {
		try {
			const settings = await getSettings();
			// The Node backend stores settings as text, so a boolean can come
			// back as the string "true"/"false" -- check both forms.
			const isOn = (raw: unknown) => raw === true || raw === 'true';
			values = {
				confirm_sensitive_actions: isOn(settings.confirm_sensitive_actions ?? true),
				confirmation_mode: isOn(settings.confirmation_mode),
				isolate_commands: isOn(settings.isolate_commands)
			};
			void checkDocker();
			try {
				alwaysAllowed = JSON.parse(settings.always_allowed_tools ?? '[]');
			} catch {
				alwaysAllowed = [];
			}
		} finally {
			loading = false;
		}
	});

	async function save(change: Parameters<typeof saveSettings>[0], undo: () => void) {
		try {
			await saveSettings(change);
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch {
			undo();
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}

	async function checkDocker() {
		docker = await getDockerState().then(
			({ state }) => state,
			() => docker
		);
	}

	function handleToggle(key: ToggleKey, value: boolean) {
		if (key === 'isolate_commands' && value) void checkDocker();
		const previous = values[key];
		values[key] = value;
		return save({ [key]: value }, () => (values[key] = previous));
	}

	function removeAlwaysAllowed(tool: string) {
		const previous = alwaysAllowed;
		alwaysAllowed = alwaysAllowed.filter((name) => name !== tool);
		return save({ always_allowed_tools: JSON.stringify(alwaysAllowed) }, () => (alwaysAllowed = previous));
	}
</script>

<div class="mx-auto flex h-full max-w-xl flex-col gap-4 p-8">
	{#if !loading}
		<h1 class="mb-2 text-xl font-semibold">{$_('SETTINGS$NAV_VERIFICATION')}</h1>
		{#each shownToggles as toggle (toggle.key)}
			<div
				class="flex items-center justify-between rounded-xl border p-4"
				style="border-color: var(--color-border); background-color: var(--color-card);"
			>
				<div class="flex flex-col gap-1 pr-4">
					<span class="text-sm font-medium">{$_(toggle.label)}</span>
					<span class="text-xs" style="color: var(--color-muted-foreground);">{$_(toggle.hint)}</span>
					{#if toggle.key === 'isolate_commands' && values.isolate_commands && docker !== 'ready'}
						<span class="text-xs font-medium" role="status">{$_('SETTINGS$ISOLATE_COMMANDS_NO_DOCKER')}</span>
					{/if}
				</div>
				<Switch
					checked={values[toggle.key]}
					onchange={(value: boolean) => handleToggle(toggle.key, value)}
					label={$_(toggle.label)}
				/>
			</div>
		{/each}
		{#if alwaysAllowed.length > 0}
			<div
				class="flex flex-col gap-2 rounded-xl border p-4"
				style="border-color: var(--color-border); background-color: var(--color-card);"
			>
				<span class="text-sm font-medium">{$_('SETTINGS$ALWAYS_ALLOWED')}</span>
				{#each alwaysAllowed as tool (tool)}
					<div class="flex items-center justify-between gap-2 text-xs">
						<span class="min-w-0 font-mono break-words">{tool}</span>
						<button
							type="button"
							onclick={() => removeAlwaysAllowed(tool)}
							class="interactive-surface rounded-lg border px-3 py-1.5 font-medium"
							style="border-color: var(--color-border); color: var(--color-foreground);"
						>
							{$_('SETTINGS$ALWAYS_ALLOWED_REMOVE')}
						</button>
					</div>
				{/each}
			</div>
		{/if}
	{/if}
</div>
