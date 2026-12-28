import { api } from './client';

// Takes effect at the next tool-call/response boundary, not mid-stream --
// see backend-node/conversations/manager.ts's isInterrupted for why.
export function interruptConversation(conversationId: string): Promise<{ success: boolean }> {
	return api.post(`/api/conversations/${conversationId}/interrupt`, {});
}

// Non-image files (images travel inline as base64 data URLs instead --
// see imageToDataUrl) -- saved straight into the conversation's workspace
// directory so the agent's file tools can read them by name. multipart, so
// this bypasses the JSON-only `api` client helper.
export async function uploadFile(conversationId: string, file: File): Promise<string> {
	const formData = new FormData();
	formData.append('file', file);
	const res = await fetch(`/api/conversations/${conversationId}/upload`, {
		method: 'POST',
		body: formData
	});
	if (!res.ok) throw new Error(`Upload failed (${res.status})`);
	const data = await res.json();
	return data.path as string;
}

// Opens a file path mentioned in the chat with its normal Windows default
// app (Excel, Word, Explorer...) -- explicit request: "cliquer sur le
// chemin et ça ouvre le fichier directement". api.post throws (ApiError) on
// a non-2xx response -- path doesn't exist anymore, no registered handler
// -- so the caller can catch that and show a toast instead of silently
// doing nothing.
export function openFile(conversationId: string, path: string): Promise<{ success: true }> {
	return api.post(`/api/conversations/${conversationId}/open-file`, { path });
}

export function imageToDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onloadend = () => resolve(reader.result as string);
		reader.onerror = reject;
		reader.readAsDataURL(file);
	});
}
