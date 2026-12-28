import fs from 'fs/promises';
import path from 'path';
import { exec } from 'child_process';
import util from 'util';

const execAsync = util.promisify(exec);
const PY_EXEC_OPTS = { maxBuffer: 20 * 1024 * 1024, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } };

// Same pattern as scraping/tools.ts and pricing/tools.ts -- a rejected
// execAsync only puts the real Python traceback on the error object's own
// stdout/stderr, e.message is just "Command failed: python ...".
function formatExecError(e: unknown): string {
  const err = e as { stdout?: string; stderr?: string; message?: string };
  const detail = [err.stdout, err.stderr].filter((s) => s && s.trim()).join('\n').trim();
  return detail || (e instanceof Error ? e.message : String(e));
}

async function runPyScript(script: string, workspaceDir: string, tag: string): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  const scriptPath = path.join(workspaceDir, `_seo_${tag}_${Date.now()}_${Math.random().toString(36).slice(2)}.py`);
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

// Shared Python: fetches a page via Crawl4AI (same real headless-browser
// engine already proven reliable by Scraping/Pricing this session -- gets
// the actual rendered DOM, not just a raw HTTP response, since many real
// sites inject their <head> tags via JS) and extracts every on-page SEO
// signal with BeautifulSoup. Real, concrete signals only -- never a vague
// "looks fine" verdict -- so the calling agent explains WHY something is
// good/bad rather than parroting a score.
const PY_AUDIT_HELPER = `
import json
from urllib.parse import urlparse
from bs4 import BeautifulSoup

def audit_html(html, page_url):
    soup = BeautifulSoup(html, 'html.parser')
    domain = urlparse(page_url).netloc

    title_tag = soup.find('title')
    title = title_tag.get_text(strip=True) if title_tag else None

    meta_desc = soup.find('meta', attrs={'name': 'description'})
    meta_description = meta_desc.get('content', '').strip() if meta_desc else None

    meta_robots = soup.find('meta', attrs={'name': 'robots'})
    robots_content = meta_robots.get('content', '').strip() if meta_robots else None

    canonical = soup.find('link', rel='canonical')
    canonical_href = canonical.get('href') if canonical else None

    viewport = soup.find('meta', attrs={'name': 'viewport'})

    headings = {}
    for level in range(1, 7):
        tags = soup.find_all(f'h{level}')
        headings[f'h{level}'] = [t.get_text(strip=True) for t in tags]

    images = soup.find_all('img')
    images_missing_alt = [img.get('src', '?') for img in images if not img.get('alt', '').strip()]

    og_tags = {m.get('property'): m.get('content') for m in soup.find_all('meta', property=lambda p: p and p.startswith('og:'))}

    json_ld_types = []
    for script in soup.find_all('script', type='application/ld+json'):
        try:
            data = json.loads(script.string or '{}')
            items = data if isinstance(data, list) else [data]
            for it in items:
                if isinstance(it, dict) and '@type' in it:
                    t = it['@type']
                    json_ld_types.extend(t if isinstance(t, list) else [t])
        except Exception:
            continue

    links = soup.find_all('a', href=True)
    internal_links, external_links = 0, 0
    for a in links:
        href = a['href']
        if href.startswith('#') or href.startswith('mailto:') or href.startswith('tel:'):
            continue
        link_domain = urlparse(href).netloc
        if not link_domain or link_domain == domain:
            internal_links += 1
        else:
            external_links += 1

    body_text = soup.get_text(separator=' ', strip=True)
    word_count = len(body_text.split())

    return {
        'url': page_url,
        'https': page_url.startswith('https://'),
        'title': title,
        'title_length': len(title) if title else 0,
        'meta_description': meta_description,
        'meta_description_length': len(meta_description) if meta_description else 0,
        'robots_meta': robots_content,
        'canonical': canonical_href,
        'has_viewport_meta': viewport is not None,
        'headings': headings,
        'h1_count': len(headings['h1']),
        'images_total': len(images),
        'images_missing_alt': len(images_missing_alt),
        'og_tags': og_tags,
        'json_ld_types': list(set(json_ld_types)),
        'internal_links': internal_links,
        'external_links': external_links,
        'word_count': word_count
    }

async def fetch_html(url):
    from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode
    async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
        result = await crawler.arun(url=url, config=CrawlerRunConfig(cache_mode=CacheMode.BYPASS, page_timeout=30000, verbose=False))
        if not result.success:
            return None, result.error_message or f"code {result.status_code}"
        return result.html or '', None
`;

async function toolAuditPage(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  if (!rawUrl) return 'Refused: url is empty.';
  const url = normalizeUrl(rawUrl);
  const script = `${PY_AUDIT_HELPER}
import asyncio, json

async def main():
    html, error = await fetch_html(${pyStr(url)})
    if html is None:
        print(json.dumps({"success": False, "error": error}))
        return
    print(json.dumps({"success": True, "audit": audit_html(html, ${pyStr(url)})}))

asyncio.run(main())
`;
  const res = await runPyScript(script, workspaceDir, 'audit');
  if (!res.ok) return `Error: could not audit ${url} -- ${res.error}`;
  if (!res.data.success) return `Error: could not fetch ${url} -- ${res.data.error} (some sites block automated access).`;
  return formatAudit(res.data.audit);
}

