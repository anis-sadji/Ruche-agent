// Replaces SPECIALIZED_TOOL_KEYWORDS (engine.ts) -- a hand-maintained
// per-tool keyword list -- with local semantic search (when the optional
// @xenova/transformers embedding package is installed). Falls back to
// returning no extra filtered subset if local embeddings are unavailable
// (light install mode).
import type { ToolDef } from './tools';
import { upsertEmbedding, removeStaleEmbeddings, searchSimilar } from './vector-search';

const NAMESPACE = 'tool';
// No absolute score threshold -- see vector-search.ts's doc comment on the
// bge-m3 migration: its raw cosine scores cluster too tightly (~0.58-0.79
// across BOTH relevant and irrelevant candidates, measured live) for a
// fixed cutoff to mean anything. What IS reliable is its ranking, so this
// takes the top MAX_RELEVANT by rank. For native tool-calling mode a false
// negative here isn't recoverable in-turn (unlike prompt-based mode's
// name-only fallback, see engine.ts's promptBasedToolInstructions) -- the
// tool is simply absent from that turn's API request. Biasing toward false
// positives over false negatives is the right tradeoff here.
const MAX_RELEVANT = 12;

// Embedding the FULL description (some run 400+ words, packed with
// operational caveats) mean-pools away the semantic signal a query needs to
// match against. Use just its opening sentence (same firstSentence()
// truncation engine.ts uses for prompt-based tool listings).
function firstSentence(desc: string): string {
  const sentence = desc.split(/(?<=[.!?])\s/)[0] ?? desc;
  return sentence.length > 160 ? `${sentence.slice(0, 160)}...` : sentence;
}

async function indexTools(tools: ToolDef[]): Promise<void> {
  const keys: string[] = [];
  for (const t of tools) {
    keys.push(t.function.name);
    await upsertEmbedding(NAMESPACE, t.function.name, `${t.function.name}: ${firstSentence(t.function.description ?? '')}`, null);
  }
  removeStaleEmbeddings(NAMESPACE, keys);
}

export async function relevantToolNames(tools: ToolDef[], latestUserText: string): Promise<Set<string>> {
  if (!latestUserText.trim() || tools.length === 0) return new Set();
  try {
    await indexTools(tools);
    const results = await searchSimilar(NAMESPACE, latestUserText, Math.min(tools.length, MAX_RELEVANT));
    return new Set(results.map((r) => r.key));
  } catch {
    // Graceful fallback when optional local embeddings aren't installed.
    return new Set(tools.map((t) => t.function.name));
  }
}
