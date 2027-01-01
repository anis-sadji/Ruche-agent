import { StuckLoopError } from './stuck-loop';

const MAX_EPERM_STREAK = 3;

// Real transcript, DB-forensics 2026-08-19, direct user report ("ça tarde
// trop", 4+ minutes on one Excel file): epermStreakByPath below (3 strikes
// on a locked path -> StuckLoopError) is declared INSIDE runExecutorLoop,
// so it's scoped to a single office_subagent turn -- but a genuinely locked
// file (an external process, e.g. antivirus/OneDrive briefly holding a
// handle right after each write, confirmed live: no real Excel lock file
// existed once things settled, so this wasn't the user having it open) can
// stay locked for MINUTES, well past any single subagent turn. The real
// transcript shows THREE separate call_office_agent invocations, each one
// independently rediscovering the exact same locked path via its own fresh
// 3-strikes cycle -- ~1-2 minutes burned per cycle, repeated 3 times, for a
// fact already established the first time. Tracked here PER CONVERSATION
// (survives across every call_office_agent round-trip, same reasoning as
// successfulCreationsByConv above) so a later invocation that hits the
// SAME path everyone already confirmed locked fails fast instead of
// re-running the whole discovery from zero.
const confirmedLockedPathsByConv = new Map<string, Set<string>>();

// Files another program keeps locked.
export class LockedFiles {
  // Real bug found live 2026-08-18, DB-forensics on a real transcript,
  // the worst one yet: a persistent (not transient) lock on ONE specific
  // file -- 20+ write_excel retries, each with genuinely different cell
  // content, interleaved with the model's own increasingly frantic
  // execute_command calls trying to kill Excel.exe / delete the file
  // between attempts, none of it working -- 53 total steps before the
  // user had to interrupt by hand ("53 actions bon sang, je suis
  // fatigué"). Neither loop guard above ever caught this: recentCall
  // Signatures only fires on the exact same call 3 TIMES IN A ROW (every
  // retry here had different content, AND an execute_command call sat
  // between every pair of write_excel attempts, so no two consecutive
  // calls were ever identical); parseErrorStreakByTool is keyed by tool
  // name, and these weren't parse failures at all. Tracked here by the
  // actual FAILURE SIGNATURE instead -- the locked path itself, pulled
  // straight out of the EPERM message -- independent of which tool or
  // what arguments produced it, and independent of how many unrelated
  // calls (like the model's own execute_command attempts) sit in
  // between. A path's count only clears when a call actually targeting
  // that same path succeeds -- an unrelated tool call in between neither
  // increments nor resets it.
  #streakByPath = new Map<string, number>();
  #conversationId: string | undefined;

  constructor(conversationId: string | undefined) {
    this.#conversationId = conversationId;
  }

  #confirmed(): Set<string> | undefined {
    return this.#conversationId ? confirmedLockedPathsByConv.get(this.#conversationId) : undefined;
  }

  // See confirmedLockedPathsByConv's own doc comment above: a path
  // already confirmed locked (3 strikes) by an EARLIER call_office_
  // agent invocation in THIS SAME conversation fails fast here,
  // before even attempting the call, instead of burning another full
  // 3-strikes cycle rediscovering the exact same fact.
  stopIfKnownLocked(args: Record<string, unknown>): void {
    const convLockedPaths = this.#confirmed();
    const alreadyConfirmedLocked =
      convLockedPaths && typeof args.path === 'string' && args.path
        ? [...convLockedPaths].find((p) => p.endsWith(args.path as string) || (args.path as string).endsWith(p))
        : undefined;
    if (alreadyConfirmedLocked) {
      throw new StuckLoopError(
        `Le fichier "${alreadyConfirmedLocked}" a déjà été confirmé verrouillé par un autre programme plus tôt ` +
          "dans cette même tâche -- réessayer ne changera rien depuis ce côté. Vérifiez qu'il n'est pas ouvert " +
          'dans Excel/une autre application, attendez qu’une éventuelle synchronisation (OneDrive, antivirus) ' +
          'se termine, puis réessayez.'
      );
    }
  }

  recordResult(args: Record<string, unknown>, result: string): void {
    const epermMatch = result.match(/EPERM:.*copyfile '([^']+)'/);
    if (epermMatch) {
      const lockedPath = epermMatch[1];
      const streak = (this.#streakByPath.get(lockedPath) ?? 0) + 1;
      this.#streakByPath.set(lockedPath, streak);
      if (streak >= MAX_EPERM_STREAK) {
        if (this.#conversationId) {
          const confirmed = this.#confirmed() ?? new Set<string>();
          confirmed.add(lockedPath);
          confirmedLockedPathsByConv.set(this.#conversationId, confirmed);
        }
        throw new StuckLoopError(
          `Le fichier "${lockedPath}" reste verrouillé par un autre programme après ${streak} tentatives -- ` +
            "ce n'est pas quelque chose qu'une nouvelle tentative ou une commande PowerShell peut résoudre " +
            "depuis ce côté. Vérifiez que le fichier n'est pas ouvert dans Excel/une autre application, " +
            'attendez qu’une éventuelle synchronisation (OneDrive, antivirus) se termine, puis réessayez.'
        );
      }
    } else if (typeof args.path === 'string' && args.path) {
      // args.path is often relative (as the model wrote it) while the
      // EPERM message captured the fully-resolved absolute path -- an
      // exact-match lookup would almost never clear anything, so this
      // checks suffix containment instead (good enough: a match this
      // specific is never going to be a coincidence in practice).
      const target = args.path;
      for (const tracked of [...this.#streakByPath.keys()]) {
        if (tracked.endsWith(target)) this.#streakByPath.delete(tracked);
      }
      const confirmed = this.#confirmed();
      for (const tracked of [...(confirmed ?? [])]) {
        if (tracked.endsWith(target)) confirmed!.delete(tracked);
      }
    }
  }
}
