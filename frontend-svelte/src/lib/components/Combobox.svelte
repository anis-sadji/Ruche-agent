<script lang="ts">
	import Icon from './Icon.svelte';

	type Option = { value: string; label: string; group?: string };

	let {
		options,
		value = $bindable(null),
		placeholder = '',
		disabled = false,
		loading = false,
		onselect
	}: {
		options: Option[];
		value?: string | null;
		placeholder?: string;
		disabled?: boolean;
		loading?: boolean;
		onselect?: (value: string) => void;
	} = $props();

	let query = $state('');
	let open = $state(false);
	let inputEl = $state<HTMLInputElement>();

	const selectedLabel = $derived(options.find((o) => o.value === value)?.label ?? '');
	const filtered = $derived(
		query.trim()
			? options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()))
			: options
	);

	// Preserve group ordering while only showing groups that still have matches.
	const groups = $derived(() => {
		const seen = new Map<string, Option[]>();
		for (const opt of filtered) {
			const key = opt.group ?? '';
			if (!seen.has(key)) seen.set(key, []);
			seen.get(key)!.push(opt);
		}
		return [...seen.entries()];
	});

	function select(opt: Option) {
		value = opt.value;
		query = '';
		open = false;
		onselect?.(opt.value);
	}

	function handleFocus() {
		query = '';
		open = true;
	}

	function handleBlur() {
		// Let a click on an option register before closing.
		setTimeout(() => (open = false), 100);
	}
</script>

<div class="relative">
	<input
		bind:this={inputEl}
		type="text"
		{disabled}
		value={open ? query : selectedLabel}
		oninput={(e) => (query = (e.target as HTMLInputElement).value)}
		onfocus={handleFocus}
		onblur={handleBlur}
		{placeholder}
		class="w-full rounded-lg border px-3 py-2 text-sm outline-none disabled:opacity-50"
		style="border-color: var(--color-border); background-color: var(--color-card); color: var(--color-foreground);"
	/>
	{#if loading}
		<span
			class="absolute top-1/2 right-3 h-3.5 w-3.5 -translate-y-1/2 animate-spin rounded-full border-2"
			style="border-color: var(--color-border); border-top-"
		></span>
	{:else}
		<span
			class="absolute top-1/2 right-3 -translate-y-1/2"
			style="color: var(--color-muted-foreground);"
		>
			<Icon name="chevron-down" size={14} />
		</span>
	{/if}

	{#if open && filtered.length > 0}
		<div
			class="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border shadow-lg"
			style="border-color: var(--color-border); background-color: var(--color-card);"
		>
			{#each groups() as [group, opts] (group)}
				{#if group}
					<div
						class="px-3 py-1 text-xs font-medium"
						style="color: var(--color-muted-foreground);"
					>
						{group}
					</div>
				{/if}
				{#each opts as opt (opt.value)}
					<button
						type="button"
						onclick={() => select(opt)}
						class="interactive-surface block w-full border-0 bg-transparent px-3 py-1.5 text-left text-sm"
						style={opt.value === value ? '' : ''}
					>
						{opt.label}
					</button>
				{/each}
			{/each}
		</div>
	{/if}
</div>
