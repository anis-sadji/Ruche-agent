import { buildConversationWsUrl } from './websocket-url';
import { api } from './api/client';
import {
	isRenderable,
	isConversationStateUpdateEvent,
	isMessageEvent,
	messageText,
	extractExecutionStatus,
	type ProjetYEvent,
	type ExecutionStatus
} from './conversation-events';

export type ConnectionState = 'connecting' | 'open' | 'closed';

// Kept in sync with backend-node/agent/engine.ts's THOUGHT_TAG_NAMES --
// different models/quantizations name their raw reasoning block differently
// (<thought>, <thinking>, <think> all seen in the wild), and this streaming
// preview needs to hide all of them the same way the backend's own
// final-text stripping does, not just the one first observed.
const THOUGHT_TAGS = ['thought', 'thinking', 'think'];

function findThoughtTag(text: string): { tag: string; start: number } | null {
	let best: { tag: string; start: number } | null = null;
	for (const tag of THOUGHT_TAGS) {
		const start = text.indexOf(`<${tag}>`);
		if (start !== -1 && (best === null || start < best.start)) best = { tag, start };
	}
	return best;
}

// Owns the live WebSocket for one conversation: connects, accumulates the
// (renderable) event stream, tracks agent execution status, and sends
// messages -- falling back to the server-side pending-message queue when
// the socket isn't open yet (same as the old app's
// ConversationWebSocketProvider, minus sub-conversation/planning-agent
// support and the terminal/browser/metrics side-stores, which this
// simplified renderer doesn't have yet).
export class ConversationSocket {
	events = $state<ProjetYEvent[]>([]);
	status = $state<ExecutionStatus>('idle');
	connectionState = $state<ConnectionState>('connecting');
	// True from the moment a message is sent until the agent gives any sign
	// of life (a streaming delta or an agent event) -- lets the UI show the
	// typing indicator immediately instead of waiting for the server's
	// status=running round trip.
	awaitingResponse = $state(false);
	// Live LLM output, accumulated from StreamingDeltaEvents. These are
	// transient (never persisted, superseded by the final MessageEvent /
	// ActionEvent of the turn -- see the SDK's StreamingDeltaEvent), so they
	// never enter `events`; the UI renders them as an in-progress assistant
	// bubble that the final event replaces.
	streamingText = $state('');
	streamingReasoning = $state('');

	#ws: WebSocket | null = null;
	#conversationId: string;
	#seenIds = new Set<string>();
	#echoSeq = 0;
	// Explicit bug report ("l'api ne marche pas") root-caused to this: there
	// was no reconnect logic at all -- onclose just recorded 'closed' and
	// stopped. ANY disconnect (a backend restart, a network blip, the laptop
	// sleeping) left the tab silently dead: sending still worked (send()'s
	// HTTP fallback below), the backend still processed it, but nothing ever
	// streamed back, which read as "stuck on Réflexion..." forever with no
	// error, indistinguishable from a genuine hang. #reconnectAttempt drives
	// exponential backoff (capped); #intentionallyClosed is set only by the
	// public close() below, so a deliberate teardown (leaving the
	// conversation) never triggers a reconnect.
	#reconnectAttempt = 0;
	#intentionallyClosed = false;
	#reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	// Messages sent while the socket is still CONNECTING, flushed on open.
	// This must NOT fall through to the server's pending-messages queue: the
	// app-server only drains that queue at the end of a conversation's
	// *initial start task* (_process_pending_messages in
	// live_status_app_conversation_service.py) -- a message queued there for
	// an already-started conversation is simply never delivered.
	#outbox: string[] = [];

