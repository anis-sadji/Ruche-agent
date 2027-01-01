// Reads what the model wrote: hidden reasoning to strip, and tool calls that
// arrive as text instead of a real call.

// Deliberately conservative (a couple of narrow, distinctive patterns, not
// "text contains a slash or a dash") -- a false positive here means a real,
// valid answer gets sent back for a pointless retry instead of shown, so
// this only flags what's genuinely unlikely to appear in normal
// conversational prose. PowerShell's Verb-Noun cmdlet naming
// (Get-ChildItem, Set-Content, New-Item...) is exactly that: verified live,
// it's what a local model wrote in place of a proper ```tool_call block
// when it needed to list a folder. A fenced block using a shell/script
// language tag instead of "tool_call" is the other verified failure shape
// (a model still thinking in fenced-block terms, just the wrong label).
// Third verified failure shape, this time from a CLOUD model with native
// tool calling on (openrouter/deepseek-chat, verified live twice in a row):
// instead of emitting a real tool_calls entry, it wrote out what a tool call
// would look like as plain response text -- once as a fenced ```json block,
// once as inline `voix={"type":"function",...}` with no fence at all. Native
// tool calling was assumed reliable enough not to need this safety net (see
// the isLocal gate this used to have below) -- that assumption is now
// contradicted by a real, repeated observation, so the check (and the
// pattern below) applies to every provider, not just local ones.
export function looksLikeFailedToolAttempt(text: string): boolean {
  if (/\b[A-Z][a-z]+-[A-Z][a-zA-Z]+\b/.test(text)) return true;
  if (/```(bash|powershell|ps1|sh|cmd|json|shell)\b/i.test(text)) return true;
  if (/"type"\s*:\s*"function"/.test(text) && /"arguments"\s*:/.test(text)) return true;
  // Fourth verified failure shape, worse than the third: DeepSeek's raw
  // internal tool-call sentinel tokens (｜tool▁call▁begin｜ / ｜tool▁sep｜)
  // leaking straight into the response text, unparsed -- observed live
  // producing 25+ consecutive fake calls (several to tool names that don't
  // even exist) in one runaway response before the person had to interrupt
  // it by hand. OpenRouter/the backing server failing to convert these into
  // a real tool_calls array, not something a differently-worded prompt can
  // fix -- but catching it here still turns an unbounded garbage wall into
  // one bounded corrective retry (or a clean failure) instead of running on.
  if (text.includes('tool▁call▁begin') || text.includes('tool▁sep')) return true;
  // Fifth verified failure shape, DB-forensics on a real transcript
  // 2026-08-18: this exact Hermes-style leak (see parseLeakedPseudoToolCalls
  // above) is recovered directly when it parses cleanly -- this check only
  // matters as the fallback for whenever it DOESN'T (so the turn still gets
  // a bounded corrective retry instead of silently treating the leak as a
  // real final answer).
  if (/<\|tool_call>call:[A-Za-z_]/.test(text)) return true;
  return false;
}

// Some models (verified live: Gemma via Google's OpenAI-compatible endpoint)
// prefix their answer with a raw reasoning block as part of the actual
// message content (not a separate reasoning field) -- shown as-is it would
// render as literal tag text in the chat. Different models/quantizations use
// different tag names for this (<thought>, <thinking>, <think> are all seen
// in the wild -- DeepSeek-style distillations commonly use <think>), so all
// three are covered, not just the one first observed. Also handles a tag
// that never closes (the model got cut off mid-reasoning, e.g. hit the
// token cap before finishing it) -- a strict open+close pair regex simply
// doesn't match that case at all, silently leaving the entire rest of the
// raw reasoning text visible in the final chat bubble, which is exactly the
// "thinking tags showing up" bug this was tightened to catch. Stripped from
// the persisted/final text only; the live streaming preview has its own
// equivalent handling, see conversation-socket.svelte.ts's isThinking /
// streamingDisplayText (kept in sync with the same tag list).
const THOUGHT_TAG_NAMES = ['thought', 'thinking', 'think'];

export function stripThoughtTags(text: string): string {
  let result = text;
  for (const tag of THOUGHT_TAG_NAMES) {
    // Closed pair first (non-greedy, so multiple blocks are each stripped
    // individually rather than swallowing everything between the first
    // open and the last close).
    result = result.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'gi'), '');
    // Then an unclosed tag, if one is still left dangling -- strip from
    // there to the end of the text.
    result = result.replace(new RegExp(`<${tag}>[\\s\\S]*$`, 'i'), '');
    // Finally, a bare closing tag with no matching opening tag at all --
    // verified live: a model can emit e.g. "<thought>reasoning</thought>
    // Answer.</thought>", a second, orphaned closing tag with nothing to
    // pair it with (the paired-strip above only consumes the first
    // <thought>...</thought> it finds, non-greedy by design so multiple
    // real thought blocks don't get merged into one, which leaves this kind
    // of leftover fragment for such a malformed generation). Anything left
    // at this point is definitionally an orphan, so just delete the tag
    // text itself and leave the surrounding real content alone.
    result = result.replace(new RegExp(`</${tag}>`, 'gi'), '');
  }
  return result;
}

export function parsePromptBasedToolCall(text: string): { name: string; arguments: Record<string, unknown> } | null {
  const match = text.match(/```tool_call\s*([\s\S]*?)```/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1].trim());
    if (typeof parsed.name === 'string') return { name: parsed.name, arguments: parsed.arguments ?? {} };
  } catch {
    // fall through
  }
  return null;
}

// Real bug found live 2026-08-18, DB-forensics on a real transcript: with
// native tool calling ON and working correctly for most of the SAME
// conversation, this model (via OpenRouter) twice emitted a tool call using
// what looks like a Hermes-style function-calling template as plain
// assistant TEXT instead of a real structured tool_calls entry --
//   <|tool_call>call:NAME{key:<|"|>a string value<|"|>,otherKey:123,...}<tool_call|>
// -- one or more back-to-back. Previously this fell straight into the
// "no tool calls, must be a final answer" branch, silently discarding
// whatever real work the model had just generated (once a full 3000+
// character document, sections and all) -- concretely, this is what
// produced two of the user's real complaints in one turn: no PowerPoint was
// ever attempted (the call to build it landed here instead of as a real
// tool call), and the Excel chart/conditional-formatting calls right after
// a successful write_excel vanished the exact same way, leaving a bare,
// unstyled sheet ("l'excel est nul"). Recovered here rather than only
// flagged: the custom `<|"|>...<|"|>` string delimiter (never a bare `"`)
// means a literal quote inside real content (a quoted word in French prose,
// verified live in both real examples) doesn't prematurely end the string
// the way a naive quote-swap would -- real quotes/backslashes are escaped
// FIRST, then real JSON quoting is substituted in, then bare object keys
// (`path:`, not `"path":`) get quoted. Both real observed instances parsed
// cleanly end to end with this exact approach; anything that still doesn't
// parse is deliberately given up on (returns fewer calls, never guesses) --
// see looksLikeFailedToolAttempt's matching detection below for the
// fallback when nothing here is recoverable.
export function parseLeakedPseudoToolCalls(text: string): { name: string; arguments: Record<string, unknown> }[] {
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const CALL_START = /<\|tool_call>call:([A-Za-z_][A-Za-z0-9_]*)\{/g;
  const CLOSE_MARKER = '}<tool_call|>';
  let match: RegExpExecArray | null;
  while ((match = CALL_START.exec(text))) {
    const name = match[1];
    const argsStart = CALL_START.lastIndex - 1; // position of the opening '{'
    const closeIdx = text.indexOf(CLOSE_MARKER, argsStart);
    if (closeIdx === -1) break;
    const rawArgs = text.slice(argsStart, closeIdx + 1); // includes the surrounding { }
    const jsonLike = rawArgs
      .replace(/<\|"\|>([\s\S]*?)<\|"\|>/g, (_all, inner: string) => {
        const escaped = inner.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
        return `"${escaped}"`;
      })
      .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*):/g, '$1"$2"$3:');
    try {
      const parsed = JSON.parse(jsonLike);
      if (parsed && typeof parsed === 'object') calls.push({ name, arguments: parsed as Record<string, unknown> });
    } catch {
      // Not recoverable -- fall through to the generic corrective-nudge
      // path below rather than risk dispatching a mis-parsed call.
    }
    CALL_START.lastIndex = closeIdx + CLOSE_MARKER.length;
  }
  return calls;
}
