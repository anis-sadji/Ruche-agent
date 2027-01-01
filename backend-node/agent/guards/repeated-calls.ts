import { StuckLoopError } from './stuck-loop';

const MAX_REPEATED_IDENTICAL_CALLS = 3;

type ToolCall = { function: { name: string; arguments: Record<string, unknown> } };

export const callSignature = (toolName: string, args: Record<string, unknown>): string =>
  `${toolName}:${JSON.stringify(args)}`;

// Stops a model that keeps making the exact same call.
export class RepeatedCalls {
  #recentSignatures: string[] = [];
  // Verified live 2026-08-08/09: a model sometimes re-issues the exact
  // same tool call (same name, same JSON-stringified arguments) right
  // after that exact call already succeeded or already returned a clear
  // "already exists"/duplicate error -- not a vague-error problem (the
  // file-mcp tool's own message is unambiguous either way), the model
  // just doesn't treat its own prior result as a reason to stop. Left
  // alone this either wastes a real duplicate round-trip to a stateful
  // MCP tool or, after MAX_REPEATED_IDENTICAL_CALLS, hard-aborts the
  // *entire* turn via StuckLoopError -- losing every other step of a
  // multi-step plan over one duplicate action. lastResultBySignature lets
  // the immediate-repeat interception below (see "immediateRepeatSignature")
  // short-circuit an exact back-to-back repeat locally: skip the real
  // dispatch and hand back the previous result plus an explicit
  // "don't retry this, move on" instruction instead, keeping the rest of
  // the turn alive.
  #lastResultBySignature = new Map<string, string>();
  // Set only when this single call is byte-identical to the call the
  // model *just* made last turn -- read by repeatHint() to short-circuit an
  // immediate repeat before it ever reaches the real tool a second time.
  #immediateRepeat: string | null = null;

  // Called once per model reply, before running its calls.
  //
  // Loop hardening: if the model calls the exact same tool with the
  // exact same arguments MAX_REPEATED_IDENTICAL_CALLS times in a row
  // (e.g. retrying a failing command verbatim instead of adapting),
  // it's stuck -- stop now instead of burning through the rest of the
  // turn cap repeating the same mistake. 'stuck' is a real status the
  // frontend already renders distinctly (see ExecutionStatus).
  observeReply(calls: ToolCall[], lastToolResult: string | null, onStuck: (message: string) => void): void {
    this.#immediateRepeat = null;
    // Exemption, paired with the update_todo_list merge block above: an
    // update_todo_list call with an empty (or missing) todos array while a
    // real list already exists is handled entirely by that block's own
    // early-continue (preserve state, nudge toward a final answer) -- it
    // never reaches a real dispatch and can never be a wasteful/dangerous
    // repeat the way retrying a failing write is, so it must never by
    // itself count toward this hard-abort counter either (real bug found
    // live: exactly 3 such calls, invisible in the UI, hard-aborted an
    // otherwise-successful sub-agent turn with zero visible lead-up).
    const soleCall = calls.length === 1 ? calls[0] : null;
    if (!soleCall) {
      this.#recentSignatures = [];
      return;
    }
    // Real bug found live 2026-08-19, DB-forensics + a direct user
    // challenge that turned out to be right to push back on: update_todo_
    // list is PURE BOOKKEEPING -- no file is ever touched, no content is
    // ever at risk, so unlike every other tool here, it should never by
    // ITSELF be able to hard-abort a whole turn no matter how it fails
    // (empty todos, malformed JSON, anything). This used to only exempt
    // a genuinely-empty todos array, which an earlier round narrowed to
    // EXCLUDE parse failures specifically (reasoning: a parse failure
    // means real content was lost, unlike a harmless empty list) -- but
    // that reasoning doesn't actually apply to THIS tool, only to tools
    // that write real content. Widened back out to cover update_todo_
    // list unconditionally: any single call to it is exempt from this
    // counter, full stop, regardless of why it might have failed. Every
    // OTHER tool (create_word_document, write_excel, etc.) keeps the
    // full counting -- there, a repeated failure really does mean real
    // work keeps getting lost, so it's right for that to still be able
    // to stop the turn.
    if (soleCall.function.name === 'update_todo_list') return;

    const signature = callSignature(soleCall.function.name, soleCall.function.arguments);
    const recent = this.#recentSignatures;
    if (recent[recent.length - 1] === signature) this.#immediateRepeat = signature;
    recent.push(signature);
    if (recent.length > MAX_REPEATED_IDENTICAL_CALLS) recent.shift();
    if (recent.length === MAX_REPEATED_IDENTICAL_CALLS && recent.every((s) => s === signature)) {
      onStuck(
        `Stopped: repeated the same action (${soleCall.function.name}) ${MAX_REPEATED_IDENTICAL_CALLS} times in a row without progress.`
      );
      throw new StuckLoopError(lastToolResult);
    }
  }

  // The previous result with a directive to move on, or null when this call
  // is not a repeat.
  repeatHint(toolName: string, args: Record<string, unknown>): string | null {
    if (!this.#immediateRepeat || callSignature(toolName, args) !== this.#immediateRepeat) return null;
    const previous = this.#lastResultBySignature.get(this.#immediateRepeat);
    return previous
      ? `Cet appel (${toolName}) est identique, arguments compris, à celui que tu viens de faire à l'instant. ` +
        `Résultat obtenu alors : ${previous}\n\nNe le rappelle pas à l'identique : si c'était un succès ou une ` +
        `erreur "déjà existant" / doublon, c'est déjà fait -- passe à la tâche suivante. Si c'était une autre ` +
        `erreur, change quelque chose (arguments différents, ou une autre approche) avant de retenter.`
      : "Cet appel est identique, arguments compris, à celui que tu viens de faire à l'instant. Ne le rappelle " +
        "pas à l'identique -- passe à la tâche suivante ou change les arguments.";
  }

  remember(toolName: string, args: Record<string, unknown>, resultForModel: string): void {
    this.#lastResultBySignature.set(callSignature(toolName, args), resultForModel);
  }
}
