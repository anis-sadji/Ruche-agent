// Fullscreen in-app image viewer -- explicit request to replace opening a
// new browser tab just to see an image at full size. Same
// module-level-$state pattern as confirm.svelte.ts: this file owns the
// state, Lightbox.svelte (mounted once at the app root) renders it.
type LightboxState = { src: string; downloadHref: string } | null;

export const lightboxState = $state<{ current: LightboxState }>({ current: null });

export function openLightbox(src: string, downloadHref?: string) {
	lightboxState.current = { src, downloadHref: downloadHref ?? src };
}

export function closeLightbox() {
	lightboxState.current = null;
}
