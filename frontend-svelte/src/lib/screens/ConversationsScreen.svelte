<script lang="ts">
	import { onMount } from 'svelte';
	import { _, locale } from 'svelte-i18n';
	import Icon from '$lib/components/Icon.svelte';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import {
		createConversation,
		searchConversations,
		deleteConversation,
		updateConversationTitle,
		type Conversation
	} from '$lib/api/conversation';
	import { displayErrorToast } from '$lib/toast.svelte';
	import { confirmDialog } from '$lib/confirm.svelte';
	import { listCache } from '$lib/session-cache';
	import { openConversation } from '$lib/nav.svelte';

	function autofocus(el: HTMLInputElement) {
		el.focus();
	}

	let creating = $state(false);
	let conversations = $state<Conversation[]>([]);
	let loadingList = $state(true);

	let editingId = $state<string | null>(null);
	let editingTitle = $state('');
	let savingTitle = $state(false);

	async function refresh() {
		const items = await searchConversations(20);
		conversations = items;
		listCache.conversations = items;
	}

	onMount(async () => {
		// Paint the list already in RAM in the same frame (zero visible wait on
		// revisits), then reconcile with the backend in the background. RAM
		// only -- nothing is written to disk.
		if (listCache.conversations) {
			conversations = listCache.conversations;
			loadingList = false;
		}
		try {
			await refresh();
		} finally {
			loadingList = false;
		}
	});

	// No prompt box here -- explicit correction: writing a message before the
	// conversation (and its model/mode/orchestration, all chosen from the
	// conversation screen's own header) exists doesn't make sense, so this
	// button's only job is to create a blank conversation and open it; the
	// first real message is typed there, once there's something to send it
	// to. Voice dictation lives in that screen's message box instead, not
	// here, for the same reason.
	async function start() {
		if (creating) return;
		creating = true;
		try {
			// Creation is a single DB insert on the Node backend (~20ms
			// measured) -- no sandbox to provision, no polling needed at all.
			const conversation = await createConversation();
			openConversation(conversation.id);
		} finally {
			creating = false;
		}
	}

	function startEdit(e: Event, conv: Conversation) {
		e.preventDefault();
		e.stopPropagation();
		editingId = conv.id;
		editingTitle = conv.title || '';
	}

	async function commitEdit(e: Event, id: string) {
		e.preventDefault();
		e.stopPropagation();
		const title = editingTitle.trim();
		if (!title) {
			editingId = null;
			return;
		}
		savingTitle = true;
		try {
			await updateConversationTitle(id, title);
			conversations = conversations.map((c) => (c.id === id ? { ...c, title } : c));
			listCache.conversations = conversations;
			editingId = null;
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			savingTitle = false;
		}
	}

	function cancelEdit(e: Event) {
		e.preventDefault();
		e.stopPropagation();
		editingId = null;
	}

	async function handleDelete(e: Event, conv: Conversation) {
		e.preventDefault();
		e.stopPropagation();
		if (!(await confirmDialog($_('ACTION$CONFIRM_DELETE')))) return;
		try {
			await deleteConversation(conv.id);
			conversations = conversations.filter((c) => c.id !== conv.id);
			listCache.conversations = conversations;
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}

	// Intl.RelativeTimeFormat localizes automatically from the current locale.
	function relativeTime(iso: string): string {
		if (!iso) return '';
		const date = new Date(iso);
		if (isNaN(date.getTime())) return '';

		const rtf = new Intl.RelativeTimeFormat($locale ?? 'fr', { numeric: 'auto' });
		const today = new Date();

		if (date.toDateString() === today.toDateString()) {
			const str = rtf.format(0, 'day');
			return str.charAt(0).toUpperCase() + str.slice(1);
		}

		const yesterday = new Date(today);
		yesterday.setDate(yesterday.getDate() - 1);
		if (date.toDateString() === yesterday.toDateString()) {
			const str = rtf.format(-1, 'day');
			return str.charAt(0).toUpperCase() + str.slice(1);
		}

		const diffMs = date.getTime() - today.getTime();
		const diffDays = Math.round(diffMs / (1000 * 3600 * 24));
		return rtf.format(diffDays, 'day');
	}
</script>

<!-- The "new conversation" block stays put; only the recent-conversations
     list below scrolls (its own scrollbar), never the whole page. -->
<div class="mx-auto flex h-full max-w-2xl flex-col gap-8 p-8">
	<div class="flex items-center justify-between gap-3">
		<h1 class="text-xl font-semibold">{$_('COMMON$NEW_CONVERSATION')}</h1>
		<button
			type="button"
			disabled={creating}
			onclick={start}
			class="interactive-primary flex shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
		>
			<Icon name="chat" size={16} />
			{creating ? $_('APP$CONVERSATIONS_STARTING') : $_('APP$CONVERSATIONS_START')}
		</button>
	</div>

	<div class="flex min-h-0 flex-1 flex-col gap-3">
		<h2 class="text-sm font-medium" style="color: var(--color-muted-foreground);">
			{$_('APP$CONVERSATIONS_RECENT')}
		</h2>
		{#if loadingList}
			<p class="text-sm" style="color: var(--color-muted-foreground);">{$_('APP$LOADING')}</p>
		{:else if conversations.length === 0}
			<p class="text-sm" style="color: var(--color-muted-foreground);">
				{$_('APP$CONVERSATIONS_EMPTY')}
			</p>
		{:else}
			<div class="flex min-h-0 flex-col gap-1 overflow-y-auto pr-1">
				{#each conversations as conv (conv.id)}
					{#if editingId === conv.id}
						<div
							class="flex items-center gap-2 rounded-xl border px-3 py-2"
							style="border-background-color: var(--color-card);"
						>
							<input
								type="text"
								bind:value={editingTitle}
								use:autofocus
								class="min-w-0 flex-1 border-0 bg-transparent text-sm outline-none"
								onkeydown={(e) => {
									if (e.key === 'Enter') commitEdit(e, conv.id);
									if (e.key === 'Escape') cancelEdit(e);
								}}
							/>
							<button
								type="button"
								disabled={savingTitle}
								onclick={(e) => commitEdit(e, conv.id)}
								class="interactive-surface rounded-md p-1.5"
								style=""
								aria-label={$_('BUTTON$CONFIRM')}
							>
								<Icon name="check" size={14} />
							</button>
							<button
								type="button"
								onclick={cancelEdit}
								class="interactive-surface rounded-md p-1.5"
								style="color: var(--color-muted-foreground);"
								aria-label={$_('SETTINGS_FORM$CANCEL_LABEL')}
							>
								<Icon name="x" size={14} />
							</button>
						</div>
					{:else}
						<div
							role="button"
							tabindex="0"
							onclick={() => openConversation(conv.id)}
							onkeydown={(e) => {
								if (e.key === 'Enter' || e.key === ' ') {
									e.preventDefault();
									openConversation(conv.id);
								}
							}}
							class="interactive-surface group flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left"
						>
							<span class="min-w-0 truncate text-sm">{conv.title || $_('APP$CONVERSATIONS_UNTITLED')}</span>
							<span class="flex shrink-0 items-center gap-1">
								<span class="text-xs" style="color: var(--color-muted-foreground);">
									{relativeTime(conv.updated_at || conv.created_at)}
								</span>
								<button
									type="button"
									onclick={(e) => startEdit(e, conv)}
									class="interactive-surface rounded-md p-1.5 opacity-0 group-hover:opacity-100"
									style="color: var(--color-muted-foreground);"
									aria-label={$_('BUTTON$RENAME')}
									use:tooltip={$_('BUTTON$RENAME')}
								>
									<Icon name="pencil" size={13} />
								</button>
								<button
									type="button"
									onclick={(e) => handleDelete(e, conv)}
									class="interactive-surface rounded-md p-1.5 opacity-0 group-hover:opacity-100"
									style="color: var(--color-destructive);"
									aria-label={$_('BUTTON$DELETE')}
									use:tooltip={$_('BUTTON$DELETE')}
								>
									<Icon name="trash" size={13} />
								</button>
							</span>
						</div>
					{/if}
				{/each}
			</div>
		{/if}
	</div>
</div>
