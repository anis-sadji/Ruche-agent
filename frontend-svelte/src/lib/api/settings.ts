import { api } from './client';

// Mirrors backend-node/settings/routes.ts's flat key-value store. Only the
// fields the Svelte app actively reads/writes are typed explicitly;
// everything else round-trips through the index signature so we can grow
// this incrementally screen by screen without breaking the type.
export type MarketplaceRegistration = {
	name: string;
	source: string;
	ref?: string | null;
	repo_path?: string | null;
	auto_load?: boolean;
	scope?: 'instance' | 'org' | 'personal';
};

export type Settings = {
	language: string;
	light_theme_enabled: boolean;
	accent_color_dark: string | null;
	accent_color_light: string | null;
	confirmation_mode: boolean;
	confirm_sensitive_actions: boolean;
	isolate_commands?: boolean;
	// JSON list of tool names.
	always_allowed_tools: string;
	registered_marketplaces?: MarketplaceRegistration[];
	inherited_marketplaces?: MarketplaceRegistration[];
	user_consents_to_analytics?: boolean | null;
	enable_sound_notifications?: boolean;
	email?: string | null;
	disabled_skills?: string[] | null;
	[key: string]: unknown;
};

export type SettingsUpdate = Partial<Settings> & Record<string, unknown>;

export function getSettings() {
	return api.get<Settings>('/api/settings');
}

export function getDockerState() {
	return api.get<{ state: 'ready' | 'stopped' | 'missing' }>('/api/settings/docker');
}

export function saveSettings(update: SettingsUpdate) {
	return api.post<{ message: string }>('/api/settings', update);
}
