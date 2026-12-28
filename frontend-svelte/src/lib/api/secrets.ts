import { api } from './client';

// Matches backend-node/secrets/routes.ts. Values are write-only -- the list
// endpoint only ever returns name + description, never the value back, so
// there's no `value` field to bind on read.
export type SecretInfo = {
	name: string;
	description: string | null;
};

export function getSecrets(): Promise<SecretInfo[]> {
	return api.get('/api/secrets');
}

export function saveSecret(input: { name: string; value: string; description?: string }) {
	return api.post<{ success: boolean; name: string }>('/api/secrets', input);
}

export function deleteSecret(name: string) {
	return api.delete<{ success: boolean }>(`/api/secrets/${encodeURIComponent(name)}`);
}
