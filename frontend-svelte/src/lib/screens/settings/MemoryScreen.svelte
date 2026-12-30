<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { onMount } from 'svelte';
	import { getMemoryEntries, addMemoryEntry, updateMemoryEntry, deleteMemoryEntry, type MemoryEntry, type MemoryKind } from '$lib/api/memory';
	import { displayErrorToast, displaySuccessToast } from '$lib/toast.svelte';
	import { ApiError } from '$lib/api/client';
	import Icon from '$lib/components/Icon.svelte';

	let loading = $state(true);
	let entries = $state<MemoryEntry[]>([]);

	let showCreateForm = $state(false);
	let creating = $state(false);
	let kind = $state<MemoryKind>('user');
	let content = $state('');

	let editingId = $state<number | null>(null);
	let editContent = $state('');
	let updating = $state(false);

	const userEntries = $derived(entries.filter((e) => e.kind === 'user'));
	const projectEntries = $derived(entries.filter((e) => e.kind === 'project'));

	async function refresh() {
		entries = await getMemoryEntries();
	}

	onMount(async () => {
		try {
			await refresh();
		} finally {
			loading = false;
		}
	});

	async function handleCreate() {
		const trimmed = content.trim();
		if (!trimmed) return;
		creating = true;
		try {
			await addMemoryEntry(kind, trimmed);
			content = '';
			showCreateForm = false;
			await refresh();
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch (e) {
			displayErrorToast(e instanceof ApiError ? e.message : $_('ERROR$GENERIC'));
		} finally {
			creating = false;
		}
	}

	function startEdit(entry: MemoryEntry) {
		editingId = entry.id;
		editContent = entry.content;
	}

	async function handleUpdate(id: number) {
		const trimmed = editContent.trim();
		if (!trimmed) return;
		updating = true;
		try {
			await updateMemoryEntry(id, trimmed);
			editingId = null;
			await refresh();
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch (e) {
			displayErrorToast(e instanceof ApiError ? e.message : $_('ERROR$GENERIC'));
		} finally {
			updating = false;
		}
	}

	async function handleDelete(id: number) {
		try {
			await deleteMemoryEntry(id);
			await refresh();
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}
</script>

{#snippet entryList(list: MemoryEntry[])}
	<div class="flex flex-col gap-2">
		{#each list as entry (entry.id)}
			{#if editingId === entry.id}
				<div
					class="flex flex-col gap-3 rounded-xl border p-4"
					style="border-color: var(--color-border); background-color: var(--color-card);"
				>
					<textarea
						bind:value={editContent}
						rows="3"
						aria-label={$_('BUTTON$EDIT')}
						class="resize-none rounded-md border px-2 py-1.5 text-sm outline-none"
						style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
					></textarea>
					<div class="flex justify-end gap-2">
						<button
							type="button"
							disabled={updating}
							onclick={() => (editingId = null)}
							class="interactive-surface rounded-lg border px-3 py-1.5 text-sm disabled:opacity-50"
							style="border-color: var(--color-border);"
						>
							{$_('SETTINGS_FORM$CANCEL_LABEL')}
						</button>
						<button
							type="button"
							disabled={updating || !editContent.trim()}
							onclick={() => handleUpdate(entry.id)}
							class="interactive-primary rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
						>
							{updating ? $_('SETTINGS$SAVING') : $_('BUTTON$SAVE')}
						</button>
					</div>
				</div>
			{:else}
				<div
					class="flex items-center justify-between gap-3 rounded-xl border p-4"
					style="border-color: var(--color-border); background-color: var(--color-card);"
				>
					<span class="text-sm">{entry.content}</span>
					<div class="flex shrink-0 items-center gap-1">
						<button
							type="button"
							disabled={updating}
							onclick={() => startEdit(entry)}
							class="interactive-surface rounded-md p-1.5 disabled:opacity-50"
							aria-label={$_('BUTTON$EDIT')}
						>
							<Icon name="pencil" size={14} />
						</button>
						<button
							type="button"
							onclick={() => handleDelete(entry.id)}
							class="interactive-surface rounded-md p-1.5"
							style="color: var(--color-destructive);"
							aria-label={$_('BUTTON$DELETE')}
						>
							<Icon name="trash" size={14} />
						</button>
					</div>
				</div>
			{/if}
		{/each}
	</div>
{/snippet}

<div class="mx-auto flex h-full max-w-2xl flex-col gap-6 p-8">
	<div class="flex items-center justify-between">
		<div>
			<h1 class="text-xl font-semibold">{$_('SETTINGS$MEMORY_TITLE')}</h1>
			<p class="mt-1 text-sm" style="color: var(--color-muted-foreground);">
				{$_('SETTINGS$MEMORY_DESCRIPTION')}
			</p>
		</div>
		<button
			type="button"
			onclick={() => (showCreateForm = !showCreateForm)}
			class="interactive-surface flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm"
			style="border-color: var(--color-border);"
		>
			<Icon name="plus" size={14} />
			{$_('MEMORY$ADD_ENTRY')}
		</button>
	</div>

	{#if showCreateForm}
		<div
			class="flex flex-col gap-3 rounded-xl border p-4"
			style="border-color: var(--color-border); background-color: var(--color-card);"
		>
			<div class="flex gap-2">
				<button
					type="button"
					onclick={() => (kind = 'user')}
					class="interactive-surface flex-1 rounded-md border px-3 py-1.5 text-sm"
					style={kind === 'user'
						? 'border-color: var(--color-primary); background-color: var(--color-active-bg); color: var(--color-active-text); '
						: 'border-color: var(--color-border);'}
				>
					{$_('MEMORY$KIND_USER')}
				</button>
				<button
					type="button"
					onclick={() => (kind = 'project')}
					class="interactive-surface flex-1 rounded-md border px-3 py-1.5 text-sm"
					style={kind === 'project'
						? 'border-color: var(--color-primary); background-color: var(--color-active-bg); color: var(--color-active-text); '
						: 'border-color: var(--color-border);'}
				>
					{$_('MEMORY$KIND_PROJECT')}
				</button>
			</div>
			<textarea
				bind:value={content}
				rows="3"
				placeholder={$_('MEMORY$CONTENT_PLACEHOLDER')}
				class="resize-none rounded-md border px-2 py-1.5 text-sm outline-none"
				style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
			></textarea>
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
					disabled={creating || !content.trim()}
					onclick={handleCreate}
					class="interactive-primary rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
				>
					{creating ? $_('SETTINGS$SAVING') : $_('BUTTON$CREATE')}
				</button>
			</div>
		</div>
	{/if}

	{#if !loading}
		{#if entries.length === 0}
			<p class="text-sm" style="color: var(--color-muted-foreground);">
				{$_('SETTINGS$MEMORY_NO_ENTRIES')}
			</p>
		{:else}
			<div class="flex flex-col gap-2">
				<h2 class="text-sm font-medium" style="color: var(--color-muted-foreground);">{$_('MEMORY$KIND_USER')}</h2>
				{#if userEntries.length > 0}
					{@render entryList(userEntries)}
				{:else}
					<p class="text-xs" style="color: var(--color-muted-foreground);">{$_('SETTINGS$MEMORY_NO_ENTRIES')}</p>
				{/if}
			</div>
			<div class="flex flex-col gap-2">
				<h2 class="text-sm font-medium" style="color: var(--color-muted-foreground);">{$_('MEMORY$KIND_PROJECT')}</h2>
				{#if projectEntries.length > 0}
					{@render entryList(projectEntries)}
				{:else}
					<p class="text-xs" style="color: var(--color-muted-foreground);">{$_('SETTINGS$MEMORY_NO_ENTRIES')}</p>
				{/if}
			</div>
		{/if}
	{/if}
</div>
