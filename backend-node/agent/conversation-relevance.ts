// Cross-conversation continuity (explicit request): unlike manage_memory
// (short, durable FACTS the agent explicitly chooses to save) or the
// condenser (compresses ONE conversation's own history as it grows), this
// surfaces relevant CONTENT from a DIFFERENT past conversation the person
// never asked to remember anything from -- e.g. asking about "hermes"
// again in a new conversation should be able to draw on what was already
// found last time, without them having to repeat context by hand.
//
// Same local embeddings as tools/skills (see vector-search.ts), but with a
// real absolute score floor instead of pure top-K ranking -- calibrated
// live against this app's own real conversation history: genuine matches
// (asking about the same topic as a past conversation, in different words)
// scored 0.79-0.86, while off-topic queries ("quelle heure il est ?",
// "raconte moi une blague") still topped out at 0.66-0.71 against
// whatever past conversation happened to be the closest fit. A false
// positive here is worse than for tools/skills -- it puts a wrong, possibly
// misleading past exchange in front of the model, not just an extra unused
// tool description -- so unlike tool-relevance.ts/skill-relevance.ts this
// keeps a floor, sitting in the real gap the live numbers showed.
import { db } from '../db';
import { upsertEmbedding, searchSimilar } from './vector-search';

const NAMESPACE = 'conversation';
const RELEVANCE_FLOOR = 0.75;
const MAX_RELEVANT = 2;
// Bounds indexing cost as history grows -- only the most recently active
// conversations are candidates, old/dormant ones age out rather than being
// re-scanned forever.
const MAX_CANDIDATES = 50;
// Per-conversation excerpt size for both embedding and (if matched)
// injection into the prompt -- enough to place what it was about, cheap
// enough to not matter if it turns out irrelevant and gets re-embedded
// unnecessarily after every reply.
const EXCERPT_CHARS = 1000;
const EXCERPT_EVENTS = 6;

interface ConversationRow {
  id: string;
  title: string | null;
}

interface EventTextRow {
  payload: string;
}

function extractMessageText(payload: string): string {
  try {
    const parsed = JSON.parse(payload);
    const content = parsed?.llm_message?.content;
    if (!Array.isArray(content)) return '';
    return content
      .filter((c: { type?: string }) => c?.type === 'text')
      .map((c: { text?: string }) => c.text ?? '')
      .join(' ');
  } catch {
    return '';
  }
}

function buildExcerpt(conversationId: string): string {
  const events = db
    .prepare(
      `SELECT payload FROM events WHERE conversation_id = ? AND kind = 'MessageEvent' ORDER BY timestamp ASC LIMIT ?`
    )
    .all(conversationId, EXCERPT_EVENTS) as EventTextRow[];
  return events
    .map((e) => extractMessageText(e.payload))
    .join(' ')
    .slice(0, EXCERPT_CHARS);
}

async function indexRecentConversations(excludeId: string | undefined): Promise<Map<string, { title: string; excerpt: string }>> {
  const rows = db
    .prepare(
      `SELECT id, title FROM conversations WHERE id != ? ORDER BY updated_at DESC LIMIT ?`
    )
    .all(excludeId ?? '', MAX_CANDIDATES) as ConversationRow[];

  const byId = new Map<string, { title: string; excerpt: string }>();
  const keys: string[] = [];
  for (const row of rows) {
    const excerpt = buildExcerpt(row.id);
    if (!excerpt.trim()) continue; // Nothing said yet in that conversation -- not a useful candidate.
    const title = row.title ?? '(sans titre)';
    const embedText = `${title}: ${excerpt}`;
    keys.push(row.id);
    byId.set(row.id, { title, excerpt });
    await upsertEmbedding(NAMESPACE, row.id, embedText, null);
  }
  return byId;
}

export interface RelevantConversation {
  title: string;
  excerpt: string;
}

export async function getRelevantPastConversations(
  currentConversationId: string | undefined,
  latestUserText: string
): Promise<RelevantConversation[]> {
  if (!latestUserText.trim()) return [];
  try {
    const byId = await indexRecentConversations(currentConversationId);
    if (byId.size === 0) return [];

    const results = await searchSimilar<null>(NAMESPACE, latestUserText, MAX_RELEVANT);
    return results
      .filter((r) => r.score >= RELEVANCE_FLOOR)
      .map((r) => byId.get(r.key))
      .filter((c): c is RelevantConversation => !!c);
  } catch {
    // Graceful fallback when optional local embeddings aren't installed (light mode).
    return [];
  }
}

export function conversationContinuityPromptBlock(matches: RelevantConversation[]): string {
  if (matches.length === 0) return '';
  const blocks = matches
    .map((m) => `Conversation "${m.title}":\n${m.excerpt}`)
    .join('\n\n');
  return (
    '\n\n<PAST_CONVERSATIONS>\nThe person discussed something related to this message in a DIFFERENT, earlier ' +
    'conversation (not this one) -- use it for continuity if genuinely relevant, but don\'t assume they remember ' +
    'the exact details, and don\'t bring it up unprompted if this message turns out unrelated after all:\n\n' +
    blocks +
    '\n</PAST_CONVERSATIONS>'
  );
}
