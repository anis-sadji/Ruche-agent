// Single source of truth for "which screen is showing" -- this app is one
// page (see routes/+page.svelte): there is no SvelteKit routing/URL history
// switching screens anymore, just this store (a plain boolean/string state switch, not routes).
export type View =
	| 'home'
	| 'conversations'
	| 'conversation'
	| 'settings-llm'
	| 'settings-skills'
	| 'settings-memory'
	| 'settings-mcp'
	| 'settings-secrets'
	| 'settings-user'
	| 'settings-application'
	| 'settings-appearance'
	| 'settings-verification';

export const nav = $state<{ view: View; conversationId: string | null }>({
	view: 'home',
	conversationId: null
});

export function navigate(view: View, conversationId: string | null = null): void {
	nav.view = view;
	nav.conversationId = conversationId;
}

export function openConversation(id: string): void {
	navigate('conversation', id);
}
