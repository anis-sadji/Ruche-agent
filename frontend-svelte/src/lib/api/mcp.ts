import { api, ApiError } from './client';

// Matches backend-node/mcp/routes.ts + the mcp_servers table. The engine
// (agent/mcp.ts) connects to every enabled, currently-relevant row here via
// the real MCP protocol (@modelcontextprotocol/sdk) on each conversation
// turn. Editing works for a catalog server (Notion, GitHub...) as well as a
// custom one: only its command/args/description/required secrets change,
// its underlying identity (which service it targets, any special wiring
// keyed on that) stays the same. Deleting stays custom-only: removing a
// catalog row would just have it reappear on next restart (backend-node/
// db.ts re-seeds any missing catalog_key), so disabling it is the real,
// persistent way to turn one off.
export type McpServer = {
	name: string;
	transport: 'stdio' | 'sse';
	enabled: boolean;
	source: 'catalog' | 'custom';
	// i18n key (e.g. "MCP$DESC_GITHUB"), present for a catalog row that has no
	// custom description override -- resolve with $_() so the bundled
	// subtitle is translatable across all locales.
	descriptionKey?: string;
	description: string;
	command: string;
	args: string[];
	requiredSecrets: string[];
	// Per-secret help (direct link to where to create it, plus an optional
	// i18n key for a one-sentence detail) -- see backend-node/mcp/marketplace.ts's
	// CatalogServer.secretHelp for the full rationale. Empty for a custom
	// server (nothing to look this up from).
	secretHelp: Record<string, { url?: string; hintKey?: string }>;
};

export type McpServerInput = {
	name: string;
	command: string;
	args: string[];
	description: string;
	requiredSecrets: string[];
};

export function getMcpServers(): Promise<McpServer[]> {
	return api.get('/api/mcp-servers');
}

export function toggleMcpServer(name: string, enabled: boolean) {
	return api.post<{ success: boolean }>(`/api/mcp-servers/${encodeURIComponent(name)}/toggle`, { enabled });
}

export function addCustomMcpServer(input: McpServerInput) {
	return api.post<{ success: boolean; name: string }>('/api/mcp-servers', input);
}

export function updateMcpServer(currentName: string, input: McpServerInput) {
	return api.put<{ success: boolean; name: string }>(`/api/mcp-servers/${encodeURIComponent(currentName)}`, input);
}

export function deleteCustomMcpServer(name: string) {
	return api.delete<{ success: boolean }>(`/api/mcp-servers/${encodeURIComponent(name)}`);
}

// A real, one-off connection attempt (spawn + handshake + list its tools),
// not an HTTP-level success/failure -- the backend always answers 200, the
// actual outcome is in the body, same shape as toggle's own {success}
// response. Can take a few seconds (a real process has to start), the
// caller should show a spinner rather than assume this is instant.
export function testMcpServerConnection(
	name: string
): Promise<{ success: true; toolCount: number } | { success: false; error: string }> {
	return api.post(`/api/mcp-servers/${encodeURIComponent(name)}/test`, {});
}

// Multipart, so this bypasses the JSON-only `api` client helper (same
// reasoning as runtime.ts's uploadFile). Throws ApiError on failure -- the
// backend's message (e.g. "not a valid .mcpb file") is specific to the
// uploaded file itself, not a fixed set of cases, so callers show it as-is
// rather than mapping it to a translated string (same precedent as
// MemoryScreen.svelte's addMemoryEntry error handling).
export async function importMcpbFile(file: File): Promise<{ success: true; name: string; requiredSecrets: string[] }> {
	const formData = new FormData();
	formData.append('file', file);
	const res = await fetch('/api/mcp-servers/import-mcpb', { method: 'POST', body: formData });
	const data = await res.json();
	if (!res.ok) throw new ApiError(res.status, data);
	return data;
}
