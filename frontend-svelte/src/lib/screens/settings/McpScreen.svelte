<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { get } from 'svelte/store';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import { onMount } from 'svelte';
	import {
		getMcpServers,
		toggleMcpServer,
		addCustomMcpServer,
		updateMcpServer,
		deleteCustomMcpServer,
		importMcpbFile,
		testMcpServerConnection,
		type McpServer
	} from '$lib/api/mcp';
	import { getSecrets, saveSecret } from '$lib/api/secrets';
	import { displayErrorToast, displaySuccessToast } from '$lib/toast.svelte';
	import { confirmDialog } from '$lib/confirm.svelte';
	import { ApiError } from '$lib/api/client';
	import Switch from '$lib/components/Switch.svelte';
	import Icon from '$lib/components/Icon.svelte';

	// A catalog server (see backend-node/mcp/marketplace.ts) is bundled and
	// pre-verified. It can still be edited (command/args/description/
	// required secrets) -- its identity (`catalog_key`, and every bit of
	// special wiring keyed on that) never changes, only how it launches.
	// Deleting stays custom-only: a deleted catalog row just reappears on
	// the next restart (backend-node/db.ts re-seeds any missing catalog
	// entry), so disabling it is the real, persistent way to turn one off.
	type Entry = McpServer & { toggling: boolean };

	let loading = $state(true);
	let entries = $state<Entry[]>([]);
	let query = $state('');

	const filteredEntries = $derived(
		query.trim() ? entries.filter((e) => e.name.toLowerCase().includes(query.trim().toLowerCase())) : entries
	);

	async function refresh() {
		entries = (await getMcpServers()).map((s) => ({ ...s, toggling: false }));
	}

	// Names only, never values (see backend-node/secrets/routes.ts -- a
	// secret's real value never round-trips to the client once saved). Just
	// enough to tell, per required secret on an MCP entry, whether it's
	// already configured somewhere in Settings > Secrets or not, without
	// the person ever having to open that screen themselves to check.
	let configuredSecretNames = $state<Set<string>>(new Set());
	async function refreshSecretNames() {
		configuredSecretNames = new Set((await getSecrets()).map((s) => s.name));
	}
	function missingSecrets(entry: McpServer): string[] {
		return entry.requiredSecrets.filter((s) => !configuredSecretNames.has(s));
	}

	onMount(async () => {
		try {
			await Promise.all([refresh(), refreshSecretNames()]);
		} finally {
			loading = false;
		}
	});

	// Turning an entry on when it's still missing a required secret would
	// just fail silently later (mcp.ts skips connecting rather than paying a
	// guaranteed-to-fail timeout -- see agent/mcp.ts) -- explicit request:
	// don't let that happen quietly, unfold the row instead so the person
	// can fill in exactly what's missing right there, then it enables for
	// real once that's done (see handleSaveSecretsAndEnable below).
	async function handleToggle(entry: Entry) {
		const next = !entry.enabled;
		if (next && missingSecrets(entry).length > 0) {
			if (expandedName !== entry.name) toggleExpand(entry);
			return;
		}
		entries = entries.map((e) => (e.name === entry.name ? { ...e, enabled: next, toggling: true } : e));
		try {
			await toggleMcpServer(entry.name, next);
		} catch {
			entries = entries.map((e) => (e.name === entry.name ? { ...e, enabled: !next } : e));
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			entries = entries.map((e) => (e.name === entry.name ? { ...e, toggling: false } : e));
		}
	}

	let pendingSecretValues = $state<Record<string, string>>({});
	let savingSecrets = $state(false);

	async function handleSaveSecretsAndEnable(entry: Entry) {
		const missing = missingSecrets(entry);
		if (missing.some((name) => !(pendingSecretValues[name] ?? '').trim())) return;
		savingSecrets = true;
		try {
			for (const name of missing) {
				await saveSecret({ name, value: pendingSecretValues[name].trim() });
			}
			pendingSecretValues = {};
			await refreshSecretNames();
			if (!entry.enabled) {
				entries = entries.map((e) => (e.name === entry.name ? { ...e, toggling: true } : e));
				await toggleMcpServer(entry.name, true);
				entries = entries.map((e) => (e.name === entry.name ? { ...e, enabled: true, toggling: false } : e));
			}
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			savingSecrets = false;
		}
	}

	// A real, one-off spawn-and-list-tools check -- explicit request: saving a
	// secret and toggling a server on gave no feedback about whether it
	// actually works, only discoverable later, mid-conversation, if it
	// silently never connects. Keyed by entry name (not a single shared
	// value) so a result stays visible if the person collapses and
	// re-expands a different row and comes back, instead of vanishing the
	// moment focus moves elsewhere.
	type TestResult = { status: 'testing' } | { status: 'success'; toolCount: number } | { status: 'error'; message: string };
	let testResults = $state<Record<string, TestResult>>({});

	async function handleTestConnection(entry: McpServer) {
		testResults = { ...testResults, [entry.name]: { status: 'testing' } };
		try {
			const result = await testMcpServerConnection(entry.name);
			testResults = {
				...testResults,
				[entry.name]: result.success ? { status: 'success', toolCount: result.toolCount } : { status: 'error', message: result.error }
			};
		} catch {
			testResults = { ...testResults, [entry.name]: { status: 'error', message: $_('ERROR$GENERIC') } };
		}
	}

	// Clicking a row unfolds it, right where it is, into an editable form --
	// no separate pencil button and no form detached elsewhere on the
	// screen (explicit request). Only ever one entry expanded at a time.
	// null while adding a brand new custom server (that form stays at the
	// top, above the search bar -- there is no existing row to expand for a
	// server that doesn't exist yet).
	let expandedName = $state<string | null>(null);
	let showAddForm = $state(false);
	let formName = $state('');
	let formCommand = $state('');
	let formArgs = $state('');
	let formDescription = $state('');
	let formRequiredSecrets = $state('');
	let saving = $state(false);

	function startAdd() {
		expandedName = null;
		formName = '';
		formCommand = '';
		formArgs = '';
		formDescription = '';
		formRequiredSecrets = '';
		showAddForm = true;
		showAdvanced = false;
	}

	// Explicit request: this app is meant for people who don't code -- the
	// raw command/args (and the raw list of required-secret NAMES, a rare
	// thing to actually need to change) stay tucked behind this toggle by
	// default, so expanding a row shows just the simple, actionable part
	// (description + "paste your key here") unless someone deliberately
	// asks to see the technical plumbing.
	let showAdvanced = $state(false);

	function toggleExpand(entry: McpServer) {
		if (expandedName === entry.name) {
			expandedName = null;
			return;
		}
		showAddForm = false;
		showAdvanced = false;
		expandedName = entry.name;
		formName = entry.name;
		formCommand = entry.command;
		formArgs = entry.args.join('\n');
		// A catalog entry with no custom description override yet still has
		// a real bundled one (shown just above, in the collapsed row) --
		// start the field from that translated text instead of blank, so
		// editing doesn't look like the description vanished.
		formDescription = entry.description || (entry.descriptionKey ? get(_)(entry.descriptionKey) : '');
		formRequiredSecrets = entry.requiredSecrets.join('\n');
		pendingSecretValues = {};
	}

	function closeForms() {
		showAddForm = false;
		expandedName = null;
		showAdvanced = false;
		pendingSecretValues = {};
	}

	function linesToList(text: string): string[] {
		return text
			.split('\n')
			.map((l) => l.trim())
			.filter((l) => l.length > 0);
	}

	async function handleSave() {
		const name = formName.trim();
		const command = formCommand.trim();
		if (!name || !command) return;
		saving = true;
		try {
			const input = {
				name,
				command,
				args: linesToList(formArgs),
				description: formDescription.trim(),
				requiredSecrets: linesToList(formRequiredSecrets)
			};
			if (expandedName) {
				await updateMcpServer(expandedName, input);
				// A previous test result no longer reflects reality once the
				// launch command/args just changed underneath it.
				const { [expandedName]: _discard, ...rest } = testResults;
				testResults = rest;
			} else {
				await addCustomMcpServer(input);
			}
			closeForms();
			await refresh();
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch (e) {
			displayErrorToast(e instanceof ApiError && e.status === 409 ? $_('SETTINGS$MCP_ERROR_NAME_ALREADY_TAKEN') : $_('ERROR$GENERIC'));
		} finally {
			saving = false;
		}
	}

	async function handleDelete(name: string) {
		if (!(await confirmDialog($_('SETTINGS$MCP_CONFIRM_DELETE')))) return;
		try {
			await deleteCustomMcpServer(name);
			await refresh();
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}

	// One-click path: the manifest already knows the launch command (see
	// backend-node/mcp/mcpb-import.ts), so all that's left to ask the person
	// for is whatever secret the bundle itself declares -- expand the new row
	// right away so that's the very next thing they see, same as toggling on
	// an entry still missing one (handleToggle above).
	let importingMcpb = $state(false);
	let isDraggingMcpb = $state(false);

	async function importMcpb(file: File) {
		importingMcpb = true;
		try {
			const result = await importMcpbFile(file);
			await Promise.all([refresh(), refreshSecretNames()]);
			showAddForm = false;
			expandedName = result.name;
			showAdvanced = false;
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch (e) {
			displayErrorToast(e instanceof ApiError ? e.message : $_('ERROR$GENERIC'));
		} finally {
			importingMcpb = false;
		}
	}

	function handleMcpbFileInput(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (file) importMcpb(file);
	}

	function handleMcpbDrop(e: DragEvent) {
		e.preventDefault();
		isDraggingMcpb = false;
		const file = e.dataTransfer?.files?.[0];
		if (file) importMcpb(file);
	}

	let mcpbInputEl = $state<HTMLInputElement | undefined>(undefined);
</script>

{#snippet serverForm()}
	<div class="flex flex-col gap-3 pt-1">
		<input
			type="text"
			bind:value={formName}
			placeholder={$_('SETTINGS$MCP_NAME')}
			class="rounded-md border px-2 py-1.5 text-sm outline-none"
			style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
		/>
		<input
			type="text"
			bind:value={formCommand}
			placeholder={$_('SETTINGS$MCP_COMMAND')}
			class="rounded-md border px-2 py-1.5 text-sm font-mono outline-none"
			style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
		/>
		<div>
			<textarea
				bind:value={formArgs}
				rows="3"
				placeholder={$_('SETTINGS$MCP_COMMAND_ARGUMENTS')}
				class="w-full resize-none rounded-md border px-2 py-1.5 font-mono text-sm outline-none"
				style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
			></textarea>
			<p class="mt-1 text-xs" style="color: var(--color-muted-foreground);">
				{$_('SETTINGS$MCP_COMMAND_ARGUMENTS_HELP')}
			</p>
		</div>
		<textarea
			bind:value={formDescription}
			rows="2"
			placeholder={$_('SETTINGS$MCP_DESCRIPTION_PLACEHOLDER')}
			class="resize-none rounded-md border px-2 py-1.5 text-sm outline-none"
			style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
		></textarea>
		<div>
			<textarea
				bind:value={formRequiredSecrets}
				rows="2"
				placeholder={$_('SETTINGS$MCP_REQUIRED_SECRETS_PLACEHOLDER')}
				class="w-full resize-none rounded-md border px-2 py-1.5 font-mono text-sm outline-none"
				style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
			></textarea>
			<p class="mt-1 text-xs" style="color: var(--color-muted-foreground);">
				{$_('SETTINGS$MCP_REQUIRED_SECRETS_HELP')}
			</p>
		</div>
		<div class="flex justify-end gap-2 pt-1">
			<button
				type="button"
				onclick={closeForms}
				class="interactive-surface rounded-lg border px-3 py-1.5 text-sm"
				style="border-color: var(--color-border);"
			>
				{$_('SETTINGS_FORM$CANCEL_LABEL')}
			</button>
			<button
				type="button"
				disabled={saving || !formName.trim() || !formCommand.trim()}
				onclick={handleSave}
				class="interactive-primary rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
			>
				{saving ? $_('SETTINGS$SAVING') : expandedName ? $_('BUTTON$SAVE') : $_('SETTINGS$MCP_SAVE_SERVER')}
			</button>
		</div>
	</div>
{/snippet}

<div class="mx-auto flex max-w-2xl flex-col gap-6 p-8">
	<div class="flex items-start justify-between gap-3">
		<div>
			<h1 class="text-xl font-semibold">{$_('SETTINGS$NAV_MCP')}</h1>
			<p class="mt-1 text-sm" style="color: var(--color-muted-foreground);">
				{$_('SETTINGS$MCP_DESCRIPTION')}
			</p>
		</div>
		<button
			type="button"
			onclick={() => (showAddForm ? closeForms() : startAdd())}
			class="interactive-surface flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm"
			style="border-color: var(--color-border);"
		>
			<Icon name="plus" size={14} />
			{$_('SETTINGS$MCP_ADD_SERVER')}
		</button>
	</div>

	{#if showAddForm}
		<div class="flex flex-col gap-3 rounded-xl border p-4" style="border-color: var(--color-border); background-color: var(--color-card);">
			<div class="flex items-center justify-between gap-3">
				<p class="text-sm font-medium">{$_('SETTINGS$MCP_ADD_SERVER')}</p>
				<button
					type="button"
					onclick={closeForms}
					class="interactive-surface rounded-md p-1"
					style="color: var(--color-muted-foreground);"
					aria-label={$_('BUTTON$CLOSE')}
				>
					<Icon name="x" size={14} />
				</button>
			</div>
			<div
				role="button"
				tabindex="0"
				onclick={() => mcpbInputEl?.click()}
				onkeydown={(e) => e.key === 'Enter' && mcpbInputEl?.click()}
				ondragover={(e) => {
					e.preventDefault();
					isDraggingMcpb = true;
				}}
				ondragleave={() => (isDraggingMcpb = false)}
				ondrop={handleMcpbDrop}
				class="flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border-2 border-dashed px-4 py-6 text-center"
				style="border-color: {isDraggingMcpb ? 'var(--color-primary)' : 'var(--color-border)'}; opacity: {importingMcpb ? 0.6 : 1};"
			>
				<Icon name="upload" size={20} />
				<p class="text-sm font-medium">{importingMcpb ? $_('SETTINGS$MCP_IMPORTING') : $_('SETTINGS$MCP_IMPORT_MCPB')}</p>
				<p class="text-xs" style="color: var(--color-muted-foreground);">{$_('SETTINGS$MCP_IMPORT_MCPB_HINT')}</p>
				<input bind:this={mcpbInputEl} type="file" accept=".mcpb" class="hidden" disabled={importingMcpb} onchange={handleMcpbFileInput} />
			</div>
			<button
				type="button"
				onclick={() => (showAdvanced = !showAdvanced)}
				class="flex items-center gap-1 self-start text-xs"
				style="color: var(--color-muted-foreground);"
			>
				<Icon name="chevron-down" size={12} class={showAdvanced ? 'rotate-180' : ''} />
				{$_('SETTINGS$MCP_MANUAL_CONFIG_TOGGLE')}
			</button>
			{#if showAdvanced}
				{@render serverForm()}
			{/if}
		</div>
	{/if}

	<input
		type="text"
		bind:value={query}
		placeholder={$_('SETTINGS$MCP_MARKETPLACE_SEARCH_PLACEHOLDER')}
		class="rounded-md border px-2 py-1.5 text-sm outline-none"
		style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
	/>

	{#if !loading}
		<div class="flex flex-col gap-2">
			{#each filteredEntries as entry (entry.name)}
				<div
					class="overflow-hidden rounded-xl border"
					style="border-color: var(--color-border); background-color: var(--color-card); opacity: {entry.enabled ? 1 : 0.6};"
				>
					<div class="flex items-start justify-between gap-3 p-3">
						<button
							type="button"
							onclick={() => toggleExpand(entry)}
							class="flex min-w-0 flex-1 flex-col items-start gap-1.5 border-0 bg-transparent text-left"
						>
							<div class="flex flex-wrap items-center gap-2">
								<span class="text-sm font-medium">{entry.name}</span>
								{#if entry.source === 'custom'}
									<span
										class="rounded-full px-2 py-0.5 text-xs"
										style="background-color: var(--color-active-bg); color: var(--color-active-text);"
									>
										{$_('SETTINGS$MCP_CUSTOM_BADGE')}
									</span>
								{/if}
							</div>
							{#if entry.description}
								<p
									class="w-full truncate text-xs"
									style="color: var(--color-muted-foreground);"
									use:tooltip={entry.description}
								>
									{entry.description}
								</p>
							{:else if entry.descriptionKey}
								<p
									class="w-full truncate text-xs"
									style="color: var(--color-muted-foreground);"
									use:tooltip={$_(entry.descriptionKey)}
								>
									{$_(entry.descriptionKey)}
								</p>
							{/if}
						</button>
						<div class="flex shrink-0 items-center gap-2">
							{#if entry.source === 'custom'}
								<button
									type="button"
									onclick={() => handleDelete(entry.name)}
									class="interactive-surface rounded-md p-1.5"
									style="color: var(--color-destructive);"
									aria-label={$_('BUTTON$DELETE')}
								>
									<Icon name="trash" size={14} />
								</button>
							{/if}
							<Switch checked={entry.enabled} disabled={entry.toggling} onchange={() => handleToggle(entry)} label={entry.name} />
						</div>
					</div>
					{#if expandedName === entry.name}
						<div class="flex flex-col gap-3 border-t px-3 pb-3 pt-3" style="border-color: var(--color-border);">
							{#if entry.requiredSecrets.length > 0}
								<div class="flex flex-col gap-3">
									<p class="text-xs font-medium" style="color: var(--color-muted-foreground);">
										{$_('SETTINGS$MCP_SECRETS_NEEDED')}
									</p>
									{#each entry.requiredSecrets as secretName (secretName)}
										{@const configured = configuredSecretNames.has(secretName)}
										{@const help = entry.secretHelp?.[secretName]}
										<div class="flex flex-col gap-1.5">
											<div class="flex items-center gap-1.5">
												<Icon name="key" size={12} />
												<span class="font-mono text-xs">{secretName}</span>
												{#if configured}
													<span
														class="rounded-full px-2 py-0.5 text-xs font-medium"
														style="background-color: var(--color-active-bg); color: var(--color-active-text);"
													>
														{$_('SETTINGS$MCP_SECRET_CONFIGURED')}
													</span>
												{/if}
											</div>
											{#if !configured}
												<input
													type="password"
													bind:value={pendingSecretValues[secretName]}
													placeholder={$_('SETTINGS$MCP_SECRET_VALUE_PLACEHOLDER')}
													class="w-full rounded-md border px-2 py-1.5 text-sm outline-none"
													style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
												/>
												{#if help?.hintKey}
													<p class="text-xs" style="color: var(--color-muted-foreground);">{$_(help.hintKey)}</p>
												{/if}
												{#if help?.url}
													<a
														href={help.url}
														target="_blank"
														rel="noopener noreferrer"
														class="self-start text-xs underline"
														style="color: var(--color-primary);"
													>
														{$_('SETTINGS$MCP_SECRET_HELP_LINK')} →
													</a>
												{/if}
											{/if}
										</div>
									{/each}
									{#if missingSecrets(entry).length > 0}
										<button
											type="button"
											disabled={savingSecrets || missingSecrets(entry).some((n) => !(pendingSecretValues[n] ?? '').trim())}
											onclick={() => handleSaveSecretsAndEnable(entry)}
											class="interactive-primary self-start rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
										>
											{savingSecrets ? $_('SETTINGS$SAVING') : $_('SETTINGS$MCP_SAVE_AND_ENABLE')}
										</button>
									{/if}
								</div>
							{#if missingSecrets(entry).length === 0}
								{@const testResult = testResults[entry.name]}
								<div class="flex flex-col gap-1.5">
									<button
										type="button"
										disabled={testResult?.status === 'testing'}
										onclick={() => handleTestConnection(entry)}
										class="interactive-surface self-start rounded-lg border px-3 py-1.5 text-xs"
										style="border-color: var(--color-border);"
									>
										{testResult?.status === 'testing' ? $_('SETTINGS$MCP_TESTING_CONNECTION') : $_('SETTINGS$MCP_TEST_CONNECTION')}
									</button>
									{#if testResult?.status === 'success'}
										<p class="flex items-center gap-1 text-xs" style="color: var(--color-active-text);">
											<Icon name="check" size={12} />
											{$_('SETTINGS$MCP_TEST_SUCCESS')} — {testResult.toolCount} {$_('SETTINGS$MCP_TEST_TOOLS_FOUND')}
										</p>
									{:else if testResult?.status === 'error'}
										<p class="flex items-start gap-1 text-xs" style="color: var(--color-destructive);">
											<Icon name="alert" size={12} />
											<span>{testResult.message}</span>
										</p>
									{/if}
								</div>
							{/if}
							{/if}
							<button
								type="button"
								onclick={() => (showAdvanced = !showAdvanced)}
								class="flex items-center gap-1 self-start text-xs"
								style="color: var(--color-muted-foreground);"
							>
								<Icon name="chevron-down" size={12} class={showAdvanced ? 'rotate-180' : ''} />
								{$_('SETTINGS$MCP_ADVANCED_OPTIONS')}
							</button>
							{#if showAdvanced}
								{@render serverForm()}
							{/if}
						</div>
					{/if}
				</div>
			{/each}
			{#if filteredEntries.length === 0}
				<p class="text-sm" style="color: var(--color-muted-foreground);">
					{$_('SETTINGS$MCP_MARKETPLACE_EMPTY')}
				</p>
			{/if}
		</div>
	{/if}
</div>
