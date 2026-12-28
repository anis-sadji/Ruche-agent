<script lang="ts">
	// Single-file icon set: a handful of small inline SVGs (stroke-based,
	// currentColor) instead of pulling in an icon library dependency for a
	// few dozen glyphs. Add a new <path> block + name as screens need one.
	export type IconName =
		| 'chat'
		| 'settings'
		| 'palette'
		| 'brain'
		| 'user'
		| 'sun'
		| 'moon'
		| 'check'
		| 'trash'
		| 'plug'
		| 'terminal'
		| 'file'
		| 'globe'
		| 'wrench'
		| 'alert'
		| 'send'
		| 'plus'
		| 'chevron-down'
		| 'git-diff'
		| 'list-checks'
		| 'notebook'
		| 'x'
		| 'panel-right'
		| 'paperclip'
		| 'image'
		| 'pencil'
		| 'refresh'
		| 'download'
		| 'stop'
		| 'copy'
		| 'zap'
		| 'users'
		| 'mic'
		| 'archive'
		| 'loader'
		| 'ruche'
		| 'eraser'
		| 'shapes'
		| 'text'
		| 'zoom-in'
		| 'zoom-out'
		| 'move'
		| 'key'
		| 'upload';

	let { name, size = 20, class: className = '' }: { name: IconName; size?: number; class?: string } = $props();
</script>

