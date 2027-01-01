import { randomUUID } from 'crypto';
import { alwaysAllowTool, type ApprovalRequest } from '../agent/approvals';
import { foldersNamedIn } from '../agent/everyday-commands';
import { createConversationTaintState } from '../agent/outside-influence';
import path from 'path';
import fs from 'fs';
import { WebSocket } from 'ws';
import { db } from '../db';
import { tryDecryptSecret } from '../secrets/crypto';
import { runAgentTurn, type ChatMessage, type EmittedEvent, type OrchestrationMode } from '../agent/engine';
import { PROVIDER_BASE_URLS, type Provider } from '../agent/providers';
import { condenseHistoryIfNeeded } from '../agent/condenser';
import { closeMcpConnectionsForConversation } from '../agent/mcp';
import { DATA_DIR } from '../data-dir';

const workspacesRoot = path.join(DATA_DIR, 'workspaces');

// 'auto': the agent acts freely, no confirmation gate (today's only
// behavior, still the default). 'plan': the agent must not call any tool at
// all -- it can only describe what it would do, in plain text (like Claude
// Code's own Plan Mode). 'modification': every tool call pauses for
// accept/reject, regardless of the old global confirmation_mode setting
// (like Claude Code's default "ask before edits").
export type ConversationMode = 'auto' | 'plan' | 'modification';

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

