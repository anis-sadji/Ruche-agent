<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';
	import { onMount } from 'svelte';
	import { getSkills, createSkill, deleteSkill, toggleSkill, type Skill } from '$lib/api/skills';
	import { getSettings, saveSettings, type MarketplaceRegistration } from '$lib/api/settings';
	import { displayErrorToast, displaySuccessToast } from '$lib/toast.svelte';
	import Switch from '$lib/components/Switch.svelte';
	import Icon from '$lib/components/Icon.svelte';

	let loading = $state(true);
	let skills = $state<Skill[]>([]);
	let marketplaces = $state<MarketplaceRegistration[]>([]);
	let inheritedMarketplaces = $state<MarketplaceRegistration[]>([]);
	let savingMarketplaces = $state(false);

	let showAddForm = $state(false);
	let newName = $state('');
	let newSource = $state('');
	let newAutoLoad = $state(true);

	// Expand-to-view state for a skill's full content (already inline in the
	// list response -- no separate detail fetch needed), plus the
	// "create from a single file, no git needed" form.
	let expandedSkill = $state<string | null>(null);
	let showCreateSkillForm = $state(false);
	let creatingSkill = $state(false);
	let skillName = $state('');
	let skillContent = $state('');
	// null while creating a new skill; the skill's own name while editing an
	// existing one -- the backend's skills route already does an
	// INSERT OR REPLACE keyed on name (see skills/routes.ts), so "edit" is
	// just "create again with the same name". The name field is locked
	// during edit specifically because of that: changing it wouldn't rename
	// anything, it would silently create a second, different skill and
	// leave the original in place under its old name.
	let editingSkillName = $state<string | null>(null);

	function toggleExpand(skill: Skill) {
		expandedSkill = expandedSkill === skill.name ? null : skill.name;
	}

	function startEditSkill(skill: Skill) {
		editingSkillName = skill.name;
		skillName = skill.name;
		skillContent = skill.content;
		showCreateSkillForm = true;
		expandedSkill = null;
	}

	function closeSkillForm() {
		showCreateSkillForm = false;
		editingSkillName = null;
		skillName = '';
		skillContent = '';
	}

	async function handleCreateSkill() {
		const name = skillName.trim();
		const content = skillContent.trim();
		if (!name || !content) return;
		creatingSkill = true;
		try {
			await createSkill({ name, content });
			closeSkillForm();
			await refreshSkills();
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			creatingSkill = false;
		}
	}

	async function handleDeleteSkill(name: string) {
		try {
			await deleteSkill(name);
			await refreshSkills();
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}

	// Works for bundled skills too, not just user-created ones -- disabling
	// doesn't touch the underlying file/DB row, it just keeps that skill out
	// of the system prompt for future turns (see engine.ts's
	// disabledSkillNames), same "hide, don't delete" idea already used
	// elsewhere in this app for things that shouldn't be destroyed outright.
	async function handleToggleSkill(skill: Skill) {
		const nextEnabled = !skill.enabled;
		skills = skills.map((s) => (s.name === skill.name ? { ...s, enabled: nextEnabled } : s));
		try {
			await toggleSkill(skill.name, nextEnabled);
		} catch {
			skills = skills.map((s) => (s.name === skill.name ? { ...s, enabled: !nextEnabled } : s));
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}

	async function refreshSkills() {
		skills = await getSkills();
	}

	onMount(async () => {
		try {
			const [skillList, settings] = await Promise.all([getSkills(), getSettings()]);
			skills = skillList;
			marketplaces = settings.registered_marketplaces ?? [];
			inheritedMarketplaces = settings.inherited_marketplaces ?? [];
		} finally {
			loading = false;
		}
	});

	async function persistMarketplaces(next: MarketplaceRegistration[]) {
		savingMarketplaces = true;
		try {
			await saveSettings({
				registered_marketplaces: next.map(({ name, source, ref, repo_path, auto_load }) => ({
					name,
					source,
					ref: ref || null,
					repo_path: repo_path || null,
					auto_load: !!auto_load
				}))
			});
			marketplaces = next;
			displaySuccessToast($_('SETTINGS$SAVED'));
			await refreshSkills();
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			savingMarketplaces = false;
		}
	}

	function addMarketplace() {
		const name = newName.trim();
		const source = newSource.trim();
		if (!name || !source) return;
		persistMarketplaces([...marketplaces, { name, source, auto_load: newAutoLoad }]);
		newName = '';
		newSource = '';
		newAutoLoad = true;
		showAddForm = false;
	}

	function removeMarketplace(name: string) {
		persistMarketplaces(marketplaces.filter((m) => m.name !== name));
	}
</script>

<div class="mx-auto flex h-full max-w-2xl flex-col gap-8 p-8">
	<div class="flex flex-col gap-6">
		<div>
			<h1 class="text-xl font-semibold">{$_('SETTINGS$MARKETPLACES')}</h1>
			<p class="mt-1 text-sm" style="color: var(--color-muted-foreground);">
				{$_('SETTINGS$MARKETPLACES_DESCRIPTION')}
			</p>
		</div>

		{#if !loading}
			<div class="flex flex-col gap-2">
				{#each inheritedMarketplaces as mp (mp.name)}
					<div
						class="flex items-center justify-between rounded-xl border p-3 text-sm"
						style="border-color: var(--color-border); background-color: var(--color-card); opacity: 0.7;"
					>
						<div class="flex items-center gap-2">
							<Icon name="plug" size={14} />
							<span class="font-medium">{mp.name}</span>
							<span class="font-mono text-xs" style="color: var(--color-muted-foreground);"
								>{mp.source}</span
							>
						</div>
						<span class="text-xs" style="color: var(--color-muted-foreground);"
							>{$_('SETTINGS$MARKETPLACE_INSTANCE_READONLY')}</span
						>
					</div>
				{/each}

				{#each marketplaces as mp (mp.name)}
					<div
						class="flex items-center justify-between rounded-xl border p-3 text-sm"
						style="border-color: var(--color-border); background-color: var(--color-card);"
					>
						<div class="flex items-center gap-2">
							<Icon name="plug" size={14} />
							<span class="font-medium">{mp.name}</span>
							<span class="font-mono text-xs" style="color: var(--color-muted-foreground);"
								>{mp.source}</span
							>
						</div>
						<button
							type="button"
							disabled={savingMarketplaces}
							onclick={() => removeMarketplace(mp.name)}
							class="interactive-surface rounded-md p-1.5"
							style="color: var(--color-destructive);"
							aria-label={$_('BUTTON$DELETE')}
						>
							<Icon name="trash" size={14} />
						</button>
					</div>
				{/each}

				{#if marketplaces.length === 0 && inheritedMarketplaces.length === 0 && !showAddForm}
					<p class="text-sm" style="color: var(--color-muted-foreground);">
						{$_('SETTINGS$MARKETPLACE_ADD_FIRST')}
					</p>
				{/if}

				{#if showAddForm}
					<div
						class="flex flex-col gap-2 rounded-xl border p-3"
						style="border-color: var(--color-border); background-color: var(--color-card);"
					>
						<input
							type="text"
							bind:value={newName}
							placeholder={$_('SETTINGS$MARKETPLACE_NAME')}
							class="rounded-md border px-2 py-1.5 text-sm outline-none"
							style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
						/>
						<input
							type="text"
							bind:value={newSource}
							placeholder={$_('SETTINGS$MARKETPLACE_SOURCE_PLACEHOLDER')}
							class="rounded-md border px-2 py-1.5 text-sm outline-none"
							style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
						/>
						<label class="flex items-center gap-2 text-sm">
							<Switch checked={newAutoLoad} onchange={(v) => (newAutoLoad = v)} />
							{$_('SETTINGS$MARKETPLACE_AUTO_LOAD')}
						</label>
						<div class="flex justify-end gap-2 pt-1">
							<button
								type="button"
								onclick={() => (showAddForm = false)}
								class="interactive-surface rounded-lg border px-3 py-1.5 text-sm"
								style="border-color: var(--color-border);"
							>
								{$_('SETTINGS_FORM$CANCEL_LABEL')}
							</button>
							<button
								type="button"
								disabled={savingMarketplaces || !newName.trim() || !newSource.trim()}
								onclick={addMarketplace}
								class="interactive-primary rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
							>
								{$_('SETTINGS$MARKETPLACE_ADD')}
							</button>
						</div>
					</div>
				{:else}
					<button
						type="button"
						onclick={() => (showAddForm = true)}
						class="interactive-surface flex w-fit items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm"
						style="border-color: var(--color-border);"
					>
						<Icon name="plus" size={14} />
						{$_('SETTINGS$MARKETPLACE_ADD')}
					</button>
				{/if}
			</div>
		{/if}
	</div>

	<div class="flex flex-col gap-4 border-t pt-6" style="border-color: var(--color-border);">
		<div class="flex items-start justify-between gap-3">
			<div>
				<h2 class="text-lg font-semibold">{$_('SETTINGS$SKILLS_TITLE')}</h2>
				<p class="mt-1 text-sm" style="color: var(--color-muted-foreground);">
					{$_('SETTINGS$SKILLS_DESCRIPTION')}
				</p>
			</div>
			<button
				type="button"
				onclick={() => (showCreateSkillForm ? closeSkillForm() : (showCreateSkillForm = true))}
				class="interactive-surface flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm"
				style="border-color: var(--color-border);"
			>
				<Icon name="plus" size={14} />
				{$_('APP$SKILL_NEW')}
			</button>
		</div>

		{#if showCreateSkillForm}
			<div
				class="flex flex-col gap-3 rounded-xl border p-4"
				style="border-color: var(--color-border); background-color: var(--color-card);"
			>
				{#if !editingSkillName}
					<p class="text-xs" style="color: var(--color-muted-foreground);">
						{$_('APP$SKILL_NO_GIT_HINT')}
					</p>
				{/if}
				<input
					type="text"
					bind:value={skillName}
					disabled={!!editingSkillName}
					placeholder={$_('APP$SKILL_NAME_PLACEHOLDER')}
					class="rounded-md border px-2 py-1.5 text-sm outline-none disabled:opacity-60"
					style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
				/>
				<textarea
					bind:value={skillContent}
					rows="6"
					placeholder={$_('APP$SKILL_CONTENT_PLACEHOLDER')}
					class="resize-none rounded-md border px-2 py-1.5 text-sm outline-none"
					style="border-color: var(--color-border); background-color: var(--color-background); color: var(--color-foreground);"
				></textarea>
				<div class="flex justify-end gap-2">
					<button
						type="button"
						onclick={closeSkillForm}
						class="interactive-surface rounded-lg border px-3 py-1.5 text-sm"
						style="border-color: var(--color-border);"
					>
						{$_('SETTINGS_FORM$CANCEL_LABEL')}
					</button>
					<button
						type="button"
						disabled={creatingSkill || !skillName.trim() || !skillContent.trim()}
						onclick={handleCreateSkill}
						class="interactive-primary rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50"
					>
						{creatingSkill
							? $_('SETTINGS$SAVING')
							: editingSkillName
								? $_('BUTTON$SAVE')
								: $_('BUTTON$CREATE')}
					</button>
				</div>
			</div>
		{/if}

		{#if !loading}
			{#if skills.length === 0}
				<p class="text-sm" style="color: var(--color-muted-foreground);">
					{$_('SETTINGS$SKILLS_NO_SKILLS')}
				</p>
			{:else}
				<div class="flex flex-col gap-2">
					{#each skills as skill (skill.name)}
						<div
							class="overflow-hidden rounded-xl border"
							style="border-color: var(--color-border); background-color: var(--color-card); opacity: {skill.enabled
								? 1
								: 0.6};"
						>
							<div class="flex items-center justify-between gap-3 p-4">
								<button
									type="button"
									onclick={() => toggleExpand(skill)}
									class="flex flex-1 flex-col items-start gap-1.5 border-0 bg-transparent text-left"
								>
									<div class="flex flex-wrap items-center gap-2">
										<span class="text-sm font-medium">{skill.name}</span>
										{#if skill.source === 'user'}
											<span
												class="rounded-full px-2 py-0.5 text-xs"
												style="background-color: var(--color-active-bg); color: var(--color-active-text); "
												>{$_('APP$SKILL_CREATED_BY_YOU')}</span
											>
										{:else if skill.source === 'agent'}
											<span
												class="rounded-full px-2 py-0.5 text-xs"
												style="background-color: var(--color-active-bg); color: var(--color-active-text); "
												>{$_('APP$SKILL_CREATED_BY_AGENT')}</span
											>
										{/if}
									</div>
								</button>
								<div class="flex shrink-0 items-center gap-2">
									{#if skill.source === 'user' || skill.source === 'agent'}
										<button
											type="button"
											onclick={() => startEditSkill(skill)}
											class="interactive-surface rounded-md p-1.5"
											style="color: var(--color-muted-foreground);"
											aria-label={$_('BUTTON$EDIT')}
											use:tooltip={$_('BUTTON$EDIT')}
										>
											<Icon name="pencil" size={14} />
										</button>
										<button
											type="button"
											onclick={() => handleDeleteSkill(skill.name)}
											class="interactive-surface rounded-md p-1.5"
											style="color: var(--color-destructive);"
											aria-label={$_('BUTTON$DELETE')}
										>
											<Icon name="trash" size={14} />
										</button>
									{/if}
									<Switch checked={skill.enabled} onchange={() => handleToggleSkill(skill)} />
								</div>
							</div>
							{#if expandedSkill === skill.name}
								<pre
									class="max-h-72 overflow-auto border-t px-4 py-3 font-mono text-xs whitespace-pre-wrap"
									style="border-color: var(--color-border); color: var(--color-muted-foreground);">{skill.content}</pre>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
		{/if}
	</div>
</div>
