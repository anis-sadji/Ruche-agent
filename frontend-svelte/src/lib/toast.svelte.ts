export type Toast = { id: number; kind: 'success' | 'error'; text: string };

let nextId = 0;
export const toasts = $state<Toast[]>([]);
const timers = new Map<number, ReturnType<typeof setTimeout>>();

// Once the person explicitly closes a toast (the X button), that exact
// message is done -- it must not come back just because whatever triggered
// it (e.g. clicking the mic button again while the underlying Windows
// permission is still off) happens again. Only an explicit close counts:
// a toast that simply times out on its own isn't "I don't want to see
// this again", so it stays eligible to reappear if the same problem
// recurs later.
const dismissedByUser = new Set<string>();

// A caller retrying the same failing action in a tight loop (verified live:
// the dictation mic button did exactly this against a persistent OS-level
// permission error) used to stack an unbounded pile of identical toasts,
// one per attempt, that outlived the screen. An identical (kind, text)
// toast already on screen just gets its dismiss timer restarted instead of
// spawning a duplicate -- one visible message per distinct problem.
function push(kind: Toast['kind'], text: string) {
	if (dismissedByUser.has(`${kind}:${text}`)) return;
	const existing = toasts.find((t) => t.kind === kind && t.text === text);
	const id = existing?.id ?? nextId++;
	if (existing) {
		const oldTimer = timers.get(id);
		if (oldTimer) clearTimeout(oldTimer);
	} else {
		toasts.push({ id, kind, text });
	}
	const timer = setTimeout(() => {
		const i = toasts.findIndex((t) => t.id === id);
		if (i !== -1) toasts.splice(i, 1);
		timers.delete(id);
	}, 4000);
	timers.set(id, timer);
}

export function displaySuccessToast(text: string) {
	push('success', text);
}

export function displayErrorToast(text: string) {
	push('error', text);
}

// A stuck/persistent error (e.g. one that keeps getting re-triggered and
// re-extending its own 4s timer via push's dedup above) had no way to be
// dismissed by hand before this -- explicit request. Also remembers the
// message so it won't come back on its own (see dismissedByUser above).
export function dismissToast(id: number) {
	const timer = timers.get(id);
	if (timer) clearTimeout(timer);
	timers.delete(id);
	const i = toasts.findIndex((t) => t.id === id);
	if (i !== -1) {
		dismissedByUser.add(`${toasts[i].kind}:${toasts[i].text}`);
		toasts.splice(i, 1);
	}
}