interface Audit {
  url: string;
  https: boolean;
  title: string | null;
  title_length: number;
  meta_description: string | null;
  meta_description_length: number;
  robots_meta: string | null;
  canonical: string | null;
  has_viewport_meta: boolean;
  headings: Record<string, string[]>;
  h1_count: number;
  images_total: number;
  images_missing_alt: number;
  og_tags: Record<string, string>;
  json_ld_types: string[];
  internal_links: number;
  external_links: number;
  word_count: number;
}

function formatAudit(a: Audit): string {
  const issues: string[] = [];
  const good: string[] = [];

  if (!a.https) issues.push('Not served over HTTPS -- a real ranking and trust signal.');
  else good.push('Served over HTTPS.');

  if (!a.title) issues.push('No <title> tag found.');
  else if (a.title_length < 15 || a.title_length > 65) issues.push(`Title is ${a.title_length} characters (recommended ~15-65) -- "${a.title}".`);
  else good.push(`Title length OK (${a.title_length} chars): "${a.title}".`);

  if (!a.meta_description) issues.push('No meta description found.');
  else if (a.meta_description_length < 50 || a.meta_description_length > 160) issues.push(`Meta description is ${a.meta_description_length} characters (recommended ~50-160).`);
  else good.push(`Meta description length OK (${a.meta_description_length} chars).`);

  if (a.h1_count === 0) issues.push('No <h1> found -- every page should have exactly one.');
  else if (a.h1_count > 1) issues.push(`${a.h1_count} <h1> tags found -- should be exactly one.`);
  else good.push('Exactly one <h1>, as recommended.');

  if (a.robots_meta && /noindex/i.test(a.robots_meta)) issues.push(`robots meta tag says "${a.robots_meta}" -- this page is telling search engines NOT to index it.`);
  if (!a.canonical) issues.push('No canonical link tag found.');
  if (!a.has_viewport_meta) issues.push('No viewport meta tag -- likely not mobile-friendly.');
  if (a.images_total > 0 && a.images_missing_alt > 0) issues.push(`${a.images_missing_alt}/${a.images_total} images are missing alt text.`);
  else if (a.images_total > 0) good.push(`All ${a.images_total} images have alt text.`);

  if (a.json_ld_types.length === 0) issues.push('No structured data (JSON-LD) found.');
  else good.push(`Structured data found: ${a.json_ld_types.join(', ')}.`);

  if (Object.keys(a.og_tags).length === 0) issues.push('No Open Graph tags found -- links shared on social media will look bare.');

  if (a.word_count < 300) issues.push(`Only ~${a.word_count} words of visible text -- thin content can rank poorly for competitive terms.`);

  const lines = [
    `SEO audit for ${a.url}:`,
    `- ${a.internal_links} internal link(s), ${a.external_links} external link(s), ~${a.word_count} words.`,
    '',
    issues.length > 0 ? `Issues found (${issues.length}):` : 'No issues found.',
    ...issues.map((i) => `  - ${i}`),
    '',
    good.length > 0 ? `Working correctly (${good.length}):` : '',
    ...good.map((g) => `  - ${g}`)
  ].filter((l) => l !== '');
  return lines.join('\n');
}

async function toolCheckTechnical(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  if (!rawUrl) return 'Refused: url is empty.';
  const url = normalizeUrl(rawUrl);
  const script = `
import json, urllib.request
from urllib.parse import urlparse

def try_fetch(u):
    try:
        req = urllib.request.Request(u, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, resp.read().decode('utf-8', errors='replace')
    except Exception as e:
        return None, str(e)

parsed = urlparse(${pyStr(url)})
root = f"{parsed.scheme}://{parsed.netloc}"

robots_status, robots_body = try_fetch(root + '/robots.txt')
sitemap_status, sitemap_body = try_fetch(root + '/sitemap.xml')

result = {
    "https": parsed.scheme == "https",
    "robots_txt_found": robots_status == 200,
    "robots_txt_has_sitemap_directive": bool(robots_status == 200 and 'sitemap:' in (robots_body or '').lower()),
    "sitemap_xml_found": sitemap_status == 200,
    "sitemap_xml_looks_valid": bool(sitemap_status == 200 and ('<urlset' in (sitemap_body or '') or '<sitemapindex' in (sitemap_body or '')))
}
print(json.dumps(result))
`;
  const res = await runPyScript(script, workspaceDir, 'technical');
  if (!res.ok) return `Error: ${res.error}`;
  const d = res.data as {
    https: boolean;
    robots_txt_found: boolean;
    robots_txt_has_sitemap_directive: boolean;
    sitemap_xml_found: boolean;
    sitemap_xml_looks_valid: boolean;
  };
  const lines = [`Technical SEO check for ${url}:`];
  lines.push(d.https ? '- HTTPS: OK.' : '- HTTPS: NOT served over HTTPS.');
  lines.push(d.robots_txt_found ? '- robots.txt: found.' : '- robots.txt: NOT found (search engines assume everything is crawlable, which is usually fine, but no explicit control either).');
  if (d.robots_txt_found) lines.push(d.robots_txt_has_sitemap_directive ? '  - references a sitemap. Good.' : '  - does NOT reference a sitemap.');
  lines.push(d.sitemap_xml_found ? '- sitemap.xml: found.' : '- sitemap.xml: NOT found at the default location (/sitemap.xml) -- it may exist elsewhere and just not be at the default path.');
  if (d.sitemap_xml_found) lines.push(d.sitemap_xml_looks_valid ? '  - looks like valid XML sitemap content.' : '  - found but does not look like a valid sitemap (missing <urlset>/<sitemapindex>).');
  return lines.join('\n');
}

