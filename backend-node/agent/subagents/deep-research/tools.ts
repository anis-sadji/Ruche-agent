import fs from 'fs/promises';
import path from 'path';
import { exec } from 'child_process';
import util from 'util';
import { webSearch } from '../../tools';

const execAsync = util.promisify(exec);
const PY_EXEC_OPTS = { maxBuffer: 20 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } };
const MAX_PAGE_CHARS = 8000;

// Same pattern as scraping/pricing/seo tools.ts -- a rejected execAsync only
// puts the real Python traceback on the error object's own stdout/stderr,
// e.message is just "Command failed: python ...".
function formatExecError(e: unknown): string {
  const err = e as { stdout?: string; stderr?: string; message?: string };
  const detail = [err.stdout, err.stderr].filter((s) => s && s.trim()).join('\n').trim();
  return detail || (e instanceof Error ? e.message : String(e));
}

async function runPyScript(script: string, workspaceDir: string, tag: string): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  const scriptPath = path.join(workspaceDir, `_deepresearch_${tag}_${Date.now()}_${Math.random().toString(36).slice(2)}.py`);
  await fs.writeFile(scriptPath, script, 'utf8');
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`, PY_EXEC_OPTS);
    const lastLine = stdout.trim().split('\n').filter((l) => l.trim()).pop();
    if (!lastLine) return { ok: false, error: 'The script produced no output.' };
    try {
      return { ok: true, data: JSON.parse(lastLine) };
    } catch {
      return { ok: false, error: `Non-JSON output: ${lastLine.slice(0, 500)}` };
    }
  } catch (e) {
    return { ok: false, error: formatExecError(e) };
  } finally {
    await fs.unlink(scriptPath).catch(() => {});
  }
}

function normalizeUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

function pyStr(s: string): string {
  return `r'''${s.replace(/'''/g, "' ''")}'''`;
}

async function toolResearchWebSearch(args: Record<string, unknown>): Promise<string> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return 'Refused: query is empty.';
  const result = await webSearch(query);
  return `Résultats pour "${query}" :\n\n${result}`;
}

// Reuses the exact Crawl4AI engine already proven by Scraping/Pricing/SEO
// this session (real headless-browser render, not a raw HTTP fetch, so
// JS-rendered content is actually seen) -- but unlike Scraping's
// toolScrapeUrl, this does NOT save a file to disk. A research task reads
// many pages transiently just to reason over their content; writing one
// file per page would leave 10-15+ throwaway .md files cluttering the
// workspace for no reason. Content is returned truncated directly in the
// tool result instead.
async function toolResearchFetchPage(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  if (!rawUrl) return 'Refused: url is empty.';
  const url = normalizeUrl(rawUrl);
  const script = `
import asyncio, json
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode

async def main():
    try:
        async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
            result = await crawler.arun(url=${pyStr(url)}, config=CrawlerRunConfig(cache_mode=CacheMode.BYPASS, page_timeout=30000, verbose=False))
            if not result.success:
                print(json.dumps({"success": False, "error": result.error_message or f"code {result.status_code}"}))
                return
            md = result.markdown.raw_markdown if hasattr(result.markdown, "raw_markdown") else str(result.markdown)
            print(json.dumps({"success": True, "url": result.url, "content": md, "chars": len(md)}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))

asyncio.run(main())
`;
  const res = await runPyScript(script, workspaceDir, 'fetch');
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.data.success) return `Error: could not fetch ${url} -- ${res.data.error} (some sites block automated access).`;
  const { content, chars } = res.data as { content: string; chars: number };
  const truncated = chars > MAX_PAGE_CHARS;
  const body = truncated ? `${content.slice(0, MAX_PAGE_CHARS)}\n\n[...tronqué, ${chars} caractères au total -- assez pour évaluer la pertinence de la source]` : content;
  return `Contenu de ${url} :\n\n${body}`;
}

export async function runDeepResearchAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  try {
    switch (name) {
      case 'research_web_search':
        return await toolResearchWebSearch(args);
      case 'research_fetch_page':
        return await toolResearchFetchPage(args, workspaceDir);
      default:
        return `Refused: unknown deep-research tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
}
