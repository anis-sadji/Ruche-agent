// Replaces the old hardcoded trigger-phrase matching (bundled knowledge
// skills) and unconditional always-include (every user/agent-created skill,
// every single turn) with local semantic search (when optional
// @xenova/transformers is installed) -- see vector-search.ts's doc comment
// multilingual model specifically. User/agent skills were never filtered at
// all before; now that the agent can create its own via manage_skill (see
// tools.ts), leaving that unbounded was only going to get more expensive
// over time as more accumulate.
import { db } from '../db';
import { getBundledSkills } from './bundled-skills';
import { upsertEmbedding, removeStaleEmbeddings, searchSimilar } from './vector-search';

const NAMESPACE = 'skill';
// No absolute score threshold -- see vector-search.ts's doc comment on the
// bge-m3 migration and tool-relevance.ts's identical reasoning: bge-m3's
// raw cosine scores are too tightly clustered for a fixed cutoff to mean
// anything, but its ranking is reliable, so this takes the top MAX_RELEVANT
// by rank. MAX_RELEVANT itself is the real noise control here (a skill
// excerpt costs more context than a one-line tool description, so this
// stays small).
const MAX_RELEVANT = 6;

export interface SkillEntry {
  name: string;
  content: string;
}

interface Candidate {
  key: string;
  name: string;
  content: string;
}

async function indexCandidates(candidates: Candidate[]): Promise<void> {
  const keys: string[] = [];
  for (const c of candidates) {
    keys.push(c.key);
    // A short excerpt is enough to place a skill semantically and much
    // cheaper to keep re-embedding in sync than the full body -- upsertEmbedding
    // already skips the work entirely when the excerpt hasn't changed.
    const excerpt = c.content.slice(0, 300);
    await upsertEmbedding(NAMESPACE, c.key, `${c.name}: ${excerpt}`, { name: c.name });
  }
  removeStaleEmbeddings(NAMESPACE, keys);
}

// Bundled "repo"-type skills (no relevance question -- foundational,
// like the old system) stay always-on. Bundled "knowledge"-type skills
// and every DB skill (user-created or agent-created via manage_skill) are
// now candidates, included only when semantically relevant to this turn.
export async function getRelevantSkills(latestUserText: string, disabled: Set<string>): Promise<{
  alwaysOn: SkillEntry[];
  relevant: SkillEntry[];
}> {
  const bundled = getBundledSkills().filter((s) => !disabled.has(s.name));
  const dbSkills = (db.prepare('SELECT name, content FROM skills').all() as { name: string; content: string }[]).filter(
    (s) => !disabled.has(s.name)
  );

  const alwaysOn: SkillEntry[] = bundled
    .filter((s) => s.type !== 'knowledge')
    .map((s) => ({ name: s.name, content: s.content }));

  const candidates: Candidate[] = [
    ...bundled.filter((s) => s.type === 'knowledge').map((s) => ({ key: `bundled:${s.name}`, name: s.name, content: s.content })),
    ...dbSkills.map((s) => ({ key: `db:${s.name}`, name: s.name, content: s.content }))
  ];
  if (candidates.length === 0 || !latestUserText.trim()) return { alwaysOn, relevant: [] };

  try {
    await indexCandidates(candidates);
    const results = await searchSimilar<{ name: string }>(NAMESPACE, latestUserText, MAX_RELEVANT);
    const byKey = new Map(candidates.map((c) => [c.key, c]));
    const relevant = results
      .map((r) => byKey.get(r.key))
      .filter((c): c is Candidate => !!c)
      .map((c) => ({ name: c.name, content: c.content }));

    return { alwaysOn, relevant };
  } catch {
    // Graceful fallback when optional local embeddings aren't installed (light mode).
    return { alwaysOn, relevant: [] };
  }
}
