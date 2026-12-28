import { db } from '../db';
import { streamChat, type ChatMessage, type Provider } from './providers';

// Explicit request: long-running conversations were growing the history
// sent to the model on every single message forever (manager.ts builds it
// from every MessageEvent in the conversation, no cap) -- for a small local
// model especially (Ollama defaults to a 2048-4096 token context unless
// configured otherwise), this eventually either throws a hard error from
// the provider or, worse, silently degrades: the model starts ignoring/
// forgetting earlier parts of the conversation once it's been truncated
// server-side. This folds older messages into a running summary once the
// estimated size crosses a budget -- keep the most recent exchanges verbatim
// (what "the AI lost the thread" complaints are actually about), summarize
// the rest.

db.exec(`
CREATE TABLE IF NOT EXISTS condensations (
  conversation_id TEXT PRIMARY KEY,
  up_to_index INTEGER NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`);

// ~4 characters per token is a standard, good-enough heuristic across most
// tokenizers for English/French text -- precision doesn't matter here since
// the actual goal is "stay safely under budget with real margin", not an
// exact count.
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function historyTokens(messages: ChatMessage[]): number {
  return messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
}

// Budget for the HISTORY portion alone, not the whole request -- there's
// still the system prompt, tool definitions, the new message, and room for
// the model's own reply on top of this. Conservative on purpose: safe even
// for a small local model's default context, while still letting a
// perfectly normal conversation run for a good while on a larger-context
// cloud model before this ever has to do anything.
const HISTORY_TOKEN_BUDGET = 6000;
// How many of the most recent messages always stay verbatim, never folded
// into the summary -- always includes the message that triggered this turn
// (manager.ts persists it before building history), so at minimum the
// immediately-preceding exchange is never what got "forgotten".
const KEEP_RECENT_MESSAGES = 8;

type CondenseArgs = {
  conversationId: string;
  history: ChatMessage[];
  provider: Provider;
  baseUrl: string;
  model: string;
  apiKey: string | null;
};

// Returns the history to actually send to the model -- unmodified if
// already within budget, or condensed (older messages folded into one
// summary message, the most recent ones kept verbatim) if not. Never
// touches the conversation's real event log -- purely a view built fresh
// for this one call, so the full transcript stays intact for the person to
// scroll back through in the UI regardless of what gets sent upstream.
export async function condenseHistoryIfNeeded(args: CondenseArgs): Promise<ChatMessage[]> {
  const { conversationId, history } = args;
  if (historyTokens(history) <= HISTORY_TOKEN_BUDGET) return history;

  const stored = db
    .prepare('SELECT up_to_index, summary FROM condensations WHERE conversation_id = ?')
    .get(conversationId) as { up_to_index: number; summary: string } | undefined;

  // history is always rebuilt from the same append-only event log in the
  // same order, so a previously-recorded index into it is still valid --
  // nothing is ever deleted or reordered underneath it.
  const alreadyCondensedCount = stored ? stored.up_to_index : 0;
  const uncondensed = history.slice(alreadyCondensedCount);
  const toFold = uncondensed.slice(0, Math.max(0, uncondensed.length - KEEP_RECENT_MESSAGES));
  const tail = uncondensed.slice(toFold.length);

  const priorSummaryMessage: ChatMessage[] = stored
    ? [{ role: 'system', content: `Résumé de la conversation précédente : ${stored.summary}` }]
    : [];

  if (toFold.length === 0) {
    // Nothing further can be folded in without eating into the protected
    // recent tail -- pass everything through as-is rather than risk
    // discarding something just referenced. A genuinely tiny context
    // window will still have to cope; this can't shrink a single message.
    return [...priorSummaryMessage, ...uncondensed];
  }

  const transcriptToFold = toFold
    .map((m) => `${m.role === 'user' ? 'Utilisateur' : 'Assistant'}: ${m.content}`)
    .join('\n\n');

  const summaryRequest: ChatMessage[] = [
    {
      role: 'user',
      content:
        (stored
          ? `Voici un résumé de la conversation jusqu'à présent :\n${stored.summary}\n\nVoici la suite à intégrer dans ce résumé :\n\n`
          : `Voici le début d'une conversation à résumer :\n\n`) +
        transcriptToFold +
        `\n\nRésume cette conversation de façon concise mais complète : les faits, décisions, préférences, et ` +
        `tout ce qui reste utile pour la continuer correctement. N'indique pas que c'est un résumé, écris ` +
        `directement le contenu.`
    }
  ];

  let summary: string;
  try {
    const result = await streamChat({
      provider: args.provider,
      baseUrl: args.baseUrl,
      model: args.model,
      apiKey: args.apiKey,
      messages: summaryRequest,
      tools: null,
      onDelta: () => {}
    });
    summary = result.content.trim();
  } catch {
    // Summarizing is a side operation, not the actual turn the person is
    // waiting on -- if the provider hiccups on this extra call, fall back
    // to sending the uncondensed tail rather than failing the whole turn
    // over it.
    return [...priorSummaryMessage, ...uncondensed];
  }
  if (!summary) return [...priorSummaryMessage, ...uncondensed];

  const newUpToIndex = alreadyCondensedCount + toFold.length;
  db.prepare(
    `INSERT INTO condensations (conversation_id, up_to_index, summary, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET up_to_index = excluded.up_to_index, summary = excluded.summary, created_at = excluded.created_at`
  ).run(conversationId, newUpToIndex, summary, new Date().toISOString());

  return [{ role: 'system', content: `Résumé de la conversation précédente : ${summary}` }, ...tail];
}
