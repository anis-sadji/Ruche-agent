import { StuckLoopError } from './stuck-loop';
import type { TodoList } from './todo-list';

// Calls whose arguments were not valid JSON (see providers.ts's
// toolArgsParseError marker).
//
// Real bug found live 2026-08-18, DB-forensics on a real transcript:
// create_word_document was refused 3 TIMES IN A ROW, identically,
// with "path is required and was empty" -- for a task whose own
// instructions never had an empty path anywhere. Root cause: a rich,
// multi-section document (2+ pages, table of contents, tables, icon
// references) makes for a genuinely large tool-call arguments
// payload, and the model's response got cut off mid-generation
// before finishing that JSON (see providers.ts's toolArgsParseError
// marker, set only when a non-empty argument stream failed to parse,
// or came back empty on a truncated response) -- streamOpenAiChat/
// streamAnthropicChat used to silently default this to `{}`, which
// then hit the REAL tool's own generic "path missing" validation.
// That message is TRUE but useless here: the model has no way to
// know its own output was truncated, so it just resent the exact
// same (still-truncated) thing, tripping the stuck-loop guard on the
// 3rd identical refusal. Intercepted here, before any real tool ever
// sees it, so the model gets told the ACTUAL cause and an actionable
// fix (shorten this call's content, or split the work into more,
// smaller calls) instead of chasing a "missing filename" that was
// never the real problem.
// Real bug found live 2026-08-19, DB-forensics + a direct user
// challenge ("ça marchait super bien avec le même modèle depuis
// une semaine"): re-examined with that pushback taken seriously,
// found a real, separate problem THIS SIDE -- before this week, a
// malformed update_todo_list call silently became `{}` and reached
// the plain generic dispatch's harmless "Empty todo list -- nothing
// to show.", the model just moved on invisibly. A first fix
// exempted update_todo_list from this whole block entirely -- but a
// SECOND real transcript (same day, DB-forensics again) proved that
// was wrong too: its first call corrupted (`<|...|>` token garbage)
// SEVEN TIMES IN A ROW over 90 seconds, each one silently swallowed
// by both this exemption AND office/index.ts's own suppression of
// empty-todos ActionEvents -- 90 seconds of real LLM round-trips
// with zero visible events anywhere, reading as a dead "Traitement…"
// freeze (the user hit Stop). Hiding the diagnostic text from the
// model also removed its only signal that the problem was malformed
// JSON at all -- it just saw "nothing to show" and blindly resent
// the same shape. Fix: update_todo_list goes back through this same
// diagnostic/escalation logic as every other tool (own counter, same
// Map, keyed by its own name) -- but the ceiling below branches: for
// update_todo_list the consequence is a firm directive to stop
// trying and move on (never a StuckLoopError, see
// todoListDisabledThisTurn above), for every OTHER tool it's still
// the real StuckLoopError abort, because there a repeated failure
// really does mean lost content.
export class BrokenArguments {
  // Real bug found live 2026-08-18, DB-forensics on a real transcript: a
  // single create_word_document call FAILED to parse (see providers.ts's
  // toolArgsParseError marker) 4 TIMES IN A ROW before finally succeeding
  // on the 5th -- each attempt genuinely different-sized content (never
  // byte-identical), so the stuck-loop guard above (which only fires on
  // an EXACT repeat) never caught it and never capped it either -- ~4
  // minutes burned on one tool call, the single biggest contributor to a
  // real complaint of "18 étapes juste pour un Word, c'est devenu très
  // long". The corrective message itself already suggests shortening the
  // content or splitting the work, but a suggestion clearly wasn't enough
  // to change the model's behavior fast enough on its own. Tracks
  // consecutive parse-error failures PER TOOL NAME (reset the moment that
  // tool either succeeds or a DIFFERENT tool is called) so the message
  // can escalate from a suggestion to a directive after repeated misses.
  #streakByTool = new Map<string, number>();
  #todo: TodoList;

  constructor(todo: TodoList) {
    this.#todo = todo;
  }

