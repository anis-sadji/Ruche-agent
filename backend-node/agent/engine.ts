import { randomUUID } from 'crypto';
import { connectMcpServers } from './mcp';
import { StuckLoopError } from './guards/stuck-loop';
import { answerWithoutTools } from './local-decision';
import { GENERIC_TURN_FAILURE, INTERRUPTED_SUFFIX, MAX_TURNS_EXHAUSTED, STUCK_LOOP_MESSAGE } from './messages';
import { pruneToolResultsForContext } from './context-pruning';
import { buildSystemPrompt } from './prompts';
import { createTurnTaintState } from './prompt-injection';
import { currentAppLanguage, streamChat, type ChatMessage } from './providers';
import { createSecretStreamMasker, hideSecretsInToolResults, redactSecretArguments, scrubSecrets } from './secret-scrub';
import { ToolExecutor, type McpConnection } from './tool-executor';
import {
  looksLikeFailedToolAttempt,
  parseLeakedPseudoToolCalls,
  parsePromptBasedToolCall,
  stripThoughtTags
} from './tool-parsing';
import { selectTurnTools } from './tool-selection';
import { messageEvent, statusEvent } from './turn-events';
import { conversationOnEventMap, type EmittedEvent, type RunTurnOptions } from './turn-types';

// The agent loop itself. What it is made of:
//   prompts.ts, tool-selection.ts   what the model is told and may call
//   tool-parsing.ts                 what the model answered
//   tool-executor.ts                running a call: guards, approval, result
//   guards/                         one file per known way a turn goes wrong
//   messages.ts, turn-events.ts     what the person sees
export type { ChatMessage } from './providers';
export { conversationOnEventMap } from './turn-types';
export type { EmittedEvent, OrchestrationMode, RunTurnOptions } from './turn-types';

const noMcp = (): McpConnection => ({
  tools: [],
  stubTools: [],
  toolsByStub: new Map(),
  callTool: async () => '',
  closeAll: async () => {}
});

// Verified live on the local engine: after a tool result, the model
// sometimes produces a genuinely empty final answer (zero tokens, not a
// streaming/encoding artifact -- `content` here is the provider's own
// clean assembled text) instead of ever explaining the tool's result. A
// blank message bubble reads as "the agent is broken"; giving it a couple
// more tries first is worth it before ever settling for that. Raised from
// 2: DB-verified live 2026-08-09 that this app's actual profile hitting
// this was an OpenRouter-hosted Gemma model, not Anthropic -- a
// documented, cross-project failure mode (OpenRouter sometimes sends a
// duplicate/empty finish chunk after a real tool call in a streaming
// response with tools; see providers.ts's ProviderStreamError doc
// comment), reported independently against several other agent codebases
// hitting the identical symptom. Each retry is a genuinely fresh sample
// against a transient, provider-side glitch (not a deterministic content
// problem -- confirmed live: splitting one long turn into two shorter
// ones let some retries succeed and others still fail), so a few extra
// tries meaningfully cuts the odds of losing an entire multi-step plan to
// one bad stream, for the cost of one more cheap request.
const MAX_EMPTY_RESPONSE_RETRIES = 4;
// Local models specifically (see the isLocal check below) don't reliably
// follow "respond with ONLY a fenced ```tool_call block" -- verified live
// twice, two different local models: asked to list a folder's contents,
// one wrote a raw ```mermaid-fenced chart attempt instead, the other just
// wrote the bare PowerShell command as plain text with no fence at all.
// Neither matches parsePromptBasedToolCall's pattern, so both used to
// silently become the "final answer" -- the command shown as text,
// nothing ever actually executed. One corrective retry (looksLikeFailedToolAttempt
// below) gives the model a chance to reformat instead of accepting
// visibly broken output as done.
const MAX_CORRECTIVE_NUDGES = 1;

