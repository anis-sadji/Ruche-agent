<script lang="ts">
	import Icon from './Icon.svelte';
	import { tooltip } from '$lib/actions/tooltip.svelte.ts';

	// A native <select>'s open popup is rendered by the browser/OS, not by
	// us -- it auto-sizes to its widest option and Chrome/Edge render it
	// with an unthemed white background no matter what CSS is set on the
	// closed box, neither of which is reliably fixable with plain CSS. This
	// is a fully custom-rendered dropdown instead: the popup lives in our
	// own markup, in the same relatively-positioned container as the
	// trigger, so `w-full` genuinely keeps it from ever exceeding the
	// trigger's width, and every pixel of it uses the theme's own colors.
	type Option = { value: string; label: string };

	let {
		value,
		options,
		onchange,
		disabled = false,
		ariaLabel
	}: {
		value: string;
		options: Option[];
		onchange: (value: string) => void;
		disabled?: boolean;
		ariaLabel?: string;
	} = $props();

	let open = $state(false);
	let rootEl = $state<HTMLDivElement>();

	const selectedLabel = $derived(options.find((o) => o.value === value)?.label ?? value);

	function select(v: string) {
		open = false;
		if (v !== value) onchange(v);
	}

	function handleWindowClick(e: MouseEvent) {
		if (open && rootEl && !rootEl.contains(e.target as Node)) open = false;
	}
</script>

<svelte:window
	onclick={handleWindowClick}
	onkeydown={(e) => {
		if (e.key === 'Escape') open = false;
	}}
/>

<div bind:this={rootEl} class="relative">
	<button
		type="button"
		{disabled}
		onclick={() => (open = !open)}
		class="interactive-surface flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm outline-none disabled:opacity-50"
		style={open
			? 'border-color: var(--color-primary); background-color: var(--color-active-bg); color: var(--color-active-text);'
			: 'border-color: var(--color-border); background-color: var(--color-card); color: var(--color-foreground);'}
		aria-label={ariaLabel}
		aria-haspopup="listbox"
		aria-expanded={open}
		use:tooltip={selectedLabel}
	>
		<span class="min-w-0 truncate">{selectedLabel}</span>
		<Icon name="chevron-down" size={14} />
	</button>
	{#if open}
		<div
			class="absolute z-50 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border py-1 shadow-lg"
			style="border-color: var(--color-border); background-color: var(--color-card);"
			role="listbox"
		>
			{#each options as opt (opt.value)}
				<button
					type="button"
					role="option"
					aria-selected={opt.value === value}
					onclick={() => select(opt.value)}
					use:tooltip={opt.label}
					class="interactive-surface block w-full truncate px-3 py-1.5 text-left text-sm font-medium"
					style={opt.value === value
						? 'background-color: var(--color-active-bg); color: var(--color-active-text); '
						: 'color: var(--color-foreground);'}
				>
					{opt.label}
				</button>
			{/each}
		</div>
	{/if}
</div>
