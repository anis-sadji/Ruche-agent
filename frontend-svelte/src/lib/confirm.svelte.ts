// Themed replacement for the browser's native confirm() -- that dialog is
// drawn by the OS/browser chrome and can't be styled, so it never matched
// the app's light/dark theme. ConfirmDialog.svelte renders this state;
// confirmDialog() resolves once the user picks an option.
type ConfirmState = {
	message: string;
	resolve: (value: boolean) => void;
} | null;

export const confirmState = $state<{ current: ConfirmState }>({ current: null });

export function confirmDialog(message: string): Promise<boolean> {
	return new Promise((resolve) => {
		confirmState.current = { message, resolve };
	});
}

export function resolveConfirmDialog(value: boolean) {
	confirmState.current?.resolve(value);
	confirmState.current = null;
}
