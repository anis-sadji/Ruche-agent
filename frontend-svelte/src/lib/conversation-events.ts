// Event model for the conversation WebSocket stream, matching what
// backend-node/agent/engine.ts emits: every event has a `kind` field
// ("MessageEvent", "ActionEvent", "ObservationEvent", "AgentErrorEvent",
// "ConversationStateUpdateEvent", ...). Using `kind` as the primary
// discriminant instead of duck-typing on field presence.
import { marked } from 'marked';
import DOMPurify from 'dompurify';

export type TextPart = { type: 'text'; text: string };

export type ProjetYEvent = Record<string, unknown> & {
	id: string;
	timestamp: string;
	kind: string;
	source: 'agent' | 'user' | 'environment' | 'hook';
};

export function isMessageEvent(e: ProjetYEvent) {
	return e.kind === 'MessageEvent';
}

export function messageRole(e: ProjetYEvent): string | null {
	if (!isMessageEvent(e)) return null;
	const msg = e.llm_message as { role?: string };
	return msg.role ?? null;
}

// The SDK's agent loop (agent.py, response_dispatch.py) reacts to malformed
// LLM turns -- no tool call, an unknown tool name, a bad/missing tool
// parameter, a content-filter block -- by emitting a corrective
// MessageEvent(source="user", llm_message.role="user") right back into the
// conversation, deliberately disguised as a user turn so the LLM treats it
// as a normal conversational nudge and retries. Small local models (which
// frequently emit malformed tool calls) hit these often. The event carries
// no separate "synthetic" flag -- source/role alone can't tell it apart
// from something the person actually typed -- so the only way to catch it
// client-side is recognizing the fixed wording the SDK uses. There is no
// single message: every raise site below produces different, sometimes
// dynamic (tool/parameter names vary), text, so this is a list of stable
// prefixes, not one exact string. Each is tied to its exact SDK source so
// a future SDK bump that changes wording is easy to reconcile:
//   - response_dispatch.py: no tool call in the response
//   - agent.py -> llm/mixins/fn_call_converter.py: FunctionCallValidationError
//     (unknown tool, disallowed/invalid/missing parameter)
//   - agent.py: LLMContentPolicyViolationError (content filter block)
const CORRECTIVE_NUDGE_PREFIXES = [
	'Your last response did not include a function call or a message.',
	'Your previous response was blocked by the ',
	"Function '",
	"Parameter '",
	'Missing required parameters for function '
];

export function isCorrectiveNudge(e: ProjetYEvent): boolean {
	if (!isMessageEvent(e) || messageRole(e) !== 'user') return false;
	const text = messageText(e).trim();
	return CORRECTIVE_NUDGE_PREFIXES.some((prefix) => text.startsWith(prefix));
}

export function messageText(e: ProjetYEvent): string {
	if (!isMessageEvent(e)) return '';
	const msg = e.llm_message as { content?: TextPart[] };
	return (msg.content ?? [])
		.filter((c) => c.type === 'text')
		.map((c) => c.text)
		.join('\n');
}

export function messageImages(e: ProjetYEvent): string[] {
	if (!isMessageEvent(e)) return [];
	const msg = e.llm_message as { content?: { type: string; image_urls?: string[] }[] };
	return (msg.content ?? []).filter((c) => c.type === 'image').flatMap((c) => c.image_urls ?? []);
}

export type MessageFile = { path: string; name: string };

export function messageFiles(e: ProjetYEvent): MessageFile[] {
	if (!isMessageEvent(e)) return [];
	const msg = e.llm_message as { content?: { type: string; path?: string; name?: string }[] };
	return (msg.content ?? [])
		.filter((c) => c.type === 'file' && c.path && c.name)
		.map((c) => ({ path: c.path as string, name: c.name as string }));
}

