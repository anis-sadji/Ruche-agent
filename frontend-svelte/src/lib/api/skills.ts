import { api } from './client';

// Matches the Node backend's skills table directly (see
// backend-node/skills/routes.ts) -- content is injected into every
// conversation's system prompt (see agent/engine.ts's skillsSystemPrompt).
// No detail endpoint needed: content is already inline in the list.
export type Skill = {
	name: string;
	content: string;
	source: 'user' | string;
	enabled: boolean;
};

export function getSkills(): Promise<Skill[]> {
	return api.get('/api/skills');
}

export function createSkill(input: { name: string; content: string }) {
	return api.post<{ success: boolean; name: string }>('/api/skills', input);
}

export function deleteSkill(name: string) {
	return api.delete<{ success: boolean }>(`/api/skills/${encodeURIComponent(name)}`);
}

export function toggleSkill(name: string, enabled: boolean) {
	return api.post<{ success: boolean; name: string; enabled: boolean }>(
		`/api/skills/${encodeURIComponent(name)}/toggle`,
		{ enabled }
	);
}
