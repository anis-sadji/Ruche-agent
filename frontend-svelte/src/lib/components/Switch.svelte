<script lang="ts">
	let {
		checked,
		onchange,
		label,
		disabled = false
	}: { checked: boolean; onchange: (value: boolean) => void; label?: string; disabled?: boolean } =
		$props();
</script>

<button
	type="button"
	role="switch"
	aria-checked={checked}
	aria-label={label}
	{disabled}
	onclick={() => onchange(!checked)}
	class="relative h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full border-0 p-0 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
	style="background-color: {checked ? 'var(--color-primary)' : 'var(--color-border)'};"
>
	<span
		class="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform"
		style="transform: translateX({checked ? '16px' : '0px'});"
	></span>
</button>