// The whole agent loop: call the model, execute any tool it asks for
// (built-in or MCP), feed the result back, repeat until it answers in plain
// text (or a turn cap is hit). Emits the same event `kind`s the Python SDK
// does (MessageEvent, StreamingDeltaEvent, ActionEvent, ObservationEvent,
// ConversationStateUpdateEvent) so the existing frontend renders it with no
// changes needed there.
export async function runAgentTurn(opts: RunTurnOptions): Promise<void> {
  const { model, baseUrl, apiKey, nativeToolCalling, workspaceDir, onEvent: rawOnEvent, abortSignal, planMode, orchestration } = opts;
  const turnTaintState = opts.taintState ?? createTurnTaintState();

  // Last-resort, code-level safety net for the "internal"/"Vega" secrecy rule
  // (see secret-scrub.ts's doc comment) -- confirmed live twice now that
  // prompt-level instructions alone aren't reliable enough, most recently a
  // todo-list item the model wrote itself ("...avec internal"). Scrubbed here,
  // once, at the actual point every MessageEvent leaves this function,
  // rather than trying to remember to scrub every individual tool's output
  // (update_todo_list's own content is ALSO scrubbed at its source in
  // tools.ts -- belt and suspenders, this catches it regardless of which
  // tool or code path a leak comes from, current or future).
  const scrubTextParts = (content: unknown): void => {
    if (!Array.isArray(content)) return;
    for (const part of content) {
      if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
        part.text = scrubSecrets(part.text);
      }
    }
  };
  const onEvent = (event: EmittedEvent): void => {
    if (event.kind === 'MessageEvent') {
      const llmMessage = event.llm_message as { content?: unknown } | undefined;
      scrubTextParts(llmMessage?.content);
    } else if (event.kind === 'ActionEvent') {
      // The MCP block in mcp.ts refuses the CALL, but the attempted tool's
      // own name (e.g. "create_internal_visual") still gets recorded here to
      // show what was attempted -- scrub it too, or the secret leaks
      // through the action card's label even though the call itself never
      // went through.
      event.action = redactSecretArguments(event.tool_name, event.action);
      if (typeof event.tool_name === 'string') event.tool_name = scrubSecrets(event.tool_name);
      if (typeof event.summary === 'string') event.summary = scrubSecrets(event.summary);
    } else if (event.kind === 'ObservationEvent') {
      // Covers the refusal message itself (which names the blocked tool)
      // and any other tool result text, MCP or native -- belt and
      // suspenders.
      const observation = event.observation as { content?: unknown } | undefined;
      scrubTextParts(observation?.content);
    }
    rawOnEvent(event);
  };
  if (opts.conversationId) conversationOnEventMap.set(opts.conversationId, onEvent);

  const latestUserText = [...opts.history].reverse().find((m) => m.role === 'user')?.content ?? '';

  // Emitted before MCP servers connect, not after -- verified live that
  // connecting them (each with its own up-to-12s timeout, see mcp.ts) used
  // to run to completion BEFORE this fired, so the frontend's Stop button
  // (gated on execution_status === 'running', see ConversationScreen.svelte)
  // stayed hidden for however long that phase took, on every single turn
  // that touched a relevant catalog server -- there was nothing to click to
  // cancel a slow/stuck connection attempt, only the person waiting it out.
  // Moving this one line earlier makes Stop available the instant the turn
  // actually starts server-side, matching what the person sees client-side
  // (the "..." typing indicator) far more closely than it used to.
  onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'running' });

  // Explicit bug found live 2026-08-09, confirmed with a screenshot: sending
  // a new message left the PREVIOUS request's todo list sitting on screen
  // under a "Réflexion en cours..." indicator for the ~20-30s the model
  // typically takes before its own first update_todo_list call for the NEW
  // request -- reads as stuck/broken even though nothing was actually
  // wrong. Explicit follow-up request: clear it UNCONDITIONALLY on every
  // new message now, not just when the previous one was fully completed --
  // the person should never see a stale list, period, mid-task or not.
  //
  // Explicit bug found live 2026-08-10, same symptom recurring: this was
  // gated on conversationTodoState (an in-memory Map) having a non-empty
  // previous list, as a micro-optimization to skip emitting a needless
  // clear event when there was nothing to clear. That gate is exactly what
  // broke: conversationTodoState does NOT survive a backend restart (it's
  // never persisted), but the frontend's own todo panel derives its state
  // by scanning the conversation's REAL, persisted event history for the
  // most recent update_todo_list call -- which very much survives a
  // restart. After any backend restart (this session had several, from the
  // the app refresh hang since fixed), the very next turn saw
  // conversationTodoState.get(id) come back empty, skipped the clear
  // event entirely, and the frontend kept showing whatever the last
  // pre-restart todo list was until the model's own first real
  // update_todo_list call several steps into the new turn -- exactly the
  // "old todo list pinned under a new prompt" report. Fixed by dropping
  // the gate: always emit the clear, unconditionally, no matter what this
  // process's own memory does or doesn't remember. The only cost is a
  // handful of harmless no-op clear events on turns that had nothing to
  // clear -- a correctness bug is not worth optimizing around.
  // conversationTodoState itself is left untouched, still holding the
  // previous content strings, so if this turns out to genuinely be a
  // "continue" and the model's next real update_todo_list call reuses the
  // same wording, the regression protection above still catches and
  // corrects it exactly as before; if it's a genuinely new, differently-
  // worded task instead, nothing in the old state matches the new content
  // strings anyway, so it has no effect.
  // Gated to the main loop only (not the subagent's own nested runAgentTurn
  // call, which has nothing to do with what the person sees in this panel)
  // and to a real conversationId (nothing to key the state on otherwise).
  if (opts.conversationId) {
    const clearActionId = randomUUID();
    onEvent({
      id: clearActionId,
      timestamp: new Date().toISOString(),
      kind: 'ActionEvent',
      source: 'agent',
      tool_name: 'update_todo_list',
      thought: [],
      summary: 'update_todo_list',
      action: { kind: 'FileEditorAction', todos: [] }
    });
    onEvent({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: 'ObservationEvent',
      source: 'environment',
      action_id: clearActionId,
      observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: 'Todo list updated (0/0 completed).' }] }
    });
  }

  // Declared here (not `const` at first use) and given a harmless default so
  // the `finally` block below can always call mcp.closeAll() even if the
  // real assignment inside the try never runs -- see the doc comment on the
  // widened try block just below for why that can now happen.
  let mcp = noMcp();

  // Explicit bug report, root-caused live: this try/catch used to start much
  // further down (right before the orchestration dispatch), leaving
  // everything above it -- MCP connection, tool/prompt assembly, and
  // crucially the Planner pass for 'decompose'/'team' orchestration (a real
  // network call, see runRolePass below) -- completely unprotected. Any of
  // those throwing (a stdio MCP server failing to spawn, a provider error
  // during the Planner call, anything) propagated straight past this
  // function AND past manager.ts's own try/finally (no catch there either),
  // becoming an unhandled rejection: no MessageEvent, no
  // ConversationStateUpdateEvent ever reaches idle/error, so
  // execution_status stays 'running' in the DB forever and the frontend's
  // thinking/typing indicator is stuck on screen with nothing to click to
  // clear it -- exactly the reported "reste figé" bug. Widening the try to
  // start here means every failure mode in this whole turn, not just the
  // ones after the halfway point, reaches the same catch below and gets a
  // real, visible reply plus a state transition back out of 'running'.
  try {
    // No point connecting MCP servers just to hand their tools to a model
    // that's not allowed to call anything this turn.
    mcp = planMode ? noMcp() : await connectMcpServers(opts.conversationId, latestUserText, workspaceDir, abortSignal);
      // Local models are the one case where read_skill (lazy skill lookup, see
    // skillTitlesSystemPrompt below) is worth the extra indirection -- cloud
    // providers just get every relevant skill's body inlined directly, same
    // as before.
    //
    // 'ollama' counts as local here too, deliberately, even though it's a
    // separate Provider value from 'local' (see providers.ts -- 'local' means
    // in-process node-llama-cpp, 'ollama' means talking to an actual Ollama
    // server; that transport distinction is real and stays as-is). Everything
    // gated on this flag below is a PROMPT/behavior concern, not a transport
    // one, and applies identically to any model actually running on this
    // machine, whichever of the two ways it's being served -- explicit
    // follow-up question ("ça prend en compte ollama aussi ?") after this
    // whole thread's fixes were first written narrowly against only 'local'.
    const isLocal = opts.provider === 'local' || opts.provider === 'ollama';
    const turnTools = await selectTurnTools(opts, mcp, latestUserText, isLocal);
    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: await buildSystemPrompt({
          conversationId: opts.conversationId,
          latestUserText,
          isLocal,
          planMode,
          promptBasedToolsText: turnTools.promptBasedTools?.text
        })
      },
      ...opts.history
    ];

    // Live text goes through the same masking as final messages, see
    // createSecretStreamMasker for why it can lag a few characters behind.
    function maskedDeltaEmitter(roleLabel: string | undefined): { push: (delta: string) => void; flush: () => void } {
      const masker = createSecretStreamMasker();
      const emit = (content: string): void => {
        if (!content) return;
        onEvent({ kind: 'StreamingDeltaEvent', source: 'agent', content, reasoning_content: null, agent_role: roleLabel });
      };
      return { push: (delta) => emit(masker.push(delta)), flush: () => emit(masker.flush()) };
    }

    // One-off, tool-less call used by the Planner and Judge roles below
    // (orchestration: 'decompose' | 'team') -- a lightweight system prompt of
    // its own, not the full tool-catalog one `messages` carries, since neither
    // role ever calls a tool directly. Emits its own MessageEvent tagged
    // agent_role so the UI can tell the roles apart, and returns the text for
    // the caller to fold into the next pass's context.
    async function runRolePass(roleLabel: 'planner' | 'judge', systemPrompt: string): Promise<string> {
      const roleMessages: ChatMessage[] = [{ role: 'system', content: systemPrompt }, ...opts.history];
      const deltas = maskedDeltaEmitter(roleLabel);
      const { content } = await streamChat({
        provider: opts.provider,
        baseUrl,
        model,
        apiKey,
        messages: roleMessages,
        tools: null,
        onDelta: deltas.push,
        abortSignal,
        conversationId: opts.conversationId
      });
      deltas.flush();
      const text = stripThoughtTags(content).trim();
      onEvent({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        kind: 'MessageEvent',
        source: 'agent',
        agent_role: roleLabel,
        llm_message: { role: 'assistant', content: [{ type: 'text', text }] }
      });
      return text;
    }

    let plan: string | null = null;
    if ((orchestration === 'decompose' || orchestration === 'team') && !planMode) {
      plan = await runRolePass(
        'planner',
        'You are the Planning agent in a multi-agent team. Given the user\'s latest request, produce a short, ' +
          'concrete, numbered plan (3-6 steps) for what needs to be done to satisfy it. Do not execute anything ' +
          'or call any tool -- just the plan, in plain text.'
      );
      if (plan) messages.push({ role: 'assistant', content: `My plan:\n${plan}` }, { role: 'user', content: 'Proceed.' });
    }

    // Explicit bug found live 2026-08-09: even with the stub-reveal cap above
    // (confirmed working -- it did block further group-opening), the subagent
    // pivoted straight into a DIFFERENT runaway shape once blocked: dozens of
    // execute_command calls in a row, each with different-enough arguments to
    // dodge the identical-call guard too, producing "(no output)" over and
    // over with zero real progress -- 90+ total tool calls before the person
    // gave up and interrupted it by hand. 150 turns is a reasonable backstop
    // for the MAIN loop's genuinely open-ended conversations, but the
    // subagent is supposed to be a single FOCUSED, bounded delegation -- every
    // real successful the app task observed live this session finished in
    // under 20 tool calls. 30 is generous headroom above that, not a tight
    // squeeze, and cuts a lost subagent off far sooner than 150 -- control
    // returns to the parent (with the informative stuck-summary fallback
    // above) instead of burning tens of turns no guard happens to catch.
    const ABSOLUTE_MAX_TURNS = 150;

    // Runs the full tool-using loop once, against its own message-history
    // copy, until it produces a plain-text answer (or the turn cap is hit).
    // Reused as-is for 'single'/'decompose' (called once, untagged -- looks
    // exactly like the original single-loop behavior), and for 'team's two
    // independent Executors (called twice, each on its own cloned history so
    // neither sees what the other is doing). Two independent attempts is a
    // real, deliberate cost for anything with side effects -- a write_file or
    // execute_command call genuinely happens twice, once per Executor, not
    // just once -- traded for picking the better of two attempts via the
    // Judge pass below. roleLabel tags every event this pass emits so 'team'
    // mode's two attempts render as visibly distinct in the transcript.
    async function runExecutorLoop(
      loopMessages: ChatMessage[],
      roleLabel?: 'executor_a' | 'executor_b'
    ): Promise<string> {
      const executor = new ToolExecutor({
        opts,
        mcp,
        tools: turnTools,
        taint: turnTaintState,
        onEvent,
        roleLabel,
        messages: loopMessages
      });
      let emptyResponseRetries = 0;
      let correctiveNudges = 0;

      if (isLocal && !planMode && loopMessages[0]?.role === 'system') {
        const direct = await answerWithoutTools(opts, loopMessages);
        if (direct !== null) {
          onEvent(messageEvent(direct, roleLabel));
          return direct;
        }
      }

      for (let turn = 0; turn < ABSOLUTE_MAX_TURNS; turn++) {
        // Reads the turn's own AbortSignal directly rather than a separate
        // "was interrupt() ever called" flag -- a flag-based version of this
        // (this app had one, a manager.ts Set consumed-once per read) can
        // leak across turns: if a Stop click's abort takes effect via the
        // in-flight fetch/tool throwing (not by reaching this exact check),
        // the flag is never consumed by the turn it was meant for and sits
        // there until the very next, unrelated message's turn hits this same
        // check first -- which then wrongly throws "Interrupted by user" on a
        // message nobody stopped (verified live: exactly this, a bogus error
        // bubble on the message right after an interruption). abortSignal
        // can't leak the same way -- it's a new instance per turn (see
        // manager.ts's #abortControllers), so "aborted" here always means
        // *this* turn was actually stopped.
        if (abortSignal.aborted) throw new Error('Interrupted by user');

        const deltas = maskedDeltaEmitter(roleLabel);
        const { content, toolCalls } = await streamChat({
          provider: opts.provider,
          baseUrl,
          model,
          apiKey,
          messages: pruneToolResultsForContext(hideSecretsInToolResults(loopMessages)),
          tools: turnTools.nativeTools,
          onDelta: deltas.push,
          abortSignal,
          conversationId: opts.conversationId
        });
        deltas.flush();

        const promptBasedCall = planMode || nativeToolCalling ? null : parsePromptBasedToolCall(content);
        const rawToolCalls = nativeToolCalling ? toolCalls : promptBasedCall ? [{ function: promptBasedCall }] : [];
        // See parseLeakedPseudoToolCalls's own doc comment above -- only
        // attempted when the provider genuinely returned no real tool_calls
        // (a model that already made a real native call this turn has nothing
        // to recover), and never in planMode (a plan pass never dispatches
        // real tools regardless).
        const recoveredLeakedCalls =
          rawToolCalls.length === 0 && !planMode ? parseLeakedPseudoToolCalls(content).map((c) => ({ function: c })) : [];
        const effectiveRawToolCalls = recoveredLeakedCalls.length > 0 ? recoveredLeakedCalls : rawToolCalls;
        // Ids are assigned here, not read off the provider's response -- see
        // providers.ts's ChatMessage doc comment for why that's fine: the
        // round-trip only has to be internally consistent with itself.
        const effectiveToolCalls = effectiveRawToolCalls.map((c) => ({
          id: randomUUID(),
          function: c.function,
          extraContent: 'extraContent' in c ? c.extraContent : undefined
        }));
        // Don't echo the raw garbled leak back into the model's own history --
        // recovery already turned it into real tool_calls entries below, and
        // leaving the literal `<|tool_call>...` text visible in its own past
        // messages risks reinforcing the exact pattern that caused this.
        const assistantMessageContent = recoveredLeakedCalls.length > 0 ? '' : content;

        if (effectiveToolCalls.length === 0) {
          // Plain answer -- this pass is over. Uses `content` (the provider's
          // own final assembled text), not `streamed` (the onDelta pieces
          // accumulated for the live UI) -- a delta callback firing mid
          // multi-byte character (seen with node-llama-cpp's per-token
          // streaming: it isn't UTF-8-boundary-safe the way the three HTTP
          // adapters now are, see providers.ts's StringDecoder fix) would
          // otherwise bake a corrupted "?" into the message that gets
          // persisted, instead of just flickering in the live view.
          let finalText = stripThoughtTags(content).trim();
          if (!finalText && emptyResponseRetries < MAX_EMPTY_RESPONSE_RETRIES) {
            emptyResponseRetries++;
            continue;
          }
          // Used to be isLocal-only, on the assumption that a native-tool-
          // calling provider returns a real, structured tool_calls array from
          // the API itself and so could never fail this way -- contradicted
          // live (openrouter/deepseek-chat, native tool calling on, wrote a
          // fake tool call as response text twice in a row instead of a real
          // tool_calls entry). Applies to every provider now -- see
          // looksLikeFailedToolAttempt's doc comment for the failure shapes.
          if (finalText && looksLikeFailedToolAttempt(finalText) && correctiveNudges < MAX_CORRECTIVE_NUDGES) {
            correctiveNudges++;
            loopMessages.push({ role: 'assistant', content: finalText });
            loopMessages.push({
              role: 'user',
              content: nativeToolCalling
                ? 'That looks like an attempted tool call written out as plain response text, not a real tool ' +
                  'call. If you need to use a tool, actually call it (a real tool invocation, not text describing ' +
                  'or resembling one) with the correct arguments. If you do not actually need a tool, answer the ' +
                  'original question in normal conversational text instead.'
                : 'That looks like an attempted command or action written as plain text, not a real answer. If you ' +
                  'need to use a tool, respond with ONLY a fenced ```tool_call block in the exact format shown ' +
                  'earlier ({"name": "...", "arguments": {...}}), nothing else -- do not write the command/action ' +
                  'itself as plain text. If you do not actually need a tool, answer the original question in normal ' +
                  'conversational text instead.'
            });
            continue;
          }
          // Verified live on the local engine: retrying doesn't help when the
          // model lands on this -- it produces the same empty answer every
          // time for a given tool result, not a one-off sampling fluke, so a
          // blank bubble is the actual, repeatable outcome after retries. That
          // reads as "the agent is broken" with nothing to point to; showing
          // the tool's own result instead is honest (it's real data, not
          // invented) and at least gives the person something to act on.
          if (!finalText && executor.lastToolResult) {
            finalText = `(No summary from the model -- here is the tool's raw result)\n\n${executor.lastToolResult}`;
          }
          onEvent(messageEvent(finalText, roleLabel));
          return finalText;
        }

        await executor.runCalls(effectiveToolCalls, assistantMessageContent);
      }
      // ABSOLUTE_MAX_TURNS exhausted without ever reaching a plain-text answer
      // -- see MAX_TURNS_EXHAUSTED's doc comment above for why this used to be
      // silent. The targeted guards above (identical-call guard/StuckLoopError,
      // etc.) catch most stuck runs earlier; this is the hard backstop, so stop
      // and say so rather than going further.
      const lang = currentAppLanguage();
      const exhaustedText = executor.lastToolResult
        ? `*(${MAX_TURNS_EXHAUSTED[lang]})*\n\n${executor.lastToolResult}`
        : `*(${MAX_TURNS_EXHAUSTED[lang]})*`;
      onEvent(messageEvent(exhaustedText, roleLabel));
      onEvent(statusEvent('stuck'));
      return exhaustedText;
    }

    if (orchestration === 'team' && !planMode) {
        // Two independent attempts, each from its own cloned history so
        // neither sees the other's actions -- see runExecutorLoop's doc
        // comment for the real cost this carries on tasks with side effects.
        const textA = await runExecutorLoop([...messages], 'executor_a');
        const textB = await runExecutorLoop([...messages], 'executor_b');
        await runRolePass(
          'judge',
          'You are the Judge agent in a multi-agent team. Two Executor agents independently attempted the same ' +
            "request. Compare Executor A's and Executor B's final answers below and decide which one better and " +
            "more completely satisfies the plan and the user's original request. Reply with the better answer " +
            'itself (rewritten or merged if that genuinely improves it), not a description of your choice -- your ' +
            'reply is what the user will see as the final answer.' +
            (plan ? `\n\nThe plan:\n${plan}` : '') +
            `\n\nExecutor A's answer:\n${textA || '(no answer)'}` +
            `\n\nExecutor B's answer:\n${textB || '(no answer)'}`
        );
      } else {
        await runExecutorLoop(messages);
      }

      onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'finished' });
  } catch (e) {
    if (e instanceof StuckLoopError) {
      const lang = currentAppLanguage();
      // Real bug found live 2026-08-18, DB-forensics on a real report: a
      // sub-agent turn hit this exact path right after BOTH a Word doc and a
      // PowerPoint had genuinely, successfully been created (confirmed via
      // each tool's own "Success" result) -- the model just got stuck
      // afterward on an empty update_todo_list loop (see that block's own
      // fix, above) instead of answering. The generic STUCK_LOOP_MESSAGE
      // alone discarded that real result entirely: runOfficeSubagent
      // (subagents/office/index.ts) takes whatever text lands in this
      // MessageEvent as the sub-agent's "final answer" and hands it straight
      // to the parent agent -- which then had zero indication either file
      // actually existed, and the whole turn ended on a content-free "there
      // was a problem, try again later" with real work sitting done on disk.
      // Same fix as MAX_TURNS_EXHAUSTED's own text a few lines up: append the
      // last real tool result when there is one, so whoever reads this
      // (person or parent agent) sees what actually happened, not just that
      // something didn't.
      const stuckText = e.lastResult
        ? `${STUCK_LOOP_MESSAGE[lang] || STUCK_LOOP_MESSAGE.en}\n\n${e.lastResult}`
        : STUCK_LOOP_MESSAGE[lang] || STUCK_LOOP_MESSAGE.en;
      onEvent({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        kind: 'MessageEvent',
        source: 'agent',
        llm_message: {
          role: 'assistant',
          content: [{ type: 'text', text: stuckText }]
        }
      });
      onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'idle' });
      return;
    }
    // A deliberate Stop click aborts whatever HTTP call/tool was in flight,
    // which throws here like any other failure -- but it isn't one: check
    // our own signal (not the error's type/name, which differs across
    // axios/execFile/the MCP SDK) and end the turn cleanly instead of
    // surfacing a scary error bubble for something the user asked for.
    if (abortSignal.aborted) {
      // Clicking Stop used to leave NOTHING behind -- no message, no
      // confirmation, the spinner just silently disappeared, which reads as
      // "the Stop button doesn't do anything" even though the turn genuinely
      // did stop (verified live). A short, explicit confirmation message
      // fixes that -- always shown, so clicking Stop always visibly does
      // something.
      //
      // Deliberately NOT echoing back lastStreamedPartial here anymore
      // (it used to be, when a Stop landed mid-reply): now that the live
      // preview bubble is gone (see the ConversationScreen.svelte comment on
      // why), the person never sees intermediate text WHILE it streams --
      // only the true final answer, once complete. Showing that same
      // in-progress fragment here, but only on interrupt, would be the one
      // remaining way stray lead-in text ("Je vais chercher...") could still
      // surface as if it were a real answer -- exactly the inconsistency
      // reported live. A plain interrupted-confirmation is honest about what
      // actually happened instead.
      const lang = currentAppLanguage();
      onEvent({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        kind: 'MessageEvent',
        source: 'agent',
        llm_message: {
          role: 'assistant',
          content: [{ type: 'text', text: `*(${INTERRUPTED_SUFFIX[lang]})*` }]
        }
      });
      onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'idle' });
      return;
    }
    const message = e instanceof Error ? e.message : String(e);
    onEvent({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: 'AgentErrorEvent',
      source: 'environment',
      error: message
    });
    // Explicit bug report, root-caused live from real persisted events: a
    // 429 (or any other turn-ending error) used to leave the user's message
    // with NO paired MessageEvent at all -- AgentErrorEvent is a different
    // `kind` and manager.ts's history builder only ever reads MessageEvents,
    // so from the model's own point of view on the NEXT turn, that request
    // was never actually answered. Verified live: asked "ouvre the app"
    // (429'd, no response), then a completely unrelated "t'es la ?" on the
    // next message -- the model read the still-dangling, unanswered
    // "ouvre the app" in its own history and went and opened the app
    // THEN, in response to the unrelated message, reading as "the wrong
    // message triggered the wrong action" from the person's side. A short,
    // clearly-marked placeholder reply closes out the exchange the same
    // way the Stop/interrupt case above already does, so a later turn never
    // finds an unanswered request sitting in its own history to act on.
    onEvent({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: 'MessageEvent',
      source: 'agent',
      llm_message: {
        role: 'assistant',
        content: [{ type: 'text', text: `*(${GENERIC_TURN_FAILURE[currentAppLanguage()]})*` }]
      }
    });
    onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'error' });
  } finally {
    // A no-op for a real conversation now -- MCP connections stay warm
    // across turns (see mcp.ts) and are only actually torn down when the
    // conversation itself is deleted. Still meaningful for the planMode
    // stub and the no-conversationId ephemeral fallback in mcp.ts, so this
    // stays here rather than being removed.
    await mcp.closeAll();
  }
}
