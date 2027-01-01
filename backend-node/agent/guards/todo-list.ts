type TodoItem = { content: string; status: string };

// Explicit bug found live 2026-08-09: told to "continue"/"reprends où tu
// t'es arrêté" after real progress had already landed on disk (a CSV file
// genuinely written, a table genuinely created), the model's OWN next
// update_todo_list call reset the whole list back to 0 completed --
// nothing was actually lost on the file, but the VISIBLE list regressed
// and the model then re-did already-finished steps (re-wrote the same CSV
// file a second time). update_todo_list is entirely model-authored --
// whatever array it sends becomes the shown state, with nothing checking
// it against what the PREVIOUS call already established. Persisted here,
// keyed by conversationId (survives across separate runAgentTurn calls --
// one per user message -- unlike anything scoped inside runExecutorLoop),
// and merged against on every real update_todo_list dispatch: a content
// string that was already 'completed' before can never regress to
// something else just because a later call forgot it was done.
const conversationTodoState = new Map<string, { content: string; status: string }[]>();

// The task list the person sees during a turn.
export class TodoList {
  // Explicit follow-up request 2026-08-09: the subagent used to build its
  // own todo list from the task text, in its own words -- a different
  // breakdown than the parent's, so the visible panel flickered between
  // two wordings as control passed back and forth. Fully hiding the
  // subagent's updates fixed the flicker but broke the OTHER explicit
  // request underneath it -- real, incremental progress while it works,
  // not just one jump at the very start and one at the very end. Fix:
  // don't hide either side, make them the SAME list. Whenever THIS loop
  // (the parent) calls update_todo_list for real, the current items are
  // captured here; a subagent's dispatch below prepends them to
  // the subagent's task, telling it to track against these exact
  // wordings instead of inventing its own -- so its progress updates,
  // once un-hidden, read as real progress on the SAME list, not a
  // second, different one.
  #items: TodoItem[] = [];
  // Real bug found live 2026-08-19, DB-forensics on a real transcript,
  // directly disproving the previous round's own fix: exempting
  // update_todo_list from parseErrorStreakByTool/StuckLoopError entirely
  // (see the __toolArgsParseError interception below) was meant to stop a
  // harmless hiccup from becoming a scary hard stop -- but the real
  // transcript here shows update_todo_list's FIRST call corrupted
  // (`<|...|>` token garbage, same shape as every other confirmed case)
  // SEVEN TIMES IN A ROW over 90 SECONDS, each one silently swallowed by
  // TWO layers at once: this exemption skips the whole diagnostic-message
  // block, AND office/index.ts's own onEvent wrapper never forwards an
  // update_todo_list ActionEvent with an empty/missing todos array to the
  // parent conversation at all (that suppression exists on purpose, to
  // avoid a duplicate/flickering todo list -- see its own doc comment).
  // Stacked together: 90 seconds of real LLM round-trips, zero visible
  // events anywhere, the user saw a frozen "Traitement..." and (reasonably)
  // hit Stop. Removing the exemption entirely would bring back last
  // week's hard StuckLoopError abort for a tool where failure costs
  // nothing real -- also wrong, per the user's own explicit pushback.
  // Fix: update_todo_list gets its OWN bounded escalation (reusing this
  // same map, keyed by its own tool name so it never shares a counter
  // with anything else) that caps out at a DIRECTIVE, never a
  // StuckLoopError -- see todoListDisabledThisTurn below for what happens
  // once that cap is hit.
  disabled = false;
  #conversationId: string | undefined;

  constructor(conversationId: string | undefined) {
    this.#conversationId = conversationId;
  }

  // Action of an update_todo_list call that could not be read.
  //
  // Real UI regression found live 2026-08-18, same transcript: this
  // branch used to emit an ActionEvent with no `todos` field at all
  // even when toolName is update_todo_list -- the frontend's todo
  // widget has nothing left to render off of the most recent
  // update_todo_list ActionEvent in that case, and the visible
  // checklist disappeared entirely (real user report: "la todo
  // liste est partie"), even though the actual tracked state
  // (currentTodoSnapshot) was still correct server-side the whole
  // time. Carrying the last known-good snapshot through here keeps
  // the UI showing what it already correctly knew, instead of
  // losing it over an unrelated parsing failure.
  snapshotAction(): Record<string, unknown> {
    return this.#items.length > 0 ? { kind: 'FileEditorAction', todos: this.#items } : { kind: 'FileEditorAction' };
  }

