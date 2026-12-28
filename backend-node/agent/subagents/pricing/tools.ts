import fs from 'fs/promises';
import * as fsSync from 'fs';
import path from 'path';
import { exec } from 'child_process';
import util from 'util';
import Database from 'better-sqlite3';
import { DATA_DIR } from '../../../data-dir';
import { webSearch, type ToolLlmConfig } from '../../tools';

const execAsync = util.promisify(exec);
const PY_EXEC_OPTS = { maxBuffer: 20 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } };

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function pyStr(s: string): string {
  return `r'''${s.replace(/'''/g, "' ''")}'''`;
}

// Maps this app's own LLM profile (any provider the user configured, or
// 'local'/'ollama') onto Crawl4AI's LiteLLM-style "provider/model" string --
// reused instead of hardcoding a separate model choice, per explicit user
// request ("pourquoi utiliser une IA locale alors qu'on a déjà une API
// qu'on utilise ?"). 'local' (in-process node-llama-cpp, no HTTP server) has
// no endpoint Crawl4AI could call, so the isolated-extraction fallback is
// simply skipped for it -- degrades to the existing text-fallback, not an
// error. Every other provider in this app -- confirmed via providers.ts's
// own doc comment -- speaks the OpenAI-compatible wire format at its own
// base_url except 'anthropic', which is why only those two branches exist.
function toCrawl4aiLlm(cfg: ToolLlmConfig | undefined): { providerModel: string; apiToken: string; baseUrl: string | null } | null {
  if (!cfg || !cfg.model || cfg.provider === 'local') return null;
  if (cfg.provider === 'anthropic') return { providerModel: `anthropic/${cfg.model}`, apiToken: cfg.apiKey ?? '', baseUrl: null };
  return { providerModel: `openai/${cfg.model}`, apiToken: cfg.apiKey ?? 'not-needed', baseUrl: cfg.baseUrl };
}

// Bounds how many Crawl4AI/Chromium subprocesses run at once across a
// compare/bulk_compare call -- real parallelism (wall-clock time close to
// ONE fetch, not the sum) without spawning an unbounded number of headless
// browsers at the same time.
async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

async function runPyScript(script: string, tag: string, workspaceDir: string): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const scriptPath = path.join(workspaceDir, `_pricing_${tag}_${Date.now()}_${Math.random().toString(36).slice(2)}.py`);
  await fs.writeFile(scriptPath, script, 'utf8');
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`, PY_EXEC_OPTS);
    const lastLine = stdout
      .trim()
      .split('\n')
      .filter((l) => l.trim())
      .pop();
    if (!lastLine) return { ok: false, error: "Le script Python n'a rien renvoyé." };
    try {
      return { ok: true, data: JSON.parse(lastLine) };
    } catch {
      return { ok: false, error: `Sortie non-JSON : ${lastLine.slice(0, 500)}` };
    }
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    const detail = [err.stdout, err.stderr].filter((s) => s && s.trim()).join('\n').trim();
    return { ok: false, error: detail || errText(e) };
  } finally {
    await fs.unlink(scriptPath).catch(() => {});
  }
}

// Shared Python: best-effort structured price extraction (Schema.org
// Product JSON-LD first, then common OpenGraph/meta price tags), falling
// back to just returning the cleaned page text -- verified live that
// JSON-LD Product data is NOT reliably present even on major real retail
// sites (e.g. a real cdiscount.com product page had JSON-LD for
// WebSite/BreadcrumbList but not Product), so this NEVER assumes
// structured extraction succeeded -- the caller (the model) always also
// gets the real page text to read the price itself, same as a person
// would. Also verified live: some major sites (confirmed: amazon.fr)
// actively block automated fetches outright (a real 404 "automated access"
// page) -- that surfaces as success=False with a clear error, never a
// silent wrong price.
const PY_EXTRACT_HELPER = `
import re, json

