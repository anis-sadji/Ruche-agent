import { api } from './client';

// 'ollama'/'local' = local (separate server vs. in-process, node-llama-cpp
// loading a .gguf file straight into this app -- GPU-accelerated
// automatically when available). Every other provider is a cloud API key
// you bring yourself -- 'anthropic' speaks Claude's own wire format, all
// the rest speak the OpenAI-compatible format (see backend-node/agent/
// providers.ts's PROVIDER_BASE_URLS), just at different base URLs. This is a
// curated list of well-known providers (openai, anthropic, mistral, gemini,
// deepseek, moonshot, minimax, glm, nvidia, qwen) plus other well-known
// OpenAI-compatible providers.
export type LlmProvider =
	| 'ollama'
	| 'local'
	| 'anthropic'
	| 'openai'
	| 'gemini'
	| 'groq'
	| 'deepseek'
	| 'mistral'
	| 'openrouter'
	| 'together'
	| 'xai'
	| 'fireworks'
	| 'perplexity'
	| 'cerebras'
	| 'moonshot'
	| 'minimax'
	| 'glm'
	| 'nvidia'
	| 'qwen';

export type LlmProfile = {
	name: string;
	model: string;
	base_url: string | null;
	native_tool_calling: boolean;
	api_key_set: boolean;
	provider: LlmProvider;
};

export type LlmProfilesResponse = {
	profiles: LlmProfile[];
	active_profile: string | null;
};

export function getLlmProfiles(): Promise<LlmProfilesResponse> {
	return api.get('/api/settings/profiles');
}

export function saveLlmProfile(
	name: string,
	data: {
		model: string;
		base_url?: string;
		api_key?: string;
		native_tool_calling?: boolean;
		provider?: LlmProvider;
	}
): Promise<{ success: boolean }> {
	return api.post(`/api/settings/profiles/${encodeURIComponent(name)}`, data);
}

export function activateLlmProfile(name: string): Promise<{ success: boolean }> {
	return api.post(`/api/settings/profiles/${encodeURIComponent(name)}/activate`, {});
}

export function deleteLlmProfile(name: string): Promise<{ success: boolean }> {
	return api.delete(`/api/settings/profiles/${encodeURIComponent(name)}`);
}