  // Corrects the arguments of an update in place, or returns the reason not
  // to run it.
  prepareUpdate(args: Record<string, unknown>): string | null {
    if (!Array.isArray(args.todos)) {
      // Real bug found live 2026-08-19: an update_todo_list call that
      // falls through here with no real `todos` array (a parse
      // failure -- see the __toolArgsParseError exemption above for
      // why this tool deliberately reaches this generic path instead
      // of being intercepted -- or any other shape with no todos key)
      // used to reach the generic ActionEvent emission below with
      // whatever `args` it actually had, no `todos` field at all. The
      // frontend's todo widget renders off the most recent
      // update_todo_list ActionEvent's `action.todos` specifically
      // (see ConversationScreen.svelte) -- with nothing there, the
      // whole visible checklist disappeared, same class of bug (and
      // same fix) as the __toolArgsParseError interception's own doc
      // comment below. Carries the last known-good snapshot through so
      // the UI keeps showing what it already correctly knew.
      if (this.#items.length > 0) args.todos = this.#items;
      return null;
    }
    // A real, successfully-parsed call proves the corruption that
    // triggered todoListDisabledThisTurn (see the MAX_PARSE_ERROR_
    // STREAK ceiling above) has cleared -- trust the tool again
    // instead of leaving it permanently disabled for the rest of the
    // turn over a streak that's no longer happening.
    this.disabled = false;
    const incoming: TodoItem[] = args.todos
      .filter((t): t is { content: unknown; status: unknown } => Boolean(t) && typeof t === 'object')
      .map((t) => ({ content: String(t.content ?? ''), status: String(t.status ?? '') }));
    const previous = this.#conversationId ? conversationTodoState.get(this.#conversationId) : undefined;
    // Real bug found live 2026-08-18, DB-forensics on a real stuck-loop
    // report: the office sub-agent's actual task was already fully done
    // (a Word doc AND a PowerPoint had genuinely been created, confirmed
    // via each tool's own success text) -- but instead of answering with
    // a final text message, it called update_todo_list with an EMPTY
    // todos array 3 times in a row, identically. The stuck-loop guard
    // below (correctly, by its own rule) hard-aborted the whole turn on
    // the 3rd one -- but these empty-array calls are already invisible
    // in the UI (see suppressNextTodoObservation in office/index.ts, an
    // earlier anti-flicker fix), so the user saw no lead-up before the
    // abrupt stop, and without this guard the wipe would have also
    // silently discarded the real (correct) progress record. Treating
    // an empty incoming list, while a real non-empty list already
    // exists, as "the model thinks it's done" rather than as a real
    // update: the previous list is preserved untouched (nothing lost),
    // and the model gets an explicit nudge toward its actual next step
    // (answer with final text) instead of a silent no-op it can retry
    // forever. Paired with a matching exemption in the stuck-loop
    // repeat counter itself, just below -- this exact pattern must
    // never by itself trigger a hard StuckLoopError abort, since unlike
    // retrying a failing write, it can never be a wasteful/dangerous
    // repeat in the first place.
    if (incoming.length === 0 && previous && previous.length > 0) {
      this.#items = previous;
      return (
        "La todo list contient déjà des éléments -- envoyer une liste vide ne les efface pas, rien n'a changé. " +
        'Si tu penses avoir terminé la tâche, réponds directement avec un message final (texte), ne rappelle ' +
        "pas update_todo_list. Si un élément doit être marqué comme terminé, renvoie la liste COMPLÈTE " +
        'avec ce statut mis à jour.'
      );
    }
    // See conversationTodoState's doc comment above -- never let a
    // content string that was already 'completed' regress, no matter
    // what this new call says. Merged, not replaced.
    const merged = previous
      ? incoming.map((item) => {
          const prev = previous.find((p) => p.content === item.content);
          return prev?.status === 'completed' ? { ...item, status: 'completed' } : item;
        })
      : incoming;
    this.#items = merged;
    if (this.#conversationId) conversationTodoState.set(this.#conversationId, merged);
    // Rewrite in place so the corrected statuses are what actually
    // gets dispatched/stored/shown below, not the model's regressed
    // original array.
    args.todos = merged;
    return null;
  }

  // Hands a sub-agent the parent's OWN current wording, so its progress
  // updates track the SAME list instead of a second, differently-worded one.
  contextForSubagent(): string {
    if (this.#items.length === 0) return '';
    return (
      '\n\n[Contexte -- todo list actuelle de la tâche globale, à suivre EXACTEMENT avec ces mêmes ' +
      "intitulés via update_todo_list au fur et à mesure -- n'en invente pas une autre] :\n" +
      this.#items.map((t) => `- [${t.status}] ${t.content}`).join('\n')
    );
  }
}