<svg
	xmlns="http://www.w3.org/2000/svg"
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width="1.75"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	class={className}
>
	{#if name === 'chat'}
		<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
	{:else if name === 'settings'}
		<circle cx="12" cy="12" r="3" />
		<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
	{:else if name === 'palette'}
		<circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
		<circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
		<circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
		<circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
		<path d="M12 2a10 10 0 1 0 0 20c.5 0 1-.4 1-1a2.5 2.5 0 0 1 0-5h1.5A3.5 3.5 0 0 0 18 12.5C18 6.7 15.3 2 12 2z" />
	{:else if name === 'brain'}
		<path d="M9.5 2a2.5 2.5 0 0 1 2.5 2.5v15a2.5 2.5 0 0 1-4.96.5H6.5A2.5 2.5 0 0 1 4 17.5v-1.79A2.5 2.5 0 0 1 2 13.3v-2.6a2.5 2.5 0 0 1 1.5-2.3V6.5A2.5 2.5 0 0 1 6 4h.54A2.5 2.5 0 0 1 9.5 2z" />
		<path d="M14.5 2a2.5 2.5 0 0 0-2.5 2.5v15a2.5 2.5 0 0 0 4.96.5h.54a2.5 2.5 0 0 0 2.5-2.5v-1.79a2.5 2.5 0 0 0 2-2.41v-2.6a2.5 2.5 0 0 0-1.5-2.3V6.5A2.5 2.5 0 0 0 18 4h-.54A2.5 2.5 0 0 0 14.5 2z" />
	{:else if name === 'user'}
		<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
		<circle cx="12" cy="7" r="4" />
	{:else if name === 'sun'}
		<circle cx="12" cy="12" r="4" />
		<path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
	{:else if name === 'moon'}
		<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z" />
	{:else if name === 'check'}
		<path d="M20 6 9 17l-5-5" />
	{:else if name === 'trash'}
		<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L4 6h16z" />
	{:else if name === 'plug'}
		<path d="M9 2v4M15 2v4M6 8h12l-1 6a5 5 0 0 1-5 5 5 5 0 0 1-5-5L6 8zM12 19v3" />
	{:else if name === 'terminal'}
		<polyline points="4 17 10 11 4 5" />
		<line x1="12" y1="19" x2="20" y2="19" />
	{:else if name === 'file'}
		<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
		<polyline points="14 2 14 8 20 8" />
	{:else if name === 'globe'}
		<circle cx="12" cy="12" r="10" />
		<line x1="2" y1="12" x2="22" y2="12" />
		<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
	{:else if name === 'wrench'}
		<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.1-3.1a6 6 0 0 1-7.6 7.6L6.4 20.5a2.1 2.1 0 0 1-3-3L10.1 10.7a6 6 0 0 1 7.6-7.6z" />
	{:else if name === 'alert'}
		<circle cx="12" cy="12" r="10" />
		<line x1="12" y1="8" x2="12" y2="12" />
		<line x1="12" y1="16" x2="12.01" y2="16" />
	{:else if name === 'send'}
		<line x1="22" y1="2" x2="11" y2="13" />
		<polygon points="22 2 15 22 11 13 2 9 22 2" />
	{:else if name === 'plus'}
		<line x1="12" y1="5" x2="12" y2="19" />
		<line x1="5" y1="12" x2="19" y2="12" />
	{:else if name === 'chevron-down'}
		<polyline points="6 9 12 15 18 9" />
	{:else if name === 'git-diff'}
		<circle cx="18" cy="6" r="3" />
		<circle cx="6" cy="18" r="3" />
		<path d="M6 15V9a3 3 0 0 1 3-3h6M18 9v6a3 3 0 0 1-3 3H9" />
	{:else if name === 'list-checks'}
		<path d="M3 6h1M3 12h1M3 18h1" />
		<path d="M7 6h13M7 12h13M7 18h13" />
	{:else if name === 'notebook'}
		<path d="M4 3h13a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4z" />
		<path d="M4 3v18M8 7h7M8 11h7M8 15h5" />
	{:else if name === 'x'}
		<line x1="18" y1="6" x2="6" y2="18" />
		<line x1="6" y1="6" x2="18" y2="18" />
	{:else if name === 'panel-right'}
		<rect x="3" y="3" width="18" height="18" rx="2" />
		<line x1="15" y1="3" x2="15" y2="21" />
	{:else if name === 'paperclip'}
		<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
	{:else if name === 'image'}
		<rect x="3" y="3" width="18" height="18" rx="2" />
		<circle cx="8.5" cy="8.5" r="1.5" />
		<path d="M21 15l-5-5L5 21" />
	{:else if name === 'pencil'}
		<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" />
	{:else if name === 'refresh'}
		<path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
		<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
		<path d="M21 3v5h-5M3 21v-5h5" />
	{:else if name === 'download'}
		<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
		<polyline points="7 10 12 15 17 10" />
		<line x1="12" y1="15" x2="12" y2="3" />
	{:else if name === 'stop'}
		<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" />
	{:else if name === 'copy'}
		<rect x="9" y="9" width="13" height="13" rx="2" />
		<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
	{:else if name === 'zap'}
		<polygon points="13 2 3 14 11 14 11 22 21 10 13 10 13 2" />
	{:else if name === 'users'}
		<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
		<circle cx="9" cy="7" r="4" />
		<path d="M23 21v-2a4 4 0 0 0-3-3.87" />
		<path d="M16 3.13a4 4 0 0 1 0 7.75" />
	{:else if name === 'mic'}
		<path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
		<path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18.5V22M8.5 22h7" />
	{:else if name === 'archive'}
		<rect x="2" y="4" width="20" height="5" rx="1" />
		<path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9" />
		<path d="M10 13h4" />
	{:else if name === 'loader'}
		<path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
	{:else if name === 'ruche'}
		<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
		<path d="M9 22v-4a3 3 0 0 1 6 0v4" />
	{:else if name === 'eraser'}
		<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
		<path d="M22 21H7" />
		<path d="m5 11 9 9" />
	{:else if name === 'shapes'}
		<path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z" />
		<rect x="3" y="14" width="7" height="7" rx="1" />
		<circle cx="17.5" cy="17.5" r="3.5" />
	{:else if name === 'text'}
		<polyline points="4 7 4 4 20 4 20 7" />
		<line x1="9" y1="20" x2="15" y2="20" />
		<line x1="12" y1="4" x2="12" y2="20" />
	{:else if name === 'zoom-in'}
		<circle cx="11" cy="11" r="8" />
		<line x1="21" y1="21" x2="16.65" y2="16.65" />
		<line x1="11" y1="8" x2="11" y2="14" />
		<line x1="8" y1="11" x2="14" y2="11" />
	{:else if name === 'zoom-out'}
		<circle cx="11" cy="11" r="8" />
		<line x1="21" y1="21" x2="16.65" y2="16.65" />
		<line x1="8" y1="11" x2="14" y2="11" />
	{:else if name === 'move'}
		<polyline points="5 9 2 12 5 15" />
		<polyline points="9 5 12 2 15 5" />
		<polyline points="15 19 12 22 9 19" />
		<polyline points="19 9 22 12 19 15" />
		<line x1="2" y1="12" x2="22" y2="12" />
		<line x1="12" y1="2" x2="12" y2="22" />
	{:else if name === 'key'}
		<circle cx="7.5" cy="15.5" r="5.5" />
		<path d="M21 2l-9.6 9.6M15.5 7.5l3 3L22 7l-3-3" />
	{:else if name === 'upload'}
		<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
		<polyline points="17 8 12 3 7 8" />
		<line x1="12" y1="3" x2="12" y2="15" />
	{/if}
</svg>