	// initialEvents: already-fetched history from the app-server's persisted
	// event store (getConversationEvents) -- rendered immediately, before
	// this socket has even connected. The socket itself no longer replays
	// history by default (resend_all=false, see websocket-url.ts): it only
	// streams events from connection time forward, deduped against
	// initialEvents by id in case the two sources briefly overlap.
	//
	// resendAll: for a conversation that just finished being created (with
	// an initial message), that first message was already recorded on the
	// sandbox *before* this socket connects, and the persisted event store
	// only flushes on a delay (its webhook batches, up to ~30s) -- so
	// neither source has it yet. Replay is cheap for a conversation this
	// young (a handful of events), so callers pass true here specifically
	// for that transition to avoid the message appearing to vanish.
	// initialStatus: the conversation row's own execution_status (from
	// getConversation), not derived from the event stream -- ConversationStateUpdateEvent
	// is deliberately never persisted as a row in `events` (manager.ts's
	// #persist writes it straight to the conversations table instead), so the
	// history-scan below never actually finds anything and this socket always
	// started at the hardcoded 'idle' default regardless of whether a turn
	// was still genuinely running. That's the bug behind "I lose my place if
	// I leave mid-reply and come back" -- the turn kept running server-side
	// the whole time (nothing here ever stopped it), but the UI reset to
	// looking idle on reconnect and only popped in the finished answer once
	// it landed, with no visible sign anything was still in progress in
	// between. Seeding real status here fixes the appearance, not the
	// generation itself (which was never actually interrupted).
	constructor(conversationId: string, initialEvents: ProjetYEvent[] = [], initialStatus?: ExecutionStatus) {
		this.#conversationId = conversationId;
		for (const event of initialEvents) {
			if (typeof event.id === 'string') this.#seenIds.add(event.id);
		}
		this.events = initialEvents;
		if (initialStatus) {
			this.status = initialStatus;
		} else {
			for (let i = initialEvents.length - 1; i >= 0; i--) {
				const status = extractExecutionStatus(initialEvents[i]);
				if (status) {
					this.status = status;
					break;
				}
			}
		}
		const url = buildConversationWsUrl(conversationId);
		this.#connect(url);
	}

	#connect(url: string) {
		this.connectionState = 'connecting';
		const ws = new WebSocket(url);
		this.#ws = ws;

