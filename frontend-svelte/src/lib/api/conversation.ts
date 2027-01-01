import { api } from './client';

// Matches the Node backend's conversations table directly (see
// backend-node/conversations/manager.ts) -- no more sandbox_id/sandbox_status/
// conversation_url/session_api_key: those existed only because the old
// Python backend ran each conversation's agent in its own sandboxed
// process/container that had to be located and woken up separately. The
// Node engine runs in-process, so a conversation IS just this row.
export type ConversationMode = 'auto' | 'plan' | 'modification';

// 'single': one continuous agent loop (today's only historical behavior).
// 'decompose': an upfront Planner pass breaks the request into a short plan
// before the loop runs. 'team': Planner, then the loop as an explicitly
// labeled Executor, then a closing Verifier pass that checks the Executor's
// answer against the plan -- see backend-node/agent/engine.ts's
// OrchestrationMode doc comment for the full explanation.
export type OrchestrationMode = 'single' | 'decompose' | 'team';

export type Conversation = {
	id: string;
	title: string | null;
	llm_profile: string | null;
	execution_status: string;
	mode: ConversationMode;
	orchestration: OrchestrationMode;
	created_at: string;
	updated_at: string;
};

// Creation is a single DB insert (~20ms measured) -- no async provisioning,
// no polling, no task id. The old StartTask/WAITING_FOR_SANDBOX flow doesn't
// exist here because there's no sandbox to wait for.
export function createConversation(): Promise<Conversation> {
	return api.post<Conversation>('/api/conversations', {});
}

export function searchConversations(limit = 20) {
	return api.get<Conversation[]>(`/api/conversations?limit=${limit}`);
}

export function getConversation(id: string): Promise<Conversation> {
	return api.get<Conversation>(`/api/conversations/${id}`);
}

export function deleteConversation(id: string) {
	return api.delete<{ success: boolean }>(`/api/conversations/${id}`);
}

export function updateConversationTitle(id: string, title: string) {
	return api.patch<Conversation>(`/api/conversations/${id}`, { title });
}

// Persisted history -- a plain SQLite read (see conversations/manager.ts
// getEvents), always available immediately regardless of whether anything
// is currently running.
export function getConversationEvents(conversationId: string): Promise<unknown[]> {
	return api.get(`/api/conversations/${conversationId}/events`);
}

// Retargets a running conversation to a different LLM profile, effective
// from the next message -- no need to start a new conversation to switch
// models mid-task.
export function switchConversationProfile(conversationId: string, profile: string): Promise<Conversation> {
	return api.post<Conversation>(`/api/conversations/${conversationId}/profile`, { profile });
}

// Switches how the agent is allowed to act, effective from the next message
// -- see backend-node/conversations/manager.ts's ConversationMode doc
// comment for what each value does.
export function switchConversationMode(conversationId: string, mode: ConversationMode): Promise<Conversation> {
	return api.post<Conversation>(`/api/conversations/${conversationId}/mode`, { mode });
}

// Switches between a single continuous agent and the Planner/Executor/
// Verifier team, effective from the next message -- see OrchestrationMode.
export function switchConversationOrchestration(
	conversationId: string,
	orchestration: OrchestrationMode
): Promise<Conversation> {
	return api.post<Conversation>(`/api/conversations/${conversationId}/orchestration`, { orchestration });
}

// Accepts or rejects the action currently paused in "modification" mode
// (see conversation-events.ts's latestPendingAction).
export function respondToConfirmation(
	conversationId: string,
	accept: boolean,
	options: { actionId?: string; always?: boolean } = {}
): Promise<{ success: boolean }> {
	return api.post<{ success: boolean }>(`/api/conversations/${conversationId}/respond-confirmation`, {
		accept,
		action_id: options.actionId,
		always: options.always
	});
}

// Answers a pending ask_clarifying_question call (see
// conversation-events.ts's pendingQuestion) -- one or more selected option
// labels, in the order picked.
export function respondToQuestion(conversationId: string, answer: string[]): Promise<{ success: boolean }> {
	return api.post<{ success: boolean }>(`/api/conversations/${conversationId}/respond-question`, { answer });
}

// Not a JSON call -- consumed directly as an <a href> so the browser
// handles the zip download/Content-Disposition itself.
export function conversationExportUrl(conversationId: string): string {
	return `/api/conversations/${conversationId}/export`;
}