# Returns {"name": ..., "prices": [{"label":..., "price":..., "currency":...}, ...], "source": ...}
# ALWAYS a list -- a real product page can legitimately show several prices
# at once (pack sizes, promo vs regular, unit vs total -- confirmed exactly
# this shape live on real Carrefour/Leclerc-style listing pages), picking
# just one would silently throw information away.
def extract_structured_price(html):
    for m in re.findall(r'<script[^>]+type="application/ld\\+json"[^>]*>(.*?)</script>', html, re.DOTALL | re.IGNORECASE):
        try:
            data = json.loads(m)
        except Exception:
            continue
        candidates = data if isinstance(data, list) else [data]
        if isinstance(data, dict) and '@graph' in data:
            candidates = data['@graph']
        for it in candidates:
            if not isinstance(it, dict):
                continue
            t = it.get('@type')
            if t == 'Product' or (isinstance(t, list) and 'Product' in t):
                offers = it.get('offers')
                offers_list = offers if isinstance(offers, list) else ([offers] if offers else [])
                prices = []
                for off in offers_list:
                    if not isinstance(off, dict):
                        continue
                    if off.get('price') is not None:
                        prices.append({"label": off.get('name'), "price": str(off.get('price')), "currency": off.get('priceCurrency')})
                if prices:
                    return {"name": it.get('name'), "prices": prices, "source": "json-ld"}
    for prop in ['product:price:amount', 'og:price:amount']:
        m = re.search(r'<meta[^>]+property="' + prop + r'"[^>]+content="([^"]+)"', html)
        if m:
            cm = re.search(r'<meta[^>]+property="product:price:currency"[^>]+content="([^"]+)"', html)
            return {"name": None, "prices": [{"label": None, "price": m.group(1), "currency": cm.group(1) if cm else None}], "source": "meta-tag"}
    return None

PRICE_LLM_SCHEMA = {
    "type": "object",
    "properties": {
        "product_name": {"type": "string"},
        "prices": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "label": {"type": "string", "description": "what this price is for -- a variant, size, pack, or 'promo'/'regular'"},
                    "price": {"type": "string"},
                    "currency": {"type": "string"}
                }
            }
        }
    }
}

async def extract_price_llm(crawler, url, provider_model, api_token, base_url):
    from crawl4ai import LLMExtractionStrategy, LLMConfig, CrawlerRunConfig, CacheMode
    strategy = LLMExtractionStrategy(
        llm_config=LLMConfig(provider=provider_model, api_token=api_token, base_url=base_url),
        schema=PRICE_LLM_SCHEMA,
        extraction_type="schema",
        instruction=(
            "Extract every distinct price actually shown for this product (different sizes/variants/packs, "
            "promotional vs regular price). Return an empty prices list if no price is visible -- never invent one."
        ),
        input_format="markdown",
        verbose=False
    )
    run_conf = CrawlerRunConfig(extraction_strategy=strategy, cache_mode=CacheMode.BYPASS, page_timeout=30000, verbose=False)
    result = await crawler.arun(url=url, config=run_conf)
    if not result.success or not result.extracted_content:
        return None
    parsed = json.loads(result.extracted_content)
    obj = parsed[0] if isinstance(parsed, list) and parsed else parsed
    if not isinstance(obj, dict):
        return None
    prices = obj.get('prices') or []
    prices = [p for p in prices if isinstance(p, dict) and p.get('price')]
    if not prices:
        return None
    return {"name": obj.get('product_name'), "prices": prices, "source": "llm"}
`;

interface PriceEntry {
  label?: string | null;
  price: string;
  currency?: string | null;
}
interface ProductFetchResult {
  success: boolean;
  error?: string;
  url?: string;
  structured?: { name?: string | null; prices: PriceEntry[]; source: string } | null;
  text?: string;
}

async function fetchProductRaw(url: string, workspaceDir: string, llmConfig?: ToolLlmConfig): Promise<ProductFetchResult> {
  const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  const llm = toCrawl4aiLlm(llmConfig);
  // The LLM fallback is a SECOND, isolated crawl (same browser instance,
  // reused) -- only attempted when the deterministic pass found nothing, so
  // the extra cost/latency is paid only when it's actually needed.
  const llmFallbackPy = llm
    ? `
            if structured is None:
                try:
                    llm_result = await extract_price_llm(crawler, ${pyStr(target)}, ${pyStr(llm.providerModel)}, ${pyStr(llm.apiToken)}, ${llm.baseUrl ? pyStr(llm.baseUrl) : 'None'})
                    if llm_result:
                        structured = llm_result
                except Exception:
                    pass`
    : '';
  const script = `${PY_EXTRACT_HELPER}
import asyncio, json
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode

