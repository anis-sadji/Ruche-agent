<script lang="ts">
	import { _ } from 'svelte-i18n';
	import { onMount } from 'svelte';
	import {
		getLlmProfiles,
		saveLlmProfile,
		deleteLlmProfile,
		type LlmProfile,
		type LlmProvider
	} from '$lib/api/llm-profiles';
	import { displaySuccessToast, displayErrorToast } from '$lib/toast.svelte';
	import { confirmDialog } from '$lib/confirm.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import Switch from '$lib/components/Switch.svelte';
	import Select from '$lib/components/Select.svelte';

	// Profile-based LLM settings against the Node backend (see
	// backend-node/settings/routes.ts) -- no curated model-catalog lookup
	// here: model + base URL are typed directly. Provider picks which wire
	// protocol the engine speaks (see backend-node/agent/providers.ts) --
	// Ollama for local/free, OpenAI-compatible or Anthropic for a cloud key.

	const PROVIDER_DEFAULTS: Record<LlmProvider, { baseUrl: string; modelPlaceholder: string }> = {
		ollama: { baseUrl: 'http://localhost:11434', modelPlaceholder: 'Agent-Hermes:latest' },
		local: { baseUrl: '', modelPlaceholder: 'C:\\path\\to\\model.gguf' },
		anthropic: { baseUrl: 'https://api.anthropic.com', modelPlaceholder: 'claude-sonnet-4-5-20250929' },
		openai: { baseUrl: 'https://api.openai.com/v1', modelPlaceholder: 'gpt-4o' },
		gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', modelPlaceholder: 'gemini-2.5-flash' },
		groq: { baseUrl: 'https://api.groq.com/openai/v1', modelPlaceholder: 'llama-3.3-70b-versatile' },
		deepseek: { baseUrl: 'https://api.deepseek.com/v1', modelPlaceholder: 'deepseek-chat' },
		mistral: { baseUrl: 'https://api.mistral.ai/v1', modelPlaceholder: 'devstral-medium-2507' },
		openrouter: { baseUrl: 'https://openrouter.ai/api/v1', modelPlaceholder: 'openrouter/auto' },
		together: { baseUrl: 'https://api.together.xyz/v1', modelPlaceholder: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
		xai: { baseUrl: 'https://api.x.ai/v1', modelPlaceholder: 'grok-4' },
		fireworks: { baseUrl: 'https://api.fireworks.ai/inference/v1', modelPlaceholder: 'accounts/fireworks/models/llama-v3p3-70b-instruct' },
		perplexity: { baseUrl: 'https://api.perplexity.ai', modelPlaceholder: 'sonar' },
		cerebras: { baseUrl: 'https://api.cerebras.ai/v1', modelPlaceholder: 'llama-3.3-70b' },
		moonshot: { baseUrl: 'https://api.moonshot.ai/v1', modelPlaceholder: 'kimi-k2.5' },
		minimax: { baseUrl: 'https://api.minimaxi.chat/v1', modelPlaceholder: 'minimax-m2.1' },
		glm: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelPlaceholder: 'glm-4.7' },
		nvidia: { baseUrl: 'https://integrate.api.nvidia.com/v1', modelPlaceholder: 'nvidia/nemotron-3-nano' },
		qwen: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelPlaceholder: 'qwen3-coder-480b' }
	};
	// Cloud providers first (the recommended path -- far more capable than
	// what fits on local hardware), local options last.
	const PROVIDER_ORDER: LlmProvider[] = [
		'anthropic',
		'openai',
		'gemini',
		'groq',
		'deepseek',
		'mistral',
		'openrouter',
		'together',
		'xai',
		'fireworks',
		'perplexity',
		'cerebras',
		'moonshot',
		'minimax',
		'glm',
		'nvidia',
		'qwen',
		'local',
		'ollama'
	];
	const KNOWN_BASE_URLS = new Set(Object.values(PROVIDER_DEFAULTS).map((d) => d.baseUrl));

	let loading = $state(true);
	let profiles = $state<LlmProfile[]>([]);

	let editingName = $state<string | null>(null);
	let formName = $state('');
	let formModel = $state('');
	let formBaseUrl = $state('');
	let formApiKey = $state('');
	let formNativeToolCalling = $state(true);
	let formProvider = $state<LlmProvider>('ollama');
	let saving = $state(false);

	// Swaps the base URL to the new provider's default -- but only if it was
	// still at a known default (empty, or another provider's default) so a
	// URL the user actually typed themselves (a proxy, a self-host) survives
	// switching the dropdown.
	function handleProviderChange(next: LlmProvider) {
		if (!formBaseUrl.trim() || KNOWN_BASE_URLS.has(formBaseUrl.trim())) {
			formBaseUrl = PROVIDER_DEFAULTS[next].baseUrl;
		}
		// No native function-calling support wired up for in-process local
		// inference (see backend-node/agent/providers.ts's streamLocalChat) --
		// it relies on the same prompt-based fallback small models use.
		if (next === 'local') formNativeToolCalling = false;
		formProvider = next;
	}

	async function refresh() {
		const data = await getLlmProfiles();
		profiles = data.profiles;
	}

	onMount(async () => {
		try {
			await refresh();
		} finally {
			loading = false;
		}
	});

	function startCreate() {
		editingName = '__new__';
		formName = '';
		formModel = '';
		// Defaults to a cloud provider, not Ollama: a local model on typical
		// consumer hardware is the slow path (minutes per reply is common on
		// CPU-only setups), while a cloud key is fast and far more capable --
		// Ollama stays fully supported for anyone who wants free/offline, but
		// shouldn't be what a new profile nudges someone toward by default.
		formProvider = 'anthropic';
		formBaseUrl = PROVIDER_DEFAULTS.anthropic.baseUrl;
		formApiKey = '';
		formNativeToolCalling = true;
	}

	function startEdit(p: LlmProfile) {
		editingName = p.name;
		formName = p.name;
		formModel = p.model;
		formProvider = p.provider;
		formBaseUrl = p.base_url ?? '';
		formApiKey = '';
		formNativeToolCalling = p.native_tool_calling;
	}

	function cancelEdit() {
		editingName = null;
	}

	async function submitForm(e: Event) {
		e.preventDefault();
		if (!formName.trim() || !formModel.trim()) return;
		saving = true;
		try {
			await saveLlmProfile(formName.trim(), {
				model: formModel.trim(),
				base_url: formBaseUrl.trim() || undefined,
				api_key: formApiKey.trim() || undefined,
				native_tool_calling: formNativeToolCalling,
				provider: formProvider
			});
			editingName = null;
			await refresh();
			displaySuccessToast($_('SETTINGS$SAVED'));
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		} finally {
			saving = false;
		}
	}

	async function handleDelete(name: string) {
		if (!(await confirmDialog($_('ACTION$CONFIRM_DELETE')))) return;
		try {
			await deleteLlmProfile(name);
			await refresh();
		} catch {
			displayErrorToast($_('ERROR$GENERIC'));
		}
	}
