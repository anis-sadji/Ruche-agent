// The Node backend serves every conversation's websocket on itself
// (backend-node/websocket.ts), relative to the same host the REST API is
// on -- there is no separate per-conversation sandbox host/port to resolve
// anymore (that whole resolution dance existed only for the old
// Python+sandbox architecture).
export function buildConversationWsUrl(conversationId: string): string {
	const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
	return `${protocol}//${window.location.host}/ws/${conversationId}`;
}