async function toolCheckAiVisibility(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
  if (!rawUrl) return 'Refused: url is empty.';
  const url = normalizeUrl(rawUrl);
  const script = `${PY_AUDIT_HELPER}
import asyncio, json, urllib.request
from urllib.parse import urlparse

def try_fetch(u):
    try:
        req = urllib.request.Request(u, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status == 200
    except Exception:
        return False

async def main():
    html, error = await fetch_html(${pyStr(url)})
    if html is None:
        print(json.dumps({"success": False, "error": error}))
        return
    a = audit_html(html, ${pyStr(url)})
    parsed = urlparse(${pyStr(url)})
    root = f"{parsed.scheme}://{parsed.netloc}"
    llms_txt_found = try_fetch(root + '/llms.txt')

    headings = a['headings']
    # A skipped level (e.g. an h3 with no h2 anywhere before it in the
    # document) makes the page's structure harder for an AI answer-engine
    # to parse into a clean outline -- real, checkable signal, not a guess.
    present_levels = [lvl for lvl in range(1, 7) if headings[f'h{lvl}']]
    skipped_level = any(present_levels[i+1] - present_levels[i] > 1 for i in range(len(present_levels) - 1)) if len(present_levels) > 1 else False

    has_faq_schema = any('FAQ' in t for t in a['json_ld_types'])

    print(json.dumps({
        "success": True,
        "llms_txt_found": llms_txt_found,
        "has_faq_schema": has_faq_schema,
        "json_ld_types": a['json_ld_types'],
        "heading_levels_present": present_levels,
        "heading_structure_has_gaps": skipped_level,
        "word_count": a['word_count']
    }))

asyncio.run(main())
`;
  const res = await runPyScript(script, workspaceDir, 'geo');
  if (!res.ok) return `Error: ${res.error}`;
  if (!res.data.success) return `Error: could not fetch ${url} -- ${res.data.error}`;
  const d = res.data as {
    llms_txt_found: boolean;
    has_faq_schema: boolean;
    json_ld_types: string[];
    heading_levels_present: number[];
    heading_structure_has_gaps: boolean;
    word_count: number;
  };
  const lines = [
    `AI-search visibility (GEO/AEO) check for ${url}:`,
    `- llms.txt: ${d.llms_txt_found ? 'found' : 'not found'} (an emerging, still-optional convention for guiding AI crawlers -- most sites don't have one yet, its absence alone is not a real problem).`,
    `- FAQ structured data: ${d.has_faq_schema ? 'found' : 'not found'} (helps AI answer engines quote this page directly for question-style queries).`,
    `- Structured data types present: ${d.json_ld_types.length > 0 ? d.json_ld_types.join(', ') : 'none'}.`,
    `- Heading structure: ${d.heading_structure_has_gaps ? 'has skipped levels (e.g. h3 with no h2 before it) -- harder for an AI to outline this page cleanly.' : 'clean, no skipped levels.'}`,
    `- ~${d.word_count} words of real content for an AI to draw from.`
  ];
  return lines.join('\n');
}

async function toolComparePages(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const urls = Array.isArray(args.urls) ? (args.urls as unknown[]).filter((u): u is string => typeof u === 'string' && u.trim().length > 0) : [];
  if (urls.length === 0) return 'Refused: urls is empty -- give at least 2 URLs to compare.';
  if (urls.length > 10) return `Refused: ${urls.length} URLs in one call exceeds the limit (10) -- split into multiple calls.`;
  const results = await Promise.all(urls.map((u) => toolAuditPage({ url: u }, workspaceDir)));
  return results.map((r, i) => `=== ${normalizeUrl(urls[i])} ===\n${r}`).join('\n\n');
}

export async function runSeoAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  try {
    switch (name) {
      case 'seo_audit_page':
        return await toolAuditPage(args, workspaceDir);
      case 'seo_check_technical':
        return await toolCheckTechnical(args, workspaceDir);
      case 'seo_check_ai_visibility':
        return await toolCheckAiVisibility(args, workspaceDir);
      case 'seo_compare_pages':
        return await toolComparePages(args, workspaceDir);
      default:
        return `Refused: unknown SEO tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
}