// A ```mermaid fence's raw DSL ("graph TD; A[...] --- B[...]; style A
// fill:#FFD700...") only means anything inside this app's own renderer --
// pasted into Word/e-mail/a chat app it reads as pure gibberish (verified
// live), so both clipboard conversions below replace each fence with a
// short human-readable placeholder before anything else.
function stripMermaidFences(text: string): string {
	return text.replace(/```mermaid[^\n]*\n[\s\S]*?```/g, '[Diagramme]');
}

// Rich-text clipboard payload -- real <strong>/<ol>/<li>/etc, so pasting
// into Word/Gmail/Outlook/Slack shows actual bold text and lists instead of
// literal markdown syntax. See ConversationEvent.svelte's copyMessage,
// which writes this alongside textForClipboardPlainText via ClipboardItem
// so the paste target picks whichever it understands.
export function textForClipboardHtml(text: string): string {
	marked.setOptions({ breaks: true, gfm: true });
	return DOMPurify.sanitize(marked.parse(stripMermaidFences(text), { async: false }) as string);
}

// Plain-text fallback for paste targets that don't accept HTML off the
// clipboard -- verified live that handing over the raw markdown source
// (writeText() alone, the old behavior) reads as "asterisks and pound signs
// everywhere" once pasted somewhere that doesn't parse markdown itself.
// Not a full CommonMark-accurate stripper, just enough that **bold**,
// # headers, and `code` read as normal prose instead of syntax noise.
export function textForClipboardPlainText(text: string): string {
	return stripMermaidFences(text)
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/\*\*(.+?)\*\*/g, '$1')
		.replace(/__(.+?)__/g, '$1')
		.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, '$1')
		.replace(/(?<!_)_([^_\n]+?)_(?!_)/g, '$1')
		.replace(/`([^`]+?)`/g, '$1')
		.replace(/^\s*[-*+]\s+/gm, '• ');
}

export function isActionEvent(e: ProjetYEvent) {
	return e.kind === 'ActionEvent';
}

export function actionThought(e: ProjetYEvent): string {
	const thought = e.thought as TextPart[] | undefined;
	return (thought ?? [])
		.filter((c) => c.type === 'text')
		.map((c) => c.text)
		.join('\n');
}

export function actionSummary(e: ProjetYEvent): string {
	if (typeof e.summary === 'string' && e.summary) return e.summary;
	const action = e.action as Record<string, unknown> | undefined;
	if (!action) return String(e.tool_name ?? '');
	// Most tools carry a single obvious "headline" field -- fall back to a
	// compact dump of the rest for anything unrecognized.
	for (const key of ['command', 'path', 'query', 'url', 'code']) {
		if (typeof action[key] === 'string') return action[key] as string;
	}
	return String(e.tool_name ?? '');
}

export function isObservationEvent(e: ProjetYEvent) {
	return e.kind === 'ObservationEvent';
}

// The action currently awaiting user confirmation, when the conversation's
// execution_status is "waiting_for_confirmation" -- the last ActionEvent in
// the stream (SDK pauses right after emitting it, before observing).
export function latestPendingAction(events: ProjetYEvent[]): ProjetYEvent | null {
	for (let i = events.length - 1; i >= 0; i -= 1) {
		if (isActionEvent(events[i])) return events[i];
	}
	return null;
}

export type PendingQuestionOption = { label: string; description?: string };
export type PendingQuestion = { question: string; options: PendingQuestionOption[]; multiSelect: boolean };

// The pending ActionEvent's `action` field is the raw ask_clarifying_question
// tool-call arguments spread in (see engine.ts's ActionEvent shape) -- pulled
// out here rather than read ad hoc in the component, same pattern as every
// other pure extraction helper in this file.
export function pendingQuestion(e: ProjetYEvent): PendingQuestion | null {
	if (e.tool_name !== 'ask_clarifying_question') return null;
	const action = e.action as Record<string, unknown> | undefined;
	if (!action || typeof action.question !== 'string' || !Array.isArray(action.options)) return null;
	return {
		question: action.question,
		options: (action.options as PendingQuestionOption[]).filter((o) => typeof o?.label === 'string'),
		multiSelect: action.multiSelect === true
	};
}

export function isHighRisk(e: ProjetYEvent): boolean {
	return e.security_risk === 'HIGH';
}

export function observationText(e: ProjetYEvent): string {
	const obs = e.observation as Record<string, unknown> | undefined;
	if (!obs) return '';
	if (Array.isArray(obs.content)) {
		return (obs.content as TextPart[])
			.filter((c) => c.type === 'text')
			.map((c) => c.text)
			.join('\n');
	}
	if (typeof obs.output === 'string') return obs.output;
	return '';
}

// Direct, external image URLs from a search_images tool call (tools.ts emits
// one `IMAGE_URL: <url>` marker per result). Pure extraction only -- these
// URLs point straight at the source site, no local file/conversationId
// involved, unlike extractScreenshotPath below.
export function extractSearchImageUrls(observation: ProjetYEvent | null): string[] {
	if (!observation) return [];
	return [...observationText(observation).matchAll(/IMAGE_URL: (\S+)/g)].map((m) => m[1]);
}

// take_screenshot never takes a `path` argument (see tools.ts) -- its only
// record of where the file landed is in the observation text itself
// ("Screenshot saved to <path>"). This only recovers the raw filesystem
// path; turning it into something an <img> can load needs conversationId
// (via this app's own /download endpoint), so that part stays at the call
// site rather than here.
export function extractScreenshotPath(observation: ProjetYEvent | null): string | null {
	if (!observation) return null;
	const match = observationText(observation).match(/Screenshot saved to (.+)$/);
	return match?.[1]?.trim() || null;
}

// Bug found live 2026-08-14, DB-confirmed: create_chart/create_infographic's
// own `action.path` argument is whatever the model actually typed -- since
// the system prompt now tells it to prefer a bare filename so this app's
// own Ruche auto-categorization can redirect it (see resolveInWorkspace),
// that's routinely just "infographie_performance.png", not the real
// resolved location ("Desktop/ruche/graphiques/infographie_performance.png"
// in this case). The download/preview URL built straight from that bare
// name 404s (looks inside the conversation's own workspace folder, where
// the file was never written), so the <img> silently failed to load --
// exactly the reported "l'infographie n'est pas visible". The tool's own
// success text always carries the REAL resolved path it actually wrote to
// (see tools.ts's createChart/createInfographic), so that's the one to
// parse out -- same "read it back out of the observation" approach
// extractScreenshotPath above already uses for take_screenshot.
export function extractDeliverablePath(observation: ProjetYEvent | null): string | null {
	if (!observation) return null;
	const match = observationText(observation).match(/(?:Created|Regenerated) the (?:chart|infographic) at "(.+?)"/);
	return match?.[1]?.trim() || null;
}

export function isAgentErrorEvent(e: ProjetYEvent) {
	return e.kind === 'AgentErrorEvent';
}

export function isConversationStateUpdateEvent(e: ProjetYEvent) {
	return e.kind === 'ConversationStateUpdateEvent';
}

export function isErrorEvent(e: ProjetYEvent) {
	return e.kind === 'ConversationErrorEvent' || e.kind === 'ServerErrorEvent';
}

export type ExecutionStatus =
	| 'idle'
	| 'running'
	| 'paused'
	| 'waiting_for_confirmation'
	| 'waiting_for_answer'
	| 'finished'
	| 'error'
	| 'stuck';

// Reads whichever shape the update carries (full snapshot vs. a bare status
// string patch) -- see ConversationStateUpdateEvent in the old app.
export function extractExecutionStatus(e: ProjetYEvent): ExecutionStatus | null {
	if (!isConversationStateUpdateEvent(e)) return null;
	const key = e.key;
	const value = e.value;
	if (key === 'execution_status' && typeof value === 'string') return value as ExecutionStatus;
	if (
		key === 'full_state' &&
		typeof value === 'object' &&
		value !== null &&
		'execution_status' in value
	) {
		return (value as { execution_status: ExecutionStatus }).execution_status;
	}
	return null;
}

// Should this raw event even be kept/rendered? Filters out event kinds this
// simplified renderer has no representation for (hooks, condensation,
// streaming deltas -- the final MessageEvent supersedes those anyway).
export function isRenderable(e: ProjetYEvent): boolean {
	return (
		isMessageEvent(e) ||
		isActionEvent(e) ||
		isObservationEvent(e) ||
		isAgentErrorEvent(e) ||
		isErrorEvent(e)
	);
}

export type IconName = 'terminal' | 'file' | 'globe' | 'wrench' | 'image';

// Maps a tool/action "kind" to one of the handful of icons the chat screen
// has, so a bash call reads differently at a glance from a file edit or a
// browser action -- purely cosmetic grouping, not a full 1:1 tool registry.
export function iconForAction(e: ProjetYEvent): IconName {
	const action = e.action as Record<string, unknown> | undefined;
	const kind = (action?.kind as string) ?? '';
	const name = String(e.tool_name ?? '').toLowerCase();
	if (kind.includes('Bash') || kind.includes('Terminal') || name.includes('bash') || name.includes('terminal'))
		return 'terminal';
	if (kind.includes('Browser') || name.includes('browser')) return 'globe';
	if (name === 'take_screenshot' || name === 'create_chart' || name === 'create_infographic' || name === 'search_images')
		return 'image';
	if (
		kind.includes('File') ||
		kind.includes('Editor') ||
		name.includes('file') ||
		name.includes('edit') ||
		name.includes('excel') ||
		name.includes('word') ||
		name.includes('pdf')
	)
		return 'file';
	return 'wrench';
}

// Pairs each ActionEvent with the ObservationEvent that answers it
// (observation.action_id === action.id), so the chat renders one "did X,
// got Y" card instead of two disconnected blocks -- matches how the tool
// call actually reads in the old app.
export type RenderItem =
	| { kind: 'message'; event: ProjetYEvent }
	| { kind: 'action'; event: ProjetYEvent; observation: ProjetYEvent | null }
	| { kind: 'error'; event: ProjetYEvent };

// --- Side-panel derivations (Terminal / Browser / Planner / Tasks tabs) ---
// These all derive straight from the same event list the chat renders, no
// separate subscriptions needed -- matches how the old app's tab content
// reads from the same event store.

function actionKind(e: ProjetYEvent): string {
	return ((e.action as Record<string, unknown> | undefined)?.kind as string) ?? '';
}

function observationKind(e: ProjetYEvent): string {
	return ((e.observation as Record<string, unknown> | undefined)?.kind as string) ?? '';
}

export function isBashAction(e: ProjetYEvent) {
	return isActionEvent(e) && ['ExecuteBashAction', 'TerminalAction'].includes(actionKind(e));
}

export function isBashObservation(e: ProjetYEvent) {
	return (
		isObservationEvent(e) && ['ExecuteBashObservation', 'TerminalObservation'].includes(observationKind(e))
	);
}

export type TerminalLine = { type: 'input' | 'output'; text: string };

export function extractTerminalLines(events: ProjetYEvent[]): TerminalLine[] {
	const lines: TerminalLine[] = [];
	for (const e of events) {
		if (isBashAction(e)) {
			const command = (e.action as Record<string, unknown>).command;
			if (typeof command === 'string') lines.push({ type: 'input', text: command });
		} else if (isBashObservation(e)) {
			const text = observationText(e);
			if (text) lines.push({ type: 'output', text });
		}
	}
	return lines;
}

export function isBrowserObservation(e: ProjetYEvent) {
	return isObservationEvent(e) && observationKind(e) === 'BrowserObservation';
}

export function isBrowserNavigateAction(e: ProjetYEvent) {
	return isActionEvent(e) && actionKind(e) === 'BrowserNavigateAction';
}

export type BrowserState = { url: string | null; screenshot: string | null };

export function extractBrowserState(events: ProjetYEvent[]): BrowserState {
	let url: string | null = null;
	let screenshot: string | null = null;
	for (const e of events) {
		if (isBrowserNavigateAction(e)) {
			const next = (e.action as Record<string, unknown>).url;
			if (typeof next === 'string') url = next;
		} else if (isBrowserObservation(e)) {
			const obs = e.observation as Record<string, unknown>;
			if (typeof obs.screenshot_data === 'string') screenshot = obs.screenshot_data;
		}
	}
	return { url, screenshot };
}

export function isPlanningFileObservation(e: ProjetYEvent) {
	return isObservationEvent(e) && observationKind(e) === 'PlanningFileEditorObservation';
}

// Latest PLAN.md path referenced by the agent, if any -- the caller fetches
// its content via the /file endpoint (this module has no API access).
export function latestPlanFilePath(events: ProjetYEvent[]): string | null {
	for (let i = events.length - 1; i >= 0; i -= 1) {
		if (isPlanningFileObservation(events[i])) {
			const path = (events[i].observation as Record<string, unknown>).path;
			if (typeof path === 'string' && path.toUpperCase().endsWith('PLAN.MD')) return path;
		}
	}
	return null;
}

export type TaskListItem = { title: string; status: 'todo' | 'in_progress' | 'done'; notes?: string };

export function latestTaskList(events: ProjetYEvent[]): TaskListItem[] {
	for (let i = events.length - 1; i >= 0; i -= 1) {
		const e = events[i];
		if (isObservationEvent(e) && observationKind(e) === 'TaskTrackerObservation') {
			const obs = e.observation as Record<string, unknown>;
			if (obs.command === 'plan' && Array.isArray(obs.task_list)) {
				return obs.task_list as TaskListItem[];
			}
		}
	}
	return [];
}

export function buildRenderItems(events: ProjetYEvent[]): RenderItem[] {
	const items: RenderItem[] = [];
	const actionItemById = new Map<string, RenderItem & { kind: 'action' }>();

	for (const e of events) {
		if (isMessageEvent(e)) {
			items.push({ kind: 'message', event: e });
		} else if (isActionEvent(e)) {
			const item: RenderItem & { kind: 'action' } = { kind: 'action', event: e, observation: null };
			items.push(item);
			actionItemById.set(e.id, item);
		} else if (isObservationEvent(e)) {
			const parent = actionItemById.get(e.action_id as string);
			if (parent) {
				parent.observation = e;
			} else {
				// No matching action in this session (e.g. history replay edge
				// case) -- still show the result rather than dropping it.
				items.push({ kind: 'action', event: e, observation: e });
			}
		} else if (isAgentErrorEvent(e) || isErrorEvent(e)) {
			items.push({ kind: 'error', event: e });
		}
	}
	return items;
}

export type ActionRenderItem = RenderItem & { kind: 'action' };

// One further pass over buildRenderItems' output: consecutive 'action' items
// (the tool calls a turn made between one user message and its final answer)
// collapse into a single group, so the chat shows one unobtrusive "N steps"
// strip instead of a whole stack of always-visible tool cards. Someone who
// wants to see what actually ran still can -- unfolding the strip reveals
// the same per-action cards ConversationEvent already renders, each with its
// own further expand for the raw command/output -- but nothing technical is
// on screen unless they asked for it. Messages and errors are never grouped:
// an error in particular must stay visible, not buried behind a fold.
export type GroupedRenderItem =
	| { kind: 'message'; event: ProjetYEvent }
	| { kind: 'error'; event: ProjetYEvent }
	| { kind: 'action-group'; id: string; actions: ActionRenderItem[] };

export function groupRenderItems(items: RenderItem[]): GroupedRenderItem[] {
	const grouped: GroupedRenderItem[] = [];
	for (const item of items) {
		if (item.kind === 'action') {
			const last = grouped[grouped.length - 1];
			if (last?.kind === 'action-group') {
				last.actions.push(item);
			} else {
				grouped.push({ kind: 'action-group', id: item.event.id as string, actions: [item] });
			}
		} else {
			grouped.push(item);
		}
	}
	return grouped;
}
