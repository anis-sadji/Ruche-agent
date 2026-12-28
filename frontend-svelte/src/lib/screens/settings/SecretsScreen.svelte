<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { onMount } from 'svelte';
	import { getSecrets, saveSecret, deleteSecret, type SecretInfo } from '$lib/api/secrets';
	import { displayErrorToast, displaySuccessToast } from '$lib/toast.svelte';
	import Icon from '$lib/components/Icon.svelte';

	let loading = $state(true);
	let secrets = $state<SecretInfo[]>([]);

	let showCreateForm = $state(false);
	let creating = $state(false);
	let name = $state('');
	let value = $state('');
	let description = $state('');

	async function refresh() {
		secrets = await getSecrets();
	}

	onMount(async () => {
		try {
			await refresh();
		} finally {
			loading = false;
		}
	});

	async function handleCreate() {
		const trimmedName = name.trim();
		const trimmedValue = value.trim();
		if (!trimmedName || !trimmedValue) return;
		creating = true;
		try {
			await saveSecret({ name: trimmedName, value: trimmedValue, description: description.trim() || undefined });
			name = '';
			value = '';
			description = '';
			showCreateForm = false;
			await refresh();
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			creating = false;
		}
	}

	async function handleDelete(secretName: string) {
		try {
			await deleteSecret(secretName);
			await refresh();
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}
</script>

<div class="mx-auto flex h-full max-w-2xl flex-col gap-6 p-8">
	<div class="flex items-center justify-between">
		<div>
			<h1 class="text-xl font-semibold">{$_('SETTINGS$SECRETS_TITLE')}</h1>
			<p class="mt-1 text-sm" style="color: var(--color-muted-foreground);">
				{$_('SETTINGS$SECRETS_DESCRIPTION')}
			</p>
		</div>
		<button
			type="button"
			onclick={() => (showCreateForm = !showCreateForm)}
			class="interactive-surface flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm"
			style="border-color: var(--color-border);"
		>
			<Icon name="plus" size={14} />
			{$_('SECRETS$ADD_SECRET')}
		</button>
	</div>

	{#if showCreateForm}
		<div
			class="flex flex-col gap-3 rounded-xl border p-4"
			style="border-color: var(--color-border); background-color: var(--color-card);"
		>
			<input
				type="text"
				bind:value={name}
				placeholder={$_('SECRETS$NAME_PLACEHOLDER')}
				class="rounded-md border px-2 py-1.5 text-sm outline-none"
				style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
			/>
			<input
				type="password"
				bind:value
				placeholder={$_('SECRETS$VALUE_PLACEHOLDER')}
				class="rounded-md border px-2 py-1.5 text-sm outline-none"
				style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
			/>
			<input
				type="text"
				bind:value={description}
				placeholder={$_('SECRETS$DESCRIPTION_PLACEHOLDER')}
				class="rounded-md border px-2 py-1.5 text-sm outline-none"
				style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
			/>
			<div class="flex justify-end gap-2">
				<button
					type="button"
					onclick={() => (showCreateForm = false)}
					class="interactive-surface rounded-lg border px-3 py-1.5 text-sm"
					style="border-color: var(--color-border);"
				>
					{$_('SETTINGS_FORM$CANCEL_LABEL')}
				</button>
				<button
					type="button"
					disabled={creating || !name.trim() || !value.trim()}
					onclick={handleCreate}
					class="interactive-primary rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
				>
					{creating ? $_('SETTINGS$SAVING') : $_('BUTTON$CREATE')}
				</button>
			</div>
		</div>
	{/if}

	{#if !loading}
		{#if secrets.length === 0}
			<p class="text-sm" style="color: var(--color-muted-foreground);">
				{$_('SETTINGS$SECRETS_NO_SECRETS')}
			</p>
		{:else}
			<div class="flex flex-col gap-2">
				{#each secrets as secret (secret.name)}
					<div
						class="flex items-center justify-between gap-3 rounded-xl border p-4"
						style="border-color: var(--color-border); background-color: var(--color-card);"
					>
						<div class="flex flex-col gap-1">
							<span class="font-mono text-sm font-medium">{secret.name}</span>
							{#if secret.description}
								<span class="text-xs" style="color: var(--color-muted-foreground);"
									>{secret.description}</span
								>
							{/if}
						</div>
						<button
							type="button"
							onclick={() => handleDelete(secret.name)}
							class="interactive-surface rounded-md p-1.5"
							style="color: var(--color-destructive);"
							aria-label={$_('BUTTON$DELETE')}
						>
							<Icon name="trash" size={14} />
						</button>
					</div>
				{/each}
			</div>
		{/if}
	{/if}
</div>
