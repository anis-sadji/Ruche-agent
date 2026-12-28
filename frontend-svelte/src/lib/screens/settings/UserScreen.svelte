<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { onMount } from 'svelte';
	import { getSettings, saveSettings } from '$lib/api/settings';
	import { displaySuccessToast, displayErrorToast } from '$lib/toast.svelte';

	// Simplified vs. the old React screen: no email-verification polling flow
	// (this app runs single-user/local with no auth -- see
	// [[project-svelte-rewrite]] memory). The email itself is still kept: the
	// product's future admin/cost-tracking needs a per-employee identifier
	// even in local desktop mode.
	//
	// git_user_name/git_user_email are real Settings fields the old app only
	// exposed inside its (quarantined, dev-oriented) app-settings screen --
	// surfaced here instead since they're genuinely identity, not sandbox
	// config: they're what the agent signs its git commits as.
	//
	// The old React screen saved email via a dedicated /api/email endpoint --
	// verified against the live backend that this route doesn't exist here
	// (SaaS-only, not part of the OSS app_server). Uses the generic
	// POST /api/v1/settings instead, same as every other field.
	const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

	let loading = $state(true);
	let saving = $state(false);
	let email = $state('');
	let gitUserName = $state('');
	let gitUserEmail = $state('');
	let savedEmail = '';
	let savedGitUserName = '';
	let savedGitUserEmail = '';

	onMount(async () => {
		try {
			const settings = await getSettings();
			email = savedEmail = (settings.email as string) ?? '';
			gitUserName = savedGitUserName = (settings.git_user_name as string) ?? '';
			gitUserEmail = savedGitUserEmail = (settings.git_user_email as string) ?? '';
		} finally {
			loading = false;
		}
	});

	const isEmailValid = $derived(!email || EMAIL_REGEX.test(email));
	const hasChanged = $derived(
		email !== savedEmail || gitUserName !== savedGitUserName || gitUserEmail !== savedGitUserEmail
	);

	async function handleSave() {
		if (!hasChanged || !isEmailValid) return;
		saving = true;
		try {
			await saveSettings({
				email,
				git_user_name: gitUserName || null,
				git_user_email: gitUserEmail || null
			});
			savedEmail = email;
			savedGitUserName = gitUserName;
			savedGitUserEmail = gitUserEmail;
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			saving = false;
		}
	}
</script>

<div class="mx-auto flex h-full max-w-xl flex-col gap-6 p-8">
	<h1 class="text-xl font-semibold">{$_('SETTINGS$NAV_USER')}</h1>

	{#if !loading}
		<label class="flex flex-col gap-1.5">
			<span class="text-sm font-medium">{$_('SETTINGS$USER_EMAIL')}</span>
			<input
				type="email"
				bind:value={email}
				class="rounded-lg border px-3 py-2 text-sm outline-none"
				style="border-color: {!isEmailValid
					? 'var(--color-destructive)'
					: 'var(--color-border)'}; background-color: var(--color-card); color: var(--color-foreground);"
			/>
			{#if !isEmailValid}
				<span class="text-xs" style="color: var(--color-destructive);"
					>{$_('SETTINGS$INVALID_EMAIL_FORMAT')}</span
				>
			{/if}
		</label>

		<div class="flex flex-col gap-4 border-t pt-6" style="border-color: var(--color-border);">
			<div>
				<h2 class="text-sm font-medium">{$_('APP$USER_GIT_IDENTITY_TITLE')}</h2>
				<p class="mt-1 text-xs" style="color: var(--color-muted-foreground);">
					{$_('APP$USER_GIT_IDENTITY_DESC')}
				</p>
			</div>
			<label class="flex flex-col gap-1.5">
				<span class="text-sm font-medium">{$_('APP$USER_GIT_NAME_LABEL')}</span>
				<input
					type="text"
					bind:value={gitUserName}
					placeholder="projet-y"
					class="rounded-lg border px-3 py-2 text-sm outline-none"
					style="border-color: var(--color-border); background-color: var(--color-card); color: var(--color-foreground);"
				/>
			</label>
			<label class="flex flex-col gap-1.5">
				<span class="text-sm font-medium">{$_('APP$USER_GIT_EMAIL_LABEL')}</span>
				<input
					type="email"
					bind:value={gitUserEmail}
					placeholder="projet-y@example.com"
					class="rounded-lg border px-3 py-2 text-sm outline-none"
					style="border-color: var(--color-border); background-color: var(--color-card); color: var(--color-foreground);"
				/>
			</label>
		</div>

		<button
			type="button"
			disabled={!hasChanged || !isEmailValid || saving}
			onclick={handleSave}
			class="interactive-primary w-fit rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50"
		>
			{saving ? $_('SETTINGS$SAVING') : $_('SETTINGS$SAVE')}
		</button>
	{/if}
</div>
