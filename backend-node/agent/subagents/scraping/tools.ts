import fs from 'fs/promises';
import path from 'path';
import { exec } from 'child_process';
import util from 'util';
import { resolveInWorkspace } from '../../tools';

const execAsync = util.promisify(exec);
const PY_EXEC_OPTS = { maxBuffer: 20 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } };

// Same helper as office/tools.ts (own copy, no shared export exists yet) --
// a rejected execAsync only puts the real Python traceback on the error
// object's own stdout/stderr, e.message is just "Command failed: python ...".
function formatExecError(e: unknown): string {
  const err = e as { stdout?: string; stderr?: string; message?: string };
  const detail = [err.stdout, err.stderr].filter((s) => s && s.trim()).join('\n').trim();
  return detail || (e instanceof Error ? e.message : String(e));
}

function slugify(url: string): string {
  const cleaned = url
    .replace(/^https?:\/\//i, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return cleaned || 'page';
}

async function runPyScript(script: string, workspaceDir: string, tag: string): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  const scriptPath = path.join(workspaceDir, `_scraping_${tag}_${Date.now()}.py`);
  await fs.writeFile(scriptPath, script, 'utf8');
  try {
    const { stdout } = await execAsync(`python "${scriptPath}"`, PY_EXEC_OPTS);
    const lastLine = stdout
      .trim()
      .split('\n')
      .filter((l) => l.trim())
      .pop();
    if (!lastLine) return { ok: false, error: 'Le script Python n\'a rien renvoyé.' };
    try {
      return { ok: true, data: JSON.parse(lastLine) };
    } catch {
      return { ok: false, error: `Sortie du script non-JSON : ${lastLine.slice(0, 500)}` };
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

async function toolScrapeUrl(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  if (!rawUrl) return 'Refused: url is empty -- provide a full URL and retry.';
  const url = normalizeUrl(rawUrl);
  const savePathArg = typeof args.save_path === 'string' && args.save_path.trim() ? args.save_path.trim() : undefined;
  const outPath = resolveInWorkspace(workspaceDir, savePathArg ?? `scrape_${slugify(url)}_${Date.now()}.md`, 'scraping');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const script = `
import asyncio, json
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode

async def main():
    try:
        async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
            result = await crawler.arun(url=r'${url}', config=CrawlerRunConfig(cache_mode=CacheMode.BYPASS, page_timeout=45000, verbose=False))
            if result.success:
                md = result.markdown.raw_markdown if hasattr(result.markdown, 'raw_markdown') else str(result.markdown)
                with open(r'${outPath}', 'w', encoding='utf-8') as f:
                    f.write(md)
                print(json.dumps({"success": True, "status_code": result.status_code, "url": result.url, "chars": len(md)}))
            else:
                print(json.dumps({"success": False, "status_code": result.status_code, "error": result.error_message}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))

asyncio.run(main())
`;
  const res = await runPyScript(script, workspaceDir, 'url');
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data;
  if (!data.success) return `Error: crawl de ${url} échoué -- ${data.error || 'raison inconnue'} (code ${data.status_code ?? '?'}).`;
  const preview = await fs.readFile(outPath, 'utf8').then((t) => t.slice(0, 600)).catch(() => '');
  return `Page récupérée avec succès (${data.chars} caractères) : ${outPath}\n\nAperçu :\n${preview}${data.chars > 600 ? '\n[...voir le fichier complet]' : ''}`;
}

async function toolScrapeUrlsBatch(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrls = Array.isArray(args.urls) ? (args.urls as unknown[]).filter((u): u is string => typeof u === 'string') : [];
  const urls = rawUrls.map((u) => u.trim()).filter(Boolean).map(normalizeUrl);
  if (urls.length === 0) return 'Refused: urls is empty -- provide at least one URL.';
  if (urls.length > 30) return `Refused: ${urls.length} URLs demandées, maximum 30 par appel -- découpe en plusieurs appels.`;
  const savePathArg = typeof args.save_path === 'string' && args.save_path.trim() ? args.save_path.trim() : undefined;
  const outPath = resolveInWorkspace(workspaceDir, savePathArg ?? `scrape_batch_${Date.now()}.md`, 'scraping');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const script = `
import asyncio, json
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode

URLS = ${JSON.stringify(urls)}

async def main():
    out = []
    try:
        async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
            results = await crawler.arun_many(URLS, config=CrawlerRunConfig(cache_mode=CacheMode.BYPASS, stream=False, page_timeout=45000, verbose=False))
            for r in results:
                if r.success:
                    md = r.markdown.raw_markdown if hasattr(r.markdown, 'raw_markdown') else str(r.markdown)
                    out.append({"url": r.url, "success": True, "chars": len(md), "markdown": md})
                else:
                    out.append({"url": r.url, "success": False, "error": r.error_message})
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
        return
    with open(r'${outPath}', 'w', encoding='utf-8') as f:
        for item in out:
            f.write(f"\\n\\n---\\n# {item['url']}\\n\\n")
            f.write(item['markdown'] if item['success'] else f"[ERREUR: {item.get('error')}]")
    summary = [{"url": it["url"], "success": it["success"], "chars": it.get("chars", 0), "error": it.get("error")} for it in out]
    print(json.dumps({"success": True, "count": len(out), "results": summary}))

asyncio.run(main())
`;
  const res = await runPyScript(script, workspaceDir, 'batch');
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data;
  if (!data.success) return `Error: ${data.error || 'échec du crawl par lot'}`;
  const okCount = (data.results as Array<{ success: boolean }>).filter((r) => r.success).length;
  const lines = (data.results as Array<{ url: string; success: boolean; chars: number; error?: string }>)
    .map((r) => (r.success ? `- OK (${r.chars} car.) ${r.url}` : `- ÉCHEC ${r.url} -- ${r.error}`))
    .join('\n');
  return `${okCount}/${data.count} page(s) récupérées avec succès. Résultat combiné : ${outPath}\n\n${lines}`;
}

async function toolExtractStructured(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  const schema = args.schema && typeof args.schema === 'object' ? (args.schema as Record<string, unknown>) : null;
  if (!rawUrl || !schema) return 'Refused: url and schema are required.';
  const url = normalizeUrl(rawUrl);
  if (!schema.baseSelector || !Array.isArray(schema.fields)) {
    return 'Refused: schema must have a "baseSelector" (CSS selector for one repeated item) and a "fields" array (each {name, selector, type: "text"|"attribute", attribute?}).';
  }
  const script = `
import asyncio, json
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode, JsonCssExtractionStrategy

SCHEMA = ${JSON.stringify(schema)}

async def main():
    try:
        strategy = JsonCssExtractionStrategy(SCHEMA)
        run_conf = CrawlerRunConfig(cache_mode=CacheMode.BYPASS, extraction_strategy=strategy, page_timeout=45000, verbose=False)
        async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
            result = await crawler.arun(url=r'${url}', config=run_conf)
            if result.success and result.extracted_content:
                data = json.loads(result.extracted_content)
                print(json.dumps({"success": True, "data": data}))
            else:
                print(json.dumps({"success": False, "error": result.error_message or "aucune donnée extraite (vérifie baseSelector/fields)"}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))

asyncio.run(main())
`;
  const res = await runPyScript(script, workspaceDir, 'extract');
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data;
  if (!data.success) return `Error: extraction structurée échouée -- ${data.error}`;
  const items = Array.isArray(data.data) ? data.data : [data.data];
  return `${items.length} élément(s) extrait(s) :\n${JSON.stringify(items, null, 2)}`;
}

async function toolDeepCrawl(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrl = typeof args.start_url === 'string' ? args.start_url.trim() : '';
  if (!rawUrl) return 'Refused: start_url is empty.';
  const startUrl = normalizeUrl(rawUrl);
  const maxDepth = Math.max(0, Math.min(typeof args.max_depth === 'number' ? args.max_depth : 1, 3));
  const maxPages = Math.max(1, Math.min(typeof args.max_pages === 'number' ? args.max_pages : 10, 40));
  const sameDomainOnly = args.same_domain_only !== false;
  const domain = new URL(startUrl).hostname;
  const savePathArg = typeof args.save_path === 'string' && args.save_path.trim() ? args.save_path.trim() : undefined;
  const outPath = resolveInWorkspace(workspaceDir, savePathArg ?? `scrape_deep_${slugify(startUrl)}_${Date.now()}.md`, 'scraping');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const script = `
import asyncio, json
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode
from crawl4ai.deep_crawling import BFSDeepCrawlStrategy
from crawl4ai.deep_crawling.filters import FilterChain, DomainFilter

async def main():
    filters = FilterChain([DomainFilter(allowed_domains=['${domain}'])]) if ${sameDomainOnly ? 'True' : 'False'} else None
    strategy = BFSDeepCrawlStrategy(max_depth=${maxDepth}, max_pages=${maxPages}, include_external=${sameDomainOnly ? 'False' : 'True'}, filter_chain=filters)
    run_conf = CrawlerRunConfig(deep_crawl_strategy=strategy, stream=True, page_timeout=45000, cache_mode=CacheMode.BYPASS, verbose=False)
    pages = []
    try:
        async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
            gen = await crawler.arun(r'${startUrl}', config=run_conf)
            async for result in gen:
                if result.success:
                    md = result.markdown.raw_markdown if hasattr(result.markdown, 'raw_markdown') else str(result.markdown)
                    depth = result.metadata.get('depth', 0) if result.metadata else 0
                    pages.append({"url": result.url, "depth": depth, "markdown": md})
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
        return
    with open(r'${outPath}', 'w', encoding='utf-8') as f:
        for p in sorted(pages, key=lambda x: x['depth']):
            f.write(f"\\n\\n---\\n# (profondeur {p['depth']}) {p['url']}\\n\\n")
            f.write(p['markdown'])
    print(json.dumps({"success": True, "pages_crawled": len(pages)}))

asyncio.run(main())
`;
  const res = await runPyScript(script, workspaceDir, 'deep');
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data;
  if (!data.success) return `Error: ${data.error || 'échec du crawl en profondeur'}`;
  return `${data.pages_crawled} page(s) crawlées (profondeur max ${maxDepth}, ${maxPages} pages max, domaine ${sameDomainOnly ? domain + ' uniquement' : 'et externes'}). Résultat combiné : ${outPath}`;
}

async function toolScreenshot(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  if (!rawUrl) return 'Refused: url is empty.';
  const url = normalizeUrl(rawUrl);
  const savePathArg = typeof args.save_path === 'string' && args.save_path.trim() ? args.save_path.trim() : undefined;
  const outPath = resolveInWorkspace(workspaceDir, savePathArg ?? `scrape_screenshot_${slugify(url)}_${Date.now()}.png`, 'scraping');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const script = `
import asyncio, json, base64
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode

async def main():
    try:
        run_conf = CrawlerRunConfig(screenshot=True, cache_mode=CacheMode.BYPASS, page_timeout=45000, verbose=False)
        async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
            result = await crawler.arun(url=r'${url}', config=run_conf)
            if result.success and result.screenshot:
                with open(r'${outPath}', 'wb') as f:
                    f.write(base64.b64decode(result.screenshot))
                print(json.dumps({"success": True}))
            else:
                print(json.dumps({"success": False, "error": result.error_message or "pas de capture produite"}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))

asyncio.run(main())
`;
  const res = await runPyScript(script, workspaceDir, 'shot');
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.data.success) return `Error: capture d'écran échouée -- ${res.data.error}`;
  return `Capture d'écran enregistrée : ${outPath}`;
}

async function toolPdf(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  if (!rawUrl) return 'Refused: url is empty.';
  const url = normalizeUrl(rawUrl);
  const savePathArg = typeof args.save_path === 'string' && args.save_path.trim() ? args.save_path.trim() : undefined;
  const outPath = resolveInWorkspace(workspaceDir, savePathArg ?? `scrape_pdf_${slugify(url)}_${Date.now()}.pdf`, 'scraping');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const script = `
import asyncio, json
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode

async def main():
    try:
        run_conf = CrawlerRunConfig(pdf=True, cache_mode=CacheMode.BYPASS, page_timeout=45000, verbose=False)
        async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
            result = await crawler.arun(url=r'${url}', config=run_conf)
            if result.success and result.pdf:
                with open(r'${outPath}', 'wb') as f:
                    f.write(result.pdf)
                print(json.dumps({"success": True}))
            else:
                print(json.dumps({"success": False, "error": result.error_message or "pas de PDF produit"}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))

asyncio.run(main())
`;
  const res = await runPyScript(script, workspaceDir, 'pdf');
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.data.success) return `Error: export PDF échoué -- ${res.data.error}`;
  return `Page exportée en PDF : ${outPath}`;
}

export async function runScrapingAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  try {
    switch (name) {
      case 'scrape_url':
        return await toolScrapeUrl(args, workspaceDir);
      case 'scrape_urls_batch':
        return await toolScrapeUrlsBatch(args, workspaceDir);
      case 'scrape_extract_structured':
        return await toolExtractStructured(args, workspaceDir);
      case 'scrape_deep_crawl':
        return await toolDeepCrawl(args, workspaceDir);
      case 'scrape_screenshot':
        return await toolScreenshot(args, workspaceDir);
      case 'scrape_export_pdf':
        return await toolPdf(args, workspaceDir);
      default:
        return `Refused: unknown scraping tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
}