async def main():
    try:
        async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
            result = await crawler.arun(url=${pyStr(target)}, config=CrawlerRunConfig(cache_mode=CacheMode.BYPASS, page_timeout=30000, verbose=False))
            if not result.success:
                print(json.dumps({"success": False, "error": result.error_message or f"code {result.status_code}"}))
                return
            html = result.html or ''
            structured = extract_structured_price(html)
            md = result.markdown.raw_markdown if hasattr(result.markdown, 'raw_markdown') else str(result.markdown)${llmFallbackPy}
            print(json.dumps({"success": True, "url": result.url, "structured": structured, "text": md[:3000]}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))

asyncio.run(main())
`;
  const res = await runPyScript(script, 'fetch', workspaceDir);
  if (!res.ok) return { success: false, error: res.error };
  return res.data as ProductFetchResult;
}

function formatProductFetch(target: string, data: ProductFetchResult): string {
  if (!data.success) return `Error: impossible de récupérer ${target} -- ${data.error} (certains grands sites bloquent l'accès automatisé).`;
  const lines = [`Page récupérée : ${data.url}`];
  if (data.structured && data.structured.prices.length > 0) {
    const sourceLabel = data.structured.source === 'llm' ? 'lecture IA isolée' : data.structured.source;
    const priceLines = data.structured.prices.map((p) => `  - ${p.label ? `${p.label} : ` : ''}${p.price} ${p.currency ?? ''}`.trimEnd());
    lines.push(`${data.structured.prices.length} prix détecté(s) automatiquement (${sourceLabel})${data.structured.name ? ` -- ${data.structured.name}` : ''} :`);
    lines.push(...priceLines);
  } else {
    lines.push("Aucun prix détecté automatiquement -- lis le texte de la page ci-dessous pour trouver le/les prix toi-même.");
  }
  lines.push('\nTexte de la page :\n' + (data.text ?? ''));
  return lines.join('\n');
}

// Reuses the SAME search mechanism the main agent's own web_search tool
// already relies on (Brave API when the user has configured a key,
// DuckDuckGo HTML scraping otherwise) instead of a second, weaker
// from-scratch implementation -- verified live that a plain Python
// urllib DDG scraper here hit DuckDuckGo's bot-check page (HTTP 202)
// reliably, exactly the known issue webSearch's own DuckDuckGo fallback
// already documents and was written to at least detect. Both of
// webSearch's own backends (braveWebSearch/duckDuckGoWebSearch) emit the
// same "- title\n  url\n  snippet" shape, so one parser covers both.
function parseSearchResults(text: string): Array<{ title: string; url: string }> {
  const results: Array<{ title: string; url: string }> = [];
  const blocks = text.split('\n\n');
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const title = lines[0].replace(/^-\s*/, '').trim();
    const urlLine = lines.find((l) => /^https?:\/\//i.test(l));
    if (title && urlLine) results.push({ title, url: urlLine });
  }
  return results;
}

interface FindProductResult {
  ok: boolean;
  message: string;
  fetch?: ProductFetchResult;
  topUrl?: string;
}

function looksLikeDirectProductUrl(siteUrl: string): boolean {
  try {
    const u = new URL(/^https?:\/\//i.test(siteUrl) ? siteUrl : `https://${siteUrl}`);
    return u.pathname.length > 1;
  } catch {
    return false;
  }
}

async function findProductRaw(
  query: string,
  siteUrl: string | undefined,
  workspaceDir: string,
  llmConfig?: ToolLlmConfig
): Promise<FindProductResult> {
  // If site_url already points at a specific product page (has a path, not
  // just a bare domain), fetch it directly -- no need to search at all, and
  // avoids depending on web search's own known DuckDuckGo-blocking flakiness
  // for the one case where it isn't actually necessary.
  if (siteUrl && looksLikeDirectProductUrl(siteUrl)) {
    const fetchData = await fetchProductRaw(siteUrl, workspaceDir, llmConfig);
    return { ok: fetchData.success, message: formatProductFetch(siteUrl, fetchData), fetch: fetchData, topUrl: siteUrl };
  }
  const searchQuery = siteUrl ? `site:${new URL(/^https?:\/\//.test(siteUrl) ? siteUrl : `https://${siteUrl}`).hostname} ${query}` : query;
  const searchText = await webSearch(searchQuery);
  const results = parseSearchResults(searchText);
  if (results.length === 0) return { ok: false, message: `Aucun résultat trouvé pour "${query}"${siteUrl ? ` sur ${siteUrl}` : ''}. (recherche : "${searchText.slice(0, 200)}")` };
  const topUrl = results[0].url;
  const fetchData = await fetchProductRaw(topUrl, workspaceDir, llmConfig);
  const otherResults = results.slice(1).map((r) => `- ${r.title} : ${r.url}`);
  const message = `${formatProductFetch(topUrl, fetchData)}\n\nAutres résultats trouvés (non ouverts) :\n${otherResults.join('\n') || '(aucun autre)'}`;
  return { ok: fetchData.success, message, fetch: fetchData, topUrl };
}

async function toolFindProduct(args: Record<string, unknown>, workspaceDir: string, llmConfig?: ToolLlmConfig): Promise<string> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return 'Refused: query is empty (a product name or EAN barcode).';
  const siteUrl = typeof args.site_url === 'string' && args.site_url.trim() ? args.site_url.trim() : undefined;
  const result = await findProductRaw(query, siteUrl, workspaceDir, llmConfig);
  return result.message;
}