		ws.onopen = () => {
			this.connectionState = 'open';
			const wasReconnect = this.#reconnectAttempt > 0;
			this.#reconnectAttempt = 0;
			for (const payload of this.#outbox) ws.send(payload);
			this.#outbox = [];
			// The new socket only streams events from THIS moment forward (same
			// as a first connect) -- anything that happened server-side during
			// the gap (a message processed, a turn that finished or errored)
			// would otherwise just be missing, with no sign it ever happened.
			if (wasReconnect) void this.#resyncAfterReconnect();
		};
		ws.onclose = () => {
			this.connectionState = 'closed';
			this.#scheduleReconnect(url);
		};
		ws.onerror = () => {
			this.connectionState = 'closed';
			// A WebSocket's own 'close' event always follows 'error' -- the
			// reconnect is scheduled there, not duplicated here.
		};
		ws.onmessage = (msg) => {
			let event: ProjetYEvent;
			try {
				event = JSON.parse(msg.data);
			} catch {
				return;
			}
			if (typeof event.id === 'string') {
				if (this.#seenIds.has(event.id)) return;
				this.#seenIds.add(event.id);
			}
			if (event.kind === 'StreamingDeltaEvent') {
				this.awaitingResponse = false;
				if (typeof event.content === 'string') this.streamingText += event.content;
				if (typeof event.reasoning_content === 'string')
					this.streamingReasoning += event.reasoning_content;
				return;
			}
			if (isConversationStateUpdateEvent(event)) {
				const status = extractExecutionStatus(event);
				if (status) {
					this.status = status;
					// A turn can die without any agent event (e.g. straight to
					// error) -- don't leave the typing indicator spinning. But
					// 'idle' must NOT clear it: the state snapshot sent right
					// after the socket opens is idle, and it races with the
					// just-flushed outbound message -- exactly the moment the
					// indicator is bridging.
					if (status !== 'running' && status !== 'idle') this.awaitingResponse = false;
				}
			}
			if (isRenderable(event)) {
				if (event.source === 'agent') {
					// The turn's real event has landed -- it supersedes whatever
					// the streaming bubble was showing.
					this.awaitingResponse = false;
					this.streamingText = '';
					this.streamingReasoning = '';
				}
				if (isMessageEvent(event) && event.source === 'user') {
					// The server's copy of a message we echoed locally: swap the
					// echo out (matched by text -- corrective nudges are also
					// user MessageEvents but carry different text, so they never
					// steal an echo).
					const text = messageText(event);
					const echoIndex = this.events.findIndex(
						(e) => e.id.startsWith('local-echo-') && messageText(e) === text
					);
					if (echoIndex !== -1) this.events.splice(echoIndex, 1);
				}
				this.events.push(event);
			}
		};
	}

	async send(
		text: string,
		imageDataUrls: string[] = [],
		files: { path: string; name: string }[] = []
	): Promise<{ queued: boolean }> {
		const content: Record<string, unknown>[] = [{ type: 'text', text }];
		if (imageDataUrls.length) content.push({ type: 'image', image_urls: imageDataUrls });
		for (const f of files) content.push({ type: 'file', path: f.path, name: f.name });
		const message = { role: 'user', content };
		// A message sent while the agent is already busy on a previous turn
		// gets queued server-side (see manager.ts's #messageQueues) instead of
		// starting immediately. Tag the echo so the UI can show that plainly --
		// without this it looked identical to a message about to be answered,
		// which read as "stuck" and led people to resend the same text.
		const willQueue = this.status === 'running' || this.awaitingResponse;
		// Echo the message into the stream before any network happens, so the
		// sent bubble (and the typing indicator, via awaitingResponse) appear
		// the instant the person hits send. The server's own copy of this
		// event replaces the echo when it arrives (see onmessage).
		const echo = {
			id: `local-echo-${++this.#echoSeq}`,
			timestamp: new Date().toISOString(),
			kind: 'MessageEvent',
			source: 'user',
			llm_message: { role: 'user', content },
			queued: willQueue
		} as ProjetYEvent;
		this.events.push(echo);
		this.awaitingResponse = true;
		try {
			if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
				this.#ws.send(JSON.stringify(message));
				return { queued: false };
			}
			if (this.#ws && this.#ws.readyState === WebSocket.CONNECTING) {
				// Opening takes tens of ms against the local agent-server --
				// hold the message here and onopen flushes it (see #outbox for
				// why the server-side queue is not an option).
				this.#outbox.push(JSON.stringify(message));
				return { queued: false };
			}
			await api.post(`/api/conversations/${this.#conversationId}/messages`, { text });
			return { queued: true };
		} catch (e) {
			// Send failed: take the echo back so the UI doesn't show a message
			// the agent never received.
			const echoIndex = this.events.findIndex((ev) => ev.id === echo.id);
			if (echoIndex !== -1) this.events.splice(echoIndex, 1);
			this.awaitingResponse = false;
			throw e;
		}
	}

	// Called right when Stop is clicked (see ConversationScreen's handleStop)
	// -- clears the "waiting" UI state immediately, without waiting for the
	// server's idle confirmation. The onmessage handler above deliberately
	// does NOT clear awaitingResponse on an 'idle' status update (that value
	// also arrives as part of the initial post-connect snapshot, which can
	// race with a just-sent message and would otherwise flicker the typing
	// indicator off right after sending) -- so a Stop-triggered idle would
	// otherwise leave the dots spinning forever with nothing left running.
	stopWaiting(): void {
		this.awaitingResponse = false;
		this.streamingText = '';
		this.streamingReasoning = '';
	}

