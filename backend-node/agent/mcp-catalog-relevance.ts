// Same rationale as tool-relevance.ts, applied to the MCP catalog gate in
// mcp.ts's connectMcpServers: marketplace.ts's relevantCatalogNames only
// matches literal substrings from each entry's hand-picked keyword list
// (e.g. ocr's: "ocr", "scan", "image", "photo"...). Explicit request: OCR
// specifically should activate on genuine intent to extract text from a
// scanned document/image, not just because the message happens to contain
// one of those exact words -- a request like "lis-moi ce document, il a été
// scanné" has no listed keyword at all. This runs the same local embedding
// search already used for tool/skill relevance against the catalog's own
// descriptions, unioned with (not replacing) the keyword hits in mcp.ts --
// keyword matches stay as a cheap, exact fallback for entries whose trigger
// words are unambiguous (e.g. "sqlite", "todoist"), this adds the judgment
// call the keyword list alone can't make.
//
// Rank-based, not an absolute score cutoff -- deliberately mirrors
// tool-relevance.ts's own reasoning (bge-m3's cosine scores cluster too
// tightly across relevant/irrelevant candidates for a fixed threshold to
// mean anything, see vector-search.ts). MAX_RELEVANT stays small (3) against
// a catalog of ~15-20 entries so an unrelated turn doesn't spawn unrelated
// child processes just because something ranked "least irrelevant".
import { listCatalog } from '../mcp/marketplace';
import { upsertEmbedding, removeStaleEmbeddings, searchSimilar } from './vector-search';

const NAMESPACE = 'mcp-catalog';
const MAX_RELEVANT = 3;

async function indexCatalog(): Promise<void> {
  const keys: string[] = [];
  for (const s of listCatalog()) {
    keys.push(s.qualifiedName);
    await upsertEmbedding(NAMESPACE, s.qualifiedName, `${s.displayName}: ${s.description}`, null);
  }
  removeStaleEmbeddings(NAMESPACE, keys);
}

export async function semanticRelevantCatalogNames(latestUserText: string): Promise<Set<string>> {
  const catalog = listCatalog();
  if (!latestUserText.trim() || catalog.length === 0) return new Set();
  try {
    await indexCatalog();
    const results = await searchSimilar(NAMESPACE, latestUserText, Math.min(catalog.length, MAX_RELEVANT));
    return new Set(results.map((r) => r.key));
  } catch {
    // Graceful fallback when optional local embeddings aren't installed (light mode).
    return new Set();
  }
}