async function toolFindDeals(args: Record<string, unknown>): Promise<string> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return 'Refused: query is empty.';
  const siteUrl = typeof args.site_url === 'string' && args.site_url.trim() ? args.site_url.trim() : undefined;
  const searchQuery = siteUrl ? `${query} code promo réduction site:${new URL(/^https?:\/\//.test(siteUrl) ? siteUrl : `https://${siteUrl}`).hostname}` : `${query} code promo réduction bon plan`;
  const searchText = await webSearch(searchQuery);
  const results = parseSearchResults(searchText);
  if (results.length === 0) return `Aucune piste de code promo/bon plan trouvée pour "${query}".`;
  const list = results.map((r) => `- ${r.title} : ${r.url}`).join('\n');
  return `Pistes trouvées (best-effort, AUCUN code n'est vérifié comme fonctionnel -- il faut le tester à la caisse) :\n${list}`;
}

// 10/15 per call is a guaranteed floor, not a ceiling (explicit user
// instruction) -- these caps only guard against a truly runaway single
// call; going over is never a flat refusal, and the tool descriptions/
// system prompt tell the agent it can just call again for the rest. Real
// parallel fetching (mapWithConcurrency) is what makes even the higher
// ceiling actually practical time-wise, not just technically unblocked.
const COMPARE_SOFT_CEILING = 60;
const BULK_ITEM_SOFT_CEILING = 40;
const FETCH_CONCURRENCY = 5;

async function toolCompare(args: Record<string, unknown>, workspaceDir: string, llmConfig?: ToolLlmConfig): Promise<string> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const sites = Array.isArray(args.sites) ? (args.sites as unknown[]).filter((s): s is string => typeof s === 'string') : [];
  if (!query) return 'Refused: query is empty.';
  if (sites.length === 0) return 'Refused: sites is empty -- give at least one site/URL, or use pricing_find_product for a general (non site-specific) search.';
  if (sites.length > COMPARE_SOFT_CEILING) {
    return `Refused: ${sites.length} sites en un seul appel dépasse la limite technique (${COMPARE_SOFT_CEILING}) -- découpe en plusieurs appels pricing_compare successifs.`;
  }
  const results = await mapWithConcurrency(sites, FETCH_CONCURRENCY, (site) => toolFindProduct({ query, site_url: site }, workspaceDir, llmConfig));
  return sites.map((site, i) => `=== ${site} ===\n${results[i]}`).join('\n\n');
}