  // What to tell the model instead of running the call, or null when the
  // arguments are fine.
  check(toolName: string, args: Record<string, unknown>, lastToolResult: string | null): string | null {
    if (typeof args.__toolArgsParseError !== 'string') {
      // Reaching here means this call for this tool name was NOT a parse
      // failure -- clear any streak so a later, unrelated failure on the
      // same tool starts counting from zero again instead of inheriting
      // an old count.
      this.#streakByTool.delete(toolName);
      return null;
    }
    const isTodoList = toolName === 'update_todo_list';
    if (isTodoList && this.#todo.disabled) {
      // Already gave up on tracking todos this turn (see the ceiling
      // branch below) -- no need to re-run the diagnostic/escalation
      // dance on every subsequent attempt, just repeat the same short,
      // cheap refusal so the turn keeps moving.
      return (
        "Todo list toujours désactivée pour cette tâche -- n'essaie plus de la mettre à jour, continue " +
        'directement le travail réel demandé.'
      );
    }
    // See parseErrorStreakByTool's own doc comment above -- escalate
    // from a suggestion to a directive once the same tool has missed
    // repeatedly, instead of letting it re-roll the same oversized
    // content indefinitely.
    const streak = (this.#streakByTool.get(toolName) ?? 0) + 1;
    this.#streakByTool.set(toolName, streak);
    // Real bug found live 2026-08-19, DB-forensics on a real
    // transcript: update_todo_list failed to parse NINE TIMES IN A
    // ROW with no hard stop at all -- the escalating message below
    // (a suggestion, then a directive) was never enough on its own,
    // proven the same way prose-only fixes have proven unreliable
    // everywhere else in this file; the model just kept re-rolling
    // instead of actually shortening anything, and nothing capped
    // it since these calls were ALSO (wrongly, now fixed) exempted
    // from the general stuck-loop counter as if they were harmless
    // empty-todos no-ops. A real hard ceiling here, independent of
    // that counter: past MAX_PARSE_ERROR_STREAK consecutive parse
    // failures on the SAME tool, stop the turn outright instead of
    // trusting one more nudge to work where the last several didn't.
    // Lowered from 6 to 3 (matching MAX_REPEATED_IDENTICAL_CALLS/
    // MAX_EPERM_STREAK's own "3 strikes" convention elsewhere in this
    // file) after a real live run: 6 attempts against a model whose
    // output is corrupted at the token level took ~70 SECONDS of
    // dead time before finally giving up, with nothing visible to
    // the user in the meantime (real complaint: "c'est trop long").
    // The corruption has shown no sign of being a "try one more
    // time and it clears up" problem in any real transcript so far
    // -- failing faster costs nothing real and feels far less stuck.
    // Real transcript, same 2026-08-19 round: inside call_office_agent
    // specifically, office/index.ts's own onEvent wrapper never
    // forwards an update_todo_list ActionEvent with an empty/missing
    // todos array to the parent conversation at all (anti-flicker
    // suppression, see its own doc comment) -- so every attempt here,
    // ceiling included, is completely invisible to the user for as
    // long as it takes. There's zero cost to giving up early (pure
    // bookkeeping, see todoListDisabledThisTurn), so update_todo_list
    // gets a lower ceiling than other tools specifically to shrink
    // that invisible window as much as possible.
    const MAX_PARSE_ERROR_STREAK = isTodoList ? 1 : 3;
    if (streak > MAX_PARSE_ERROR_STREAK) {
      // update_todo_list is pure bookkeeping -- a repeated failure
      // here never loses real content, so unlike every other tool it
      // gets a firm "stop trying, move on" directive instead of a
      // StuckLoopError that would end the whole turn. todoListDisabled
      // ThisTurn short-circuits every later attempt on it (see above)
      // so this same dance doesn't repeat on attempt 5, 6, 7...
      if (isTodoList) {
        this.#todo.disabled = true;
        // Real user report 2026-08-19 ("où est la putain de todo
        // liste"): tried injecting a single generic placeholder item
        // here ("Traitement en cours") when no real list ever
        // succeeded, reasoning that SOMETHING beats a blank widget.
        // Live user feedback on the very next test: worse, not
        // better -- the widget renders todos as real checklist STEPS,
        // so a fake status-message item disguised as a step just
        // reads as nonsense ("c'est quoi cette merde"), actively
        // more confusing than an honestly empty widget. Reverted --
        // when there's genuinely no real plan to show, showing
        // nothing is the honest option; inventing fake content to
        // fill the space was the wrong instinct.
        return (
          `La todo list a échoué à se mettre à jour ${streak} fois d'affilée -- n'essaie plus, ce n'est ` +
          "qu'un outil de suivi, pas obligatoire. Continue directement avec le travail réel demandé."
        );
      }
      throw new StuckLoopError(
        `${toolName} a échoué à générer un JSON valide ${streak} fois d'affilée pour la même raison -- ` +
          "ce n'est pas quelque chose qu'une nouvelle tentative va résoudre. " +
          (lastToolResult ?? '')
      );
    }
    // Unreachable for update_todo_list (its lower ceiling above always
    // fires first, at streak=2) -- this escalation only ever applies
    // to the other, real content-writing tools now.
    const ESCALATE_AFTER = 2;
    const parseErrorText =
      streak > ESCALATE_AFTER
        ? `${args.__toolArgsParseError}\n\nCeci est le ${streak}e échec d'affilée sur ${toolName} pour la ` +
          "même raison. N'essaie plus de renvoyer le contenu complet d'un coup : fais un appel MINIMAL " +
          "maintenant (juste le strict nécessaire -- par exemple un titre et une seule section pour un " +
          'document), puis ajoute le reste du contenu via un ou plusieurs appels séparés supplémentaires.'
        : args.__toolArgsParseError;
    return parseErrorText;
  }
}