function workspaceDir(id: string): string {
  const dir = path.join(workspacesRoot, id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getWorkspaceDir(id: string): string {
  return workspaceDir(id);
}

class ConversationManager {
  #sockets = new Map<string, Set<WebSocket>>();
  // One AbortController per conversation's currently-running turn -- created
  // fresh in #processMessage, aborted by interrupt() below, and threaded
  // into runAgentTurn so a Stop click kills the in-flight LLM request or
  // running shell command immediately instead of only taking effect at the
  // next loop boundary. engine.ts's loop also checks this same signal's
  // `.aborted` directly between turns as a defensive fallback -- there used
  // to be a SEPARATE `#interrupted` Set for that (consumed-once per read),
  // but it could leak past the turn it was meant for: if a turn's abort took
  // effect via the in-flight fetch/tool throwing rather than by that check
  // being reached, the flag sat unconsumed until the NEXT, unrelated
  // message's turn hit the same check first and wrongly threw "Interrupted
  // by user" on a message nobody stopped (verified live). A fresh
  // AbortController per turn can't leak that way -- removed the Set
  // entirely in favor of just passing this signal through.
  #abortControllers = new Map<string, AbortController>();

  interrupt(id: string): void {
    this.#abortControllers.get(id)?.abort();
  }

  // One pending resolver per conversation -- the engine awaits this while
  // paused on a tool call in confirmation mode; respondToConfirmation
  // resolves it from the REST endpoint the frontend's accept/reject buttons
  // call.
  #confirmationResolvers = new Map<
    string,
    { actionId: string; request: ApprovalRequest; resolve: (accepted: boolean) => void }
  >();

  // Guards against a second message re-entering runAgentTurn while the first
  // is still in flight (e.g. user hits send twice, or sends while the agent
  // is mid-tool-call) -- without this, two concurrent turns would race on
  // the same conversation's message history and DB rows. Mirrors the old
  // backend's pending_message_service: queue while busy (capped), auto-drain
  // in order once the current turn finishes.
  static MAX_QUEUED_MESSAGES = 10;
  #runningTurns = new Set<string>();
  #messageQueues = new Map<string, { text: string; images: string[]; files: { path: string; name: string }[] }[]>();

  // Stopping the conversation answers "no": otherwise the turn would wait for
  // ever and the conversation would stay busy.
  waitForConfirmation(id: string, actionId: string, request: ApprovalRequest, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(false);
      const onAbort = () => {
        this.#confirmationResolvers.delete(id);
        resolve(false);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.#confirmationResolvers.set(id, {
        actionId,
        request,
        resolve: (accepted) => {
          signal.removeEventListener('abort', onAbort);
          resolve(accepted);
        }
      });
    });
  }

  // actionId: a late or double click must not approve the following action.
  respondToConfirmation(id: string, accepted: boolean, options: { actionId?: string; always?: boolean } = {}): boolean {
    const pending = this.#confirmationResolvers.get(id);
    if (!pending || (options.actionId !== undefined && options.actionId !== pending.actionId)) return false;
    this.#confirmationResolvers.delete(id);
    if (accepted && options.always && pending.request.canAlwaysAllow) alwaysAllowTool(pending.request.toolName);
    pending.resolve(accepted);
    return true;
  }

  // Same pause/resume shape as the confirmation resolvers above, but for
  // ask_clarifying_question -- explicit request that the agent ask a
  // structured question (styled option cards) instead of guessing when it
  // is unsure what the person means, the same way AskUserQuestion works in
  // this app itself. A plain accept/reject boolean can't carry "which
  // option(s) did they pick", hence a separate map keyed the same way.
  #questionResolvers = new Map<string, (answer: string[]) => void>();

  waitForQuestionAnswer(id: string, signal: AbortSignal): Promise<string[]> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve([]);
      const onAbort = () => {
        this.#questionResolvers.delete(id);
        resolve([]);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.#questionResolvers.set(id, (answer) => {
        signal.removeEventListener('abort', onAbort);
        resolve(answer);
      });
    });
  }

  respondToQuestion(id: string, answer: string[]): boolean {
    const resolver = this.#questionResolvers.get(id);
    if (!resolver) return false;
    this.#questionResolvers.delete(id);
    resolver(answer);
    return true;
  }

  // Starting a conversation here is just a DB row -- there is no separate
  // process/sandbox to provision (the whole reason this rewrite happened:
  // that provisioning step was the entire source of multi-second "new
  // conversation" latency). The agent loop runs in this same Node process,
  // tools operate directly on the local filesystem -- no isolation, by the
  // same deliberate choice already made for the Python RUNTIME=local mode
  // this replaces ("it's my PC, not a server").
  // "Demander confirmation avant les actions sensibles" in Settings --
  // read fresh on every check (conversation creation AND every message
  // send, see #sendMessage) rather than cached, so switching it takes
  // effect immediately rather than only for conversations created after.
  #globalConfirmationEnabled(): boolean {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'confirmation_mode'").get() as
      | { value: string }
      | undefined;
    return row?.value === 'true';
  }

  create(): Conversation {
    const id = randomUUID();
    const now = new Date().toISOString();
    const activeProfile = db.prepare('SELECT name FROM llm_profiles WHERE is_active = 1').get() as
      | { name: string }
      | undefined;
    const initialMode: ConversationMode = this.#globalConfirmationEnabled() ? 'modification' : 'auto';
    db.prepare(
      `INSERT INTO conversations (id, title, llm_profile, execution_status, mode, created_at, updated_at) VALUES (?, NULL, ?, 'idle', ?, ?, ?)`
    ).run(id, activeProfile?.name ?? null, initialMode, now, now);
    workspaceDir(id);
    return this.get(id)!;
  }

  // Per-conversation mode switch, effective from the next message -- see
  // ConversationMode's doc comment for what each value actually changes.
  setMode(id: string, mode: ConversationMode): void {
    if (!this.get(id)) throw new Error('Conversation not found');
    db.prepare('UPDATE conversations SET mode = ?, updated_at = ? WHERE id = ?').run(mode, new Date().toISOString(), id);
  }

  // Per-conversation orchestration switch -- see OrchestrationMode's doc
  // comment (engine.ts) for what 'single'/'decompose'/'team' each do.
  setOrchestration(id: string, orchestration: OrchestrationMode): void {
    if (!this.get(id)) throw new Error('Conversation not found');
    db.prepare('UPDATE conversations SET orchestration = ?, updated_at = ? WHERE id = ?').run(
      orchestration,
      new Date().toISOString(),
      id
    );
  }

  get(id: string): Conversation | null {
    return (db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Conversation | undefined) ?? null;
  }

  list(limit = 20): Conversation[] {
    return db
      .prepare('SELECT * FROM conversations ORDER BY updated_at DESC LIMIT ?')
      .all(limit) as Conversation[];
  }

  delete(id: string): boolean {
    const result = db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    db.prepare('DELETE FROM events WHERE conversation_id = ?').run(id);
    db.prepare('DELETE FROM condensations WHERE conversation_id = ?').run(id);
    // Not awaited -- this conversation's MCP connections (if any) are kept
    // warm across turns now (see mcp.ts) instead of closing after every
    // message, so this is the one place left that actually tears them
    // down. Closing child processes has no user-visible result to wait on,
    // and this method's own callers (the DELETE route) don't expect a
    // Promise back.
    void closeMcpConnectionsForConversation(id);
    return result.changes > 0;
  }

  rename(id: string, title: string): void {
    db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(
      title,
      new Date().toISOString(),
      id
    );
  }

  // Retargets a conversation's LLM/profile in place, effective from the next
  // message -- lets a user switch models mid-conversation instead of
  // starting a new one, matching the old backend's switch_conversation_profile.
  //
  // Also marks the profile active: with per-conversation switching as the
  // real, day-to-day way to pick a model, a separate manual "Activate"
  // toggle in Settings would just be a second control for the same thing --
  // so instead, whichever profile you last switched to (in any
  // conversation) becomes the one new conversations start with.
  setProfile(id: string, profileName: string): void {
    const exists = db.prepare('SELECT 1 FROM llm_profiles WHERE name = ?').get(profileName);
    if (!exists) throw new Error('Unknown LLM profile');
    const tx = db.transaction(() => {
      db.prepare('UPDATE conversations SET llm_profile = ?, updated_at = ? WHERE id = ?').run(
        profileName,
        new Date().toISOString(),
        id
      );
      db.prepare('UPDATE llm_profiles SET is_active = 0').run();
      db.prepare('UPDATE llm_profiles SET is_active = 1 WHERE name = ?').run(profileName);
    });
    tx();
  }

  getEvents(id: string): EmittedEvent[] {
    const rows = db
      .prepare('SELECT payload FROM events WHERE conversation_id = ? ORDER BY timestamp ASC')
      .all(id) as { payload: string }[];
    return rows.map((r) => JSON.parse(r.payload));
  }

  registerSocket(id: string, ws: WebSocket): void {
    if (!this.#sockets.has(id)) this.#sockets.set(id, new Set());
    this.#sockets.get(id)!.add(ws);
    ws.on('close', () => this.#sockets.get(id)?.delete(ws));
  }

  #broadcast(id: string, event: EmittedEvent): void {
    const sockets = this.#sockets.get(id);
    if (!sockets) return;
    const payload = JSON.stringify(event);
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN) ws.send(payload);
    }
  }

  #persist(id: string, event: EmittedEvent): void {
    // Streaming deltas are transient (superseded by the final MessageEvent)
    // -- persisting every token would bloat the store for nothing.
    if (event.kind === 'StreamingDeltaEvent') return;
    // Explicit bug found live 2026-08-10: this used to treat EVERY
    // ConversationStateUpdateEvent as an execution_status update and bind
    // event.value straight into that TEXT column -- fine as long as
    // execution_status (a string) was the only key ever persisted into this
    // column. Scope updates strictly to execution_status so any future
    // boolean/object state update events fall through to the generic events
    // log instead of throwing a better-sqlite3 bind error.
    if (event.kind === 'ConversationStateUpdateEvent' && event.key === 'execution_status') {
      db.prepare('UPDATE conversations SET execution_status = ?, updated_at = ? WHERE id = ?').run(
        event.value,
        new Date().toISOString(),
        id
      );
      return;
    }
    if (typeof event.id !== 'string') return;
    db.prepare(
      'INSERT OR REPLACE INTO events (id, conversation_id, kind, source, timestamp, payload) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(event.id, id, String(event.kind), String(event.source ?? ''), String(event.timestamp ?? new Date().toISOString()), JSON.stringify(event));
  }

  #emit(id: string, event: EmittedEvent): void {
    this.#persist(id, event);
    this.#broadcast(id, event);
  }

  // Synchronous entry point: decides immediately whether to start the turn
  // now or queue behind one already running, so callers (the REST route,
  // the websocket handler) can report a full queue (429-equivalent) without
  // waiting for any LLM call. Actual processing happens in the background.
  enqueueMessage(id: string, text: string, images: string[] = [], files: { path: string; name: string }[] = []): void {
    if (!this.get(id)) throw new Error('Conversation not found');
    if (this.#runningTurns.has(id)) {
      const queue = this.#messageQueues.get(id) ?? [];
      if (queue.length >= ConversationManager.MAX_QUEUED_MESSAGES) {
        throw new Error('TOO_MANY_PENDING_MESSAGES');
      }
      queue.push({ text, images, files });
      this.#messageQueues.set(id, queue);
      return;
    }
    this.#runningTurns.add(id);
    this.#drain(id, text, images, files).catch((e) => console.error('sendMessage failed', e));
  }

  async #drain(id: string, text: string, images: string[], files: { path: string; name: string }[] = []): Promise<void> {
    try {
      await this.#sendMessage(id, text, images, files);
    } finally {
      const queue = this.#messageQueues.get(id);
      const next = queue?.shift();
      if (next !== undefined) {
        await this.#drain(id, next.text, next.images, next.files);
      } else {
        this.#runningTurns.delete(id);
      }
    }
  }

  async #sendMessage(id: string, text: string, images: string[] = [], files: { path: string; name: string }[] = []): Promise<void> {
    const conversation = this.get(id);
    if (!conversation) throw new Error('Conversation not found');

    // Auto-title from the first message, matching the old backend's
    // SetTitleCallbackProcessor (which polled the agent-server for a
    // generated title). That polled an LLM-backed title endpoint on the
    // Python SDK; doing the same here would mean an extra LLM round-trip on
    // *every* first message, working against everything else this rewrite
    // did to make sending a message feel instant -- so this truncates the
    // message itself instead. Same visible effect (no more "Untitled"),
    // zero added latency.
    if (!conversation.title) {
      const title = text.length > 60 ? `${text.slice(0, 60)}…` : text;
      this.rename(id, title);
    }

    const userContent: { type: string; text?: string; image_urls?: string[]; path?: string; name?: string }[] = [
      { type: 'text', text }
    ];
    if (images.length) userContent.push({ type: 'image', image_urls: images });
    // Kept as its own structured block, separate from `text` -- explicit bug
    // report 2026-08-14: the frontend used to glue a raw "NOUVEAUX FICHIERS
    // AJOUTÉS: <path>" line onto the end of the person's own typed text
    // before sending, so it showed up verbatim inside their own chat bubble
    // ("c'est pas pro"). `text` now stays exactly what was typed -- the
    // frontend renders `file` blocks as a clean attachment chip instead (see
    // ConversationEvent.svelte's messageFiles), and the note the model
    // actually needs is synthesized from these blocks below, at LLM-context
    // build time, not baked into the stored/displayed text.
    for (const f of files) userContent.push({ type: 'file', path: f.path, name: f.name });
    const userEvent: EmittedEvent = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: 'MessageEvent',
      source: 'user',
      llm_message: { role: 'user', content: userContent }
    };
    this.#emit(id, userEvent);

    const profileName = conversation.llm_profile;
    const profile = profileName
      ? (db.prepare('SELECT * FROM llm_profiles WHERE name = ?').get(profileName) as
          | {
              model: string;
              base_url: string | null;
              api_key: string | null;
              native_tool_calling: number;
              provider: Provider;
            }
          | undefined)
      : undefined;
    if (!profile) {
      this.#emit(id, {
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        kind: 'AgentErrorEvent',
        source: 'environment',
        error: 'No active LLM profile configured.'
      });
      return;
    }

    const events = this.getEvents(id);
    const history: ChatMessage[] = events
      .filter((e) => e.kind === 'MessageEvent')
      .map((e) => {
        const llm = e.llm_message as {
          role: string;
          content: { type: string; text?: string; image_urls?: string[]; path?: string; name?: string }[];
        };
        const content = llm.content ?? [];
        const imageUrls = content.filter((c) => c.type === 'image').flatMap((c) => c.image_urls ?? []);
        // The model still needs to know a file was attached and where it
        // landed -- synthesized here (every time history is built, so it
        // applies the same way to older turns replayed from the DB, not
        // just the live one) rather than stored inside `text` itself, which
        // stays exactly what the person typed for display purposes.
        const fileNotes = content
          .filter((c) => c.type === 'file')
          .map((c) => `[Fichier joint: ${c.name} -- ${c.path}]`);
        const textParts = content.filter((c) => c.type === 'text').map((c) => c.text ?? '');
        return {
          role: llm.role as 'user' | 'assistant',
          content: [...textParts, ...fileNotes].join('\n'),
          ...(imageUrls.length ? { images: imageUrls } : {})
        };
      });

    const provider = profile.provider || 'ollama';
    const apiKey = tryDecryptSecret(profile.api_key);
    // Ollama has no entry in PROVIDER_BASE_URLS (it's not a fixed cloud
    // endpoint) -- its default lives only in .env's DEFAULT_OLLAMA_BASE_URL,
    // no hardcoded fallback here, so a deployment target is a one-file .env
    // edit, never a source change.
    const baseUrl = profile.base_url || PROVIDER_BASE_URLS[profile.provider] || process.env.DEFAULT_OLLAMA_BASE_URL || '';

    // Explicit request: a long-running conversation was growing this
    // `history` array without any limit, forever -- eventually either the
    // provider rejects the request outright (context length exceeded) or,
    // worse, silently truncates it server-side and the model starts
    // "forgetting" earlier parts of the conversation. Folds older messages
    // into a running summary once the history gets large, see condenser.ts.
    const condensedHistory = await condenseHistoryIfNeeded({
      conversationId: id,
      history,
      provider,
      baseUrl,
      model: profile.model,
      apiKey
    });

    const abortController = new AbortController();
    this.#abortControllers.set(id, abortController);
    try {
      await runAgentTurn({
        provider,
        model: profile.model,
        baseUrl,
        apiKey,
        nativeToolCalling: !!profile.native_tool_calling,
        workspaceDir: workspaceDir(id),
        projectDirs: foldersNamedIn(history.filter((m) => m.role === 'user').map((m) => m.content)),
        history: condensedHistory,
        taintState: createConversationTaintState(events),
        personMessages: history.flatMap((message, i) =>
          message.role === 'user'
            ? [{ text: message.content, after: history[i - 1]?.role === 'assistant' ? history[i - 1].content : undefined }]
            : []
        ),
        // The per-conversation mode is the main source of truth (see
        // ConversationMode's doc comment) -- but the global "Demander
        // confirmation avant les actions sensibles" Settings toggle used to
        // only apply as the *starting* mode for conversations created after
        // it was switched on (create() above), which meant turning it on
        // while already inside an existing conversation visibly did
        // nothing -- a real, reported bug, not just a wording issue: it
        // reads as a persistent safety switch, not a new-chats-only
        // default. Checked fresh on every message (not just at creation)
        // and OR'd in here so flipping it takes effect immediately,
        // everywhere, without overriding a conversation someone explicitly
        // switched to 'modification' on its own.
        confirmationMode: conversation.mode === 'modification' || this.#globalConfirmationEnabled(),
        planMode: conversation.mode === 'plan',
        orchestration: conversation.orchestration,
        onEvent: (event) => this.#emit(id, event),
        // Keyed by conversation id: the loop only ever has one action pending
        // at a time.
        waitForConfirmation: (actionId, request) =>
          this.waitForConfirmation(id, actionId, request, abortController.signal),
        waitForQuestionAnswer: () => this.waitForQuestionAnswer(id, abortController.signal),
        abortSignal: abortController.signal,
        conversationId: id
      });
    } finally {
      this.#abortControllers.delete(id);
    }
  }
}

export const conversationManager = new ConversationManager();
