import type { ChatMessage } from './providers';

// A single tool-heavy turn (up to ABSOLUTE_MAX_TURNS iterations below) resends
// its WHOLE running loopMessages on every single model call -- unlike cross-turn
// history (see condenser.ts), nothing bounded the size of a long in-turn
// tool-calling sequence: a 15-20 call turn with a few large results (a big
// file read, a long page fetch) means every later call in that SAME turn
// re-pays for content the model already saw and acted on. Two cheap,
// no-LLM-call passes over a fresh VIEW of loopMessages (never mutates the
// real array, same principle as condenser.ts) right before each streamChat:
//   1. Dedupe -- an identical tool result appearing more than once (e.g. the
//      same file read twice) keeps only the newest copy, older ones become a
//      short back-reference.
//   2. Truncate -- once beyond the most recent PROTECT_RECENT_TOOL_RESULTS
//      tool results, a large one gets replaced with a short placeholder
//      instead of resent verbatim forever.
// Ported from hermes agent's context_compressor.py (_prune_old_tool_results),
// scoped down for a single turn instead of a whole conversation.
const PROTECT_RECENT_TOOL_RESULTS = 4;
const PRUNE_TOOL_RESULT_MIN_CHARS = 300;

export function pruneToolResultsForContext(loopMessages: ChatMessage[]): ChatMessage[] {
  const toolIndices = loopMessages.reduce<number[]>((acc, m, i) => {
    if (m.role === 'tool' && m.content.length >= PRUNE_TOOL_RESULT_MIN_CHARS) acc.push(i);
    return acc;
  }, []);
  if (toolIndices.length === 0) return loopMessages;

  const result = [...loopMessages];

  // Pass 1: dedupe, newest copy of identical content wins.
  const seenContent = new Map<string, number>();
  for (let j = toolIndices.length - 1; j >= 0; j--) {
    const i = toolIndices[j];
    const content = result[i].content;
    if (seenContent.has(content)) {
      result[i] = { ...result[i], content: '[Résultat identique à un appel plus récent dans ce même tour]' };
    } else {
      seenContent.set(content, i);
    }
  }

  // Pass 2: truncate old, large results beyond the protected recent window.
  const protectFrom = toolIndices.length - PROTECT_RECENT_TOOL_RESULTS;
  for (let j = 0; j < protectFrom; j++) {
    const i = toolIndices[j];
    const content = result[i].content;
    if (content.startsWith('[Résultat identique')) continue;
    result[i] = {
      ...result[i],
      content: `[Ancien résultat d'outil tronqué pour économiser du contexte -- ${content.length} caractères à l'origine]`
    };
  }

  return result;
}