	// Streamed content with prompt-based tool-call markup and raw reasoning
	// blocks cut off before it ever reaches the screen. Models without native
	// tool calling (see engine.ts's promptBasedToolInstructions) emit the
	// call as a literal fenced ```tool_call {...}``` JSON block mid-stream;
	// the final ActionEvent renders it properly once the turn completes, so
	// showing the raw block while it's still arriving would just be a JSON
	// dump flashing in the chat. Some models (verified live: Gemma) prefix
	// their answer with a raw reasoning block as part of the actual message
	// content, not a separate reasoning field -- engine.ts's stripThoughtTags
	// already strips this from the persisted final message (same tag list
	// kept in sync with THOUGHT_TAGS below -- <thought>/<thinking>/<think>,
	// different models use different names for this), but that only ever
	// touched the saved text; every token of the thought still streamed to
	// the screen first and was gone by the time the final, clean message
	// replaced it, which is exactly backwards for an app aimed at
	// non-developers who were never supposed to see raw reasoning tags at
	// all, live or not.
	get streamingDisplayText() {
		let text = this.streamingText;
		const found = findThoughtTag(text);
		if (found) {
			const closeTag = `</${found.tag}>`;
			const thoughtEnd = text.indexOf(closeTag, found.start);
			text =
				thoughtEnd === -1
					? text.slice(0, found.start) // still inside the thought -- show nothing of it yet
					: text.slice(0, found.start) + text.slice(thoughtEnd + closeTag.length);
		}
		// A second, orphaned closing tag can still be left over after the one
		// real block above is removed (verified live: a model emitted
		// "<thought>...</thought>Answer.</thought>", a malformed extra
		// </thought> with nothing to pair it with) -- same fixup as
		// engine.ts's stripThoughtTags for the persisted text, applied here
		// too so the live preview doesn't show it either.
		for (const tag of THOUGHT_TAGS) {
			text = text.replaceAll(`</${tag}>`, '');
		}
		const cut = text.indexOf('```tool_call');
		return (cut === -1 ? text : text.slice(0, cut)).trim();
	}

	// True while tokens are actively arriving but streamingDisplayText is
	// still hiding all of them inside an unclosed reasoning tag -- lets the
	// UI show a distinct "thinking" indicator instead of either the raw
	// reasoning text (never, see streamingDisplayText) or a generic "waiting
	// for the first token" spinner that looks identical whether the model
	// has been silently reasoning for 1 second or 30.
	get isThinking() {
		const found = findThoughtTag(this.streamingText);
		if (!found) return false;
		return this.streamingText.indexOf(`</${found.tag}>`, found.start) === -1;
	}

	#scheduleReconnect(url: string) {
		if (this.#intentionallyClosed || this.#reconnectTimer) return;
		// 1s, 2s, 4s, 8s, capped at 15s -- fast enough that a brief blip (a dev
		// server restart, a momentary network drop) recovers almost instantly,
		// bounded enough not to hammer a server that's genuinely down.
		const delay = Math.min(1000 * 2 ** this.#reconnectAttempt, 15000);
		this.#reconnectAttempt++;
		this.#reconnectTimer = setTimeout(() => {
			this.#reconnectTimer = null;
			this.#connect(url);
		}, delay);
	}

	// Best-effort: a failed resync just means the gap stays unfilled until
	// the next real-time event arrives normally, not a thrown error the
	// caller has to handle.
	async #resyncAfterReconnect(): Promise<void> {
		try {
			const [conversation, events] = await Promise.all([
				api.get<{ execution_status: ExecutionStatus }>(`/api/conversations/${this.#conversationId}`),
				api.get<ProjetYEvent[]>(`/api/conversations/${this.#conversationId}/events`)
			]);
			this.status = conversation.execution_status;
			if (conversation.execution_status !== 'running') this.awaitingResponse = false;
			for (const event of events) {
				if (typeof event.id === 'string') {
					if (this.#seenIds.has(event.id)) continue;
					this.#seenIds.add(event.id);
				}
				this.events.push(event);
			}
		} catch {
			// See doc comment above.
		}
	}

	close() {
		this.#intentionallyClosed = true;
		if (this.#reconnectTimer) {
			clearTimeout(this.#reconnectTimer);
			this.#reconnectTimer = null;
		}
		this.#ws?.close();
	}
}