async function toolBulkCompare(args: Record<string, unknown>, workspaceDir: string, llmConfig?: ToolLlmConfig): Promise<string> {
  const items = Array.isArray(args.items) ? (args.items as Array<{ query?: string; sites?: string[] }>) : [];
  if (items.length === 0) return 'Refused: items is empty.';
  if (items.length > BULK_ITEM_SOFT_CEILING) {
    return `Refused: ${items.length} produits en un seul appel dépasse la limite technique (${BULK_ITEM_SOFT_CEILING}) -- découpe en plusieurs appels pricing_bulk_compare successifs.`;
  }
  // Flatten every (query, site) pair across ALL items into one shared
  // concurrency pool -- item A's 3 sites and item B's 2 sites all fetch
  // together, bounded by ONE global concurrency limit, instead of each
  // item waiting for the previous one to fully finish.
  type Job = { itemIndex: number; query: string; site?: string };
  const jobs: Job[] = [];
  items.forEach((item, itemIndex) => {
    const query = typeof item.query === 'string' ? item.query.trim() : '';
    if (!query) return;
    const sites = Array.isArray(item.sites) ? item.sites.filter((s) => typeof s === 'string') : [];
    if (sites.length > 0) {
      for (const site of sites) jobs.push({ itemIndex, query, site });
    } else {
      jobs.push({ itemIndex, query });
    }
  });
  const jobResults = await mapWithConcurrency(jobs, FETCH_CONCURRENCY, (job) =>
    toolFindProduct({ query: job.query, site_url: job.site }, workspaceDir, llmConfig)
  );
  const parts = items.map((item, itemIndex) => {
    const query = typeof item.query === 'string' ? item.query.trim() : '';
    if (!query) return '(un item sans "query" a été ignoré)';
    const ownJobs = jobs
      .map((j, i) => ({ j, res: jobResults[i] }))
      .filter(({ j }) => j.itemIndex === itemIndex);
    const body = ownJobs.map(({ j, res }) => (j.site ? `=== ${j.site} ===\n${res}` : res)).join('\n\n');
    return `########## ${query} ##########\n${body}`;
  });
  return parts.join('\n\n');
}

// ---------------------------------------------------------------------
// Persistent watchlist (SQLite, same driver already used by the app's own
// internal DB) -- survives across conversations, same reasoning as
// Telegram's saved session: the whole point of tracking is to check back
// later, not just within one turn.
// ---------------------------------------------------------------------

const PRICING_DIR = path.join(DATA_DIR, 'pricing');
let dbInstance: Database.Database | null = null;