</script>

<div class="mx-auto flex max-w-2xl flex-col gap-6 p-8">
	<h1 class="text-xl font-semibold">{$_('SETTINGS$NAV_LLM')}</h1>

	{#if loading}
		<p class="text-sm" style="color: var(--color-muted-foreground);">{$_('APP$LOADING')}</p>
	{:else if editingName}
		<form onsubmit={submitForm} class="flex flex-col gap-4 rounded-2xl border p-5" style="border-color: var(--color-border); background-color: var(--color-card);">
			<div class="flex flex-col gap-1.5">
				<label class="text-xs font-medium" style="color: var(--color-muted-foreground);" for="profile-name">{$_('SETTINGS_FORM$NAME_LABEL')}</label>
				<input
					id="profile-name"
					type="text"
					bind:value={formName}
					disabled={editingName !== '__new__'}
					class="rounded-lg border px-3 py-2 text-sm outline-none"
					style="border-color: var(--color-border); background-color: var(--color-background);"
				/>
			</div>
			<div class="flex flex-col gap-1.5">
				<span class="text-xs font-medium" style="color: var(--color-muted-foreground);">{$_('SETTINGS$LLM_PROVIDER')}</span>
				<Select
					value={formProvider}
					options={PROVIDER_ORDER.map((prov) => ({ value: prov, label: $_(`SETTINGS$LLM_PROVIDER_${prov.toUpperCase()}`) }))}
					onchange={(v) => handleProviderChange(v as LlmProvider)}
					ariaLabel={$_('SETTINGS$LLM_PROVIDER')}
				/>
				<p class="text-xs" style="color: var(--color-muted-foreground);">
					{formProvider === 'ollama'
						? $_('SETTINGS$LLM_PROVIDER_OLLAMA_HINT')
						: formProvider === 'local'
							? $_('SETTINGS$LLM_PROVIDER_LOCAL_HINT')
							: $_('SETTINGS$LLM_PROVIDER_CLOUD_HINT')}
				</p>
			</div>
			<div class="flex flex-col gap-1.5">
				<label class="text-xs font-medium" style="color: var(--color-muted-foreground);" for="profile-model">
					{formProvider === 'local' ? $_('SETTINGS$LLM_MODEL_FILE_LABEL') : $_('SETTINGS_FORM$MODEL_LABEL')}
				</label>
				<input
					id="profile-model"
					type="text"
					bind:value={formModel}
					placeholder={PROVIDER_DEFAULTS[formProvider].modelPlaceholder}
					class="rounded-lg border px-3 py-2 text-sm outline-none"
					style="border-color: var(--color-border); background-color: var(--color-background);"
				/>
			</div>
			{#if formProvider !== 'local'}
				<div class="flex flex-col gap-1.5">
					<label class="text-xs font-medium" style="color: var(--color-muted-foreground);" for="profile-base-url">{$_('SETTINGS_FORM$BASE_URL_LABEL')}</label>
					<input
						id="profile-base-url"
						type="text"
						bind:value={formBaseUrl}
						placeholder="http://localhost:11434"
						class="rounded-lg border px-3 py-2 text-sm outline-none"
						style="border-color: var(--color-border); background-color: var(--color-background);"
					/>
				</div>
				<div class="flex flex-col gap-1.5">
					<label class="text-xs font-medium" style="color: var(--color-muted-foreground);" for="profile-api-key">{$_('SETTINGS_FORM$API_KEY_LABEL')}</label>
					<input
						id="profile-api-key"
						type="password"
						bind:value={formApiKey}
						placeholder={$_('SETTINGS_FORM$API_KEY_SET_PLACEHOLDER')}
						class="rounded-lg border px-3 py-2 text-sm outline-none"
						style="border-color: var(--color-border); background-color: var(--color-background);"
					/>
				</div>
			{/if}
			<div class="flex items-center justify-between">
				<span class="text-sm">{$_('APP$NATIVE_TOOL_CALLING')}</span>
				<Switch
					checked={formNativeToolCalling}
					onchange={(v) => (formNativeToolCalling = v)}
					label={$_('APP$NATIVE_TOOL_CALLING')}
				/>
			</div>
			<div class="flex justify-end gap-2">
				<button type="button" onclick={cancelEdit} class="interactive-surface rounded-lg border px-3 py-1.5 text-sm font-medium" style="border-color: var(--color-border);">
					{$_('SETTINGS_FORM$CANCEL_LABEL')}
				</button>
				<button type="submit" disabled={saving} class="interactive-primary rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50">
					{$_('BUTTON$CONFIRM')}
				</button>
			</div>
		</form>
	{:else}
		<button type="button" onclick={startCreate} class="interactive-primary flex w-fit items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium">
			<Icon name="plus" size={16} />
			{$_('SETTINGS$ADD_PROFILE')}
		</button>
		<div class="flex flex-col gap-2">
			{#each profiles as p (p.name)}
				<div class="flex items-center justify-between gap-3 rounded-xl border px-4 py-3" style="border-color: var(--color-border); background-color: var(--color-card);">
					<div class="flex min-w-0 flex-col gap-0.5">
						<div class="flex items-center gap-2">
							<span class="text-sm font-medium">{p.name}</span>
							<span class="rounded-full px-2 py-0.5 text-xs" style="background-color: var(--color-background); border: 1px solid var(--color-border); color: var(--color-muted-foreground);">
								{$_(`SETTINGS$LLM_PROVIDER_${p.provider.toUpperCase()}`)}
							</span>
						</div>
						<span class="text-xs break-all" style="color: var(--color-muted-foreground);">{p.model}</span>
					</div>
					<div class="flex shrink-0 items-center gap-2">
						<button type="button" onclick={() => startEdit(p)} class="interactive-surface rounded-md p-1.5" style="color: var(--color-muted-foreground);" aria-label={$_('BUTTON$RENAME')}>
							<Icon name="pencil" size={14} />
						</button>
						<button type="button" onclick={() => handleDelete(p.name)} class="interactive-surface rounded-md p-1.5" style="color: var(--color-destructive);" aria-label={$_('BUTTON$DELETE')}>
							<Icon name="trash" size={14} />
						</button>
					</div>
				</div>
			{:else}
				<p class="text-sm" style="color: var(--color-muted-foreground);">{$_('SETTINGS$NO_PROFILES')}</p>
			{/each}
		</div>
	{/if}
</div>
