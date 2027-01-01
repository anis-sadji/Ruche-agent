import { LOCAL_DECIDE_INSTRUCTION, LOCAL_DECIDE_MARKER, SYSTEM_FACTS } from './prompts';
import { streamChat, type ChatMessage, type RawToolCall } from './providers';
import { stripThoughtTags } from './tool-parsing';
import type { RunTurnOptions } from './turn-types';

// Local-only, live-measured fix, not a theoretical optimization: on this
// exact model/hardware, a minimal prompt reached its first token in
// 5.3s; the real prompt (base instructions + tool list) took 27.9s for
// the SAME already-warm model -- ~23s paid on every single message
// whether or not it needed a tool at all. Ollama/other local UIs don't
// send this app's tool catalog, which is exactly why the same model
// feels fast there and slow here -- confirmed by that measurement, not
// assumed. The fix: ask first, with almost nothing attached, whether a
// tool is even needed. Most everyday messages ("t'es la ?", small talk,
// a direct question) get answered right there, fast, full stop. Only
// when the model actually signals it needs a capability does the real,
// heavier prompt get sent -- so the ~23s tax is paid only when it's
// actually earned, not on every message regardless.
// Returns the answer, or null when the model needs the full prompt.
export async function answerWithoutTools(opts: RunTurnOptions, loopMessages: ChatMessage[]): Promise<string | null> {
  const { model, baseUrl, apiKey, abortSignal } = opts;
  const fullSystemContent = loopMessages[0].content;
  const identityLine = fullSystemContent.split('. ')[0] + '.';
  const decideMessages: ChatMessage[] = [
    { ...loopMessages[0], content: identityLine + SYSTEM_FACTS + LOCAL_DECIDE_INSTRUCTION },
    ...loopMessages.slice(1)
  ];
  // Not forwarded to onEvent -- this call's own raw output (either a
  // real short answer, or the NEEDS_TOOLS marker) must never reach the
  // live chat bubble: the marker is meaningless to the user, and even a
  // real answer here would otherwise stream live and then get
  // interleaved with a second call's tokens if the marker path fires
  // right after. Buffered and only ever surfaced as a normal, complete
  // final message once we know which case this is (see below).
  let decideBuffer = '';
  let decideToolCalls: RawToolCall[] = [];
  try {
    const decided = await streamChat({
      provider: opts.provider,
      baseUrl,
      model,
      apiKey,
      messages: decideMessages,
      tools: null,
      onDelta: (delta) => {
        decideBuffer += delta;
      },
      abortSignal,
      conversationId: opts.conversationId ? `${opts.conversationId}-decide` : undefined
    });
    decideBuffer = decided.content;
    decideToolCalls = decided.toolCalls;
  } catch (e) {
    if (abortSignal.aborted) throw e;
    // A failed decide call is not worth aborting the whole turn over --
    // fall through to the real, full-context loop below as if the
    // model had asked for it, same as the marker path.
    decideBuffer = LOCAL_DECIDE_MARKER;
  }
  // A weak local model doesn't reliably follow "respond with EXACTLY
  // this marker" -- verified live: asked to list files in Downloads
  // (genuinely needs list_directory/execute_command), it ignored the
  // marker entirely and just wrote a raw PowerShell snippet in a code
  // fence instead, which the marker-only check below would have missed
  // completely and shown to the person as if it were the real answer
  // (nothing ever actually ran). A fenced code block is never a
  // legitimate final answer to begin with in this app's normal
  // conversational tone, so treating one as an implicit "needs tools"
  // signal too -- on top of the explicit marker -- catches this
  // failure mode without needing the model to get the instruction
  // exactly right.
  const needsTools =
    decideToolCalls.length > 0 ||
    decideBuffer.toUpperCase().includes(LOCAL_DECIDE_MARKER) ||
    /```/.test(decideBuffer);
  return needsTools ? null : stripThoughtTags(decideBuffer).trim();
}