function getDb(): Database.Database {
  if (dbInstance) return dbInstance;
  fsSync.mkdirSync(PRICING_DIR, { recursive: true });
  const db = new Database(path.join(PRICING_DIR, 'tracking.db'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS tracked_items (
      alias TEXT PRIMARY KEY,
      query TEXT NOT NULL,
      site_url TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alias TEXT NOT NULL,
      price TEXT,
      currency TEXT,
      product_name TEXT,
      source_url TEXT,
      checked_at TEXT NOT NULL
    );
  `);
  dbInstance = db;
  return db;
}

async function toolTrackAdd(args: Record<string, unknown>): Promise<string> {
  const alias = typeof args.alias === 'string' ? args.alias.trim() : '';
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const siteUrl = typeof args.site_url === 'string' && args.site_url.trim() ? args.site_url.trim() : null;
  if (!alias || !query) return 'Refused: alias and query are required.';
  const db = getDb();
  const existing = db.prepare('SELECT alias FROM tracked_items WHERE alias = ?').get(alias);
  if (existing) return `Refused: "${alias}" est déjà suivi -- utilise un autre alias, ou pricing_track_remove d'abord.`;
  db.prepare('INSERT INTO tracked_items (alias, query, site_url, created_at) VALUES (?, ?, ?, ?)').run(alias, query, siteUrl, new Date().toISOString());
  return `"${alias}" ajouté au suivi (${query}${siteUrl ? ` sur ${siteUrl}` : ' -- recherche générale'}). Utilise pricing_track_check pour relever le prix.`;
}

async function toolTrackList(): Promise<string> {
  const db = getDb();
  const items = db.prepare('SELECT alias, query, site_url, created_at FROM tracked_items ORDER BY created_at DESC').all() as Array<{ alias: string; query: string; site_url: string | null; created_at: string }>;
  if (items.length === 0) return '(aucun produit suivi)';
  return items.map((it) => `- ${it.alias} : "${it.query}"${it.site_url ? ` sur ${it.site_url}` : ''}`).join('\n');
}

async function toolTrackRemove(args: Record<string, unknown>): Promise<string> {
  const alias = typeof args.alias === 'string' ? args.alias.trim() : '';
  if (!alias) return 'Refused: alias is empty.';
  const db = getDb();
  const result = db.prepare('DELETE FROM tracked_items WHERE alias = ?').run(alias);
  if (result.changes === 0) return `Refused: aucun suivi avec l'alias "${alias}".`;
  return `"${alias}" retiré du suivi (historique conservé -- utilise pricing_track_history pour le consulter encore).`;
}

async function toolTrackCheck(args: Record<string, unknown>, workspaceDir: string, llmConfig?: ToolLlmConfig): Promise<string> {
  const alias = typeof args.alias === 'string' && args.alias.trim() ? args.alias.trim() : undefined;
  const db = getDb();
  const items = alias
    ? (db.prepare('SELECT alias, query, site_url FROM tracked_items WHERE alias = ?').all(alias) as Array<{ alias: string; query: string; site_url: string | null }>)
    : (db.prepare('SELECT alias, query, site_url FROM tracked_items').all() as Array<{ alias: string; query: string; site_url: string | null }>);
  if (items.length === 0) return alias ? `Refused: aucun suivi avec l'alias "${alias}".` : '(aucun produit suivi)';
  const founds = await mapWithConcurrency(items, FETCH_CONCURRENCY, (item) =>
    findProductRaw(item.query, item.site_url ?? undefined, workspaceDir, llmConfig)
  );
  const results: string[] = [];
  items.forEach((item, i) => {
    const found = founds[i];
    const prev = db.prepare('SELECT price, currency FROM price_history WHERE alias = ? ORDER BY checked_at DESC LIMIT 1').get(item.alias) as
      | { price: string | null; currency: string | null }
      | undefined;
    const prices = found.fetch?.structured?.prices ?? [];
    // The persistent history stores ONE comparable number per check (the
    // first/primary price found) -- a real product page's OTHER prices
    // (variants/packs) are still reported in this message, just not each
    // tracked as their own separate time series.
    const primary = prices[0];
    const newPrice = primary?.price ?? null;
    const newCurrency = primary?.currency ?? null;
    db.prepare('INSERT INTO price_history (alias, price, currency, product_name, source_url, checked_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      item.alias,
      newPrice,
      newCurrency,
      found.fetch?.structured?.name ?? null,
      found.topUrl ?? item.site_url,
      new Date().toISOString()
    );
    let changeNote = '';
    if (prev?.price && newPrice && prev.price !== newPrice) {
      changeNote = ` -- CHANGEMENT : ${prev.price} ${prev.currency ?? ''} -> ${newPrice} ${newCurrency ?? ''}`;
    } else if (prev?.price && newPrice) {
      changeNote = ' (inchangé)';
    }
    const extraPrices = prices.length > 1 ? ` (+${prices.length - 1} autre(s) prix/variante(s) détecté(s), non suivis individuellement)` : '';
    results.push(
      `- ${item.alias} : ${newPrice ? `${newPrice} ${newCurrency ?? ''}` : '(prix non détecté automatiquement -- utilise pricing_find_product pour lire la page en entier)'}${changeNote}${extraPrices}`
    );
  });
  return results.join('\n');
}

async function toolTrackHistory(args: Record<string, unknown>): Promise<string> {
  const alias = typeof args.alias === 'string' ? args.alias.trim() : '';
  if (!alias) return 'Refused: alias is empty.';
  const db = getDb();
  const rows = db.prepare('SELECT price, currency, checked_at FROM price_history WHERE alias = ? ORDER BY checked_at ASC').all(alias) as Array<{ price: string | null; currency: string | null; checked_at: string }>;
  if (rows.length === 0) return `(aucun historique pour "${alias}" -- utilise pricing_track_check au moins une fois)`;
  return rows.map((r) => `[${r.checked_at}] ${r.price ?? '?'} ${r.currency ?? ''}`).join('\n');
}

export function closePricingDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export async function runPricingAppTool(
  name: string,
  args: Record<string, unknown>,
  workspaceDir: string,
  llmConfig?: ToolLlmConfig
): Promise<string> {
  try {
    switch (name) {
      case 'pricing_find_product':
        return await toolFindProduct(args, workspaceDir, llmConfig);
      case 'pricing_compare':
        return await toolCompare(args, workspaceDir, llmConfig);
      case 'pricing_bulk_compare':
        return await toolBulkCompare(args, workspaceDir, llmConfig);
      case 'pricing_find_deals':
        return await toolFindDeals(args);
      case 'pricing_track_add':
        return await toolTrackAdd(args);
      case 'pricing_track_list':
        return await toolTrackList();
      case 'pricing_track_remove':
        return await toolTrackRemove(args);
      case 'pricing_track_check':
        return await toolTrackCheck(args, workspaceDir, llmConfig);
      case 'pricing_track_history':
        return await toolTrackHistory(args);
      default:
        return `Refused: unknown pricing tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${errText(e)}`;
  }
}
