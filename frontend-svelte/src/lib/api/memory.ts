import { api } from './client';

// Matches backend-node/memory/routes.ts / agent/memory-store.ts. Global
// (not per-conversation) facts the agent remembers across every
// conversation -- 'user' facts about the person, 'project' facts about
// their work/environment. Created either by the agent itself (via the
// manage_memory tool, on its own judgment) or by hand here.
export type MemoryKind = 'user' | 'project';

export type MemoryEntry = {
	id: number;
	kind: MemoryKind;
	content: string;
	created_at: string;
};

export function getMemoryEntries(): Promise<MemoryEntry[]> {
	return api.get('/api/memory');
}

export function addMemoryEntry(kind: MemoryKind, content: string): Promise<MemoryEntry> {
	return api.post('/api/memory', { kind, content });
}

export function updateMemoryEntry(id: number, content: string): Promise<MemoryEntry> {
	return api.put(`/api/memory/${id}`, { content });
}

export function deleteMemoryEntry(id: number) {
	return api.delete<{ success: boolean }>(`/api/memory/${id}`);
}
