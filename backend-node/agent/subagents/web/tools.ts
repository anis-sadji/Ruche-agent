import fs from 'fs/promises';
import path from 'path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { resolveInWorkspace } from '../../tools';

interface WebSession {
  browser: Browser;
  context: BrowserContext;
  pages: Page[];
  activeIndex: number;
}

let session: WebSession | null = null;

async function ensureSession(): Promise<WebSession> {
  if (session) return session;
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const s: WebSession = { browser, context, pages: [], activeIndex: -1 };
  // Playwright fires 'page' for every new page in this context, including
  // ones created explicitly via context.newPage() below AND ones opened by
  // the page itself (target="_blank" links, window.open) -- one listener
  // covers both, so web_new_tab never double-registers a tab.
  context.on('page', (p) => {
    s.pages.push(p);
    s.activeIndex = s.pages.length - 1;
    p.on('close', () => {
      const idx = s.pages.indexOf(p);
      if (idx !== -1) s.pages.splice(idx, 1);
      if (s.activeIndex >= s.pages.length) s.activeIndex = s.pages.length - 1;
    });
  });
  session = s;
  await context.newPage();
  return s;
}

function activePage(s: WebSession): Page {
  if (s.activeIndex < 0 || !s.pages[s.activeIndex]) {
    throw new Error('Aucun onglet actif -- la session vient peut-être de perdre son dernier onglet.');
  }
  return s.pages[s.activeIndex];
}

export async function closeWebSession(): Promise<void> {
  if (session) {
    try {
      await session.browser.close();
    } catch {
      /* already closed */
    }
    session = null;
  }
}

function locatorFor(page: Page, refOrSelector: string) {
  return /^ref_\d+$/.test(refOrSelector) ? page.locator(`[data-y-ref="${refOrSelector}"]`) : page.locator(refOrSelector);
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function resolveWebOutputPath(workspaceDir: string, targetPath: string | undefined, defaultName: string): string {
  const name = targetPath && targetPath.trim() ? targetPath.trim() : defaultName;
  return resolveInWorkspace(workspaceDir, name, 'web');
}

// Injected into the live page so the model can act on stable [ref_N] handles
// instead of guessing raw CSS selectors blind -- same idea as this app's own
// accessibility-tree browser tool, needed here because the target model has
// no vision and is unreliable at inventing correct selectors from scratch.
async function tagAndListElements(page: Page): Promise<string> {
  type BrowserElementLike = {
    getBoundingClientRect(): { width: number; height: number };
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    tagName: string;
    innerText?: string;
    value?: string;
  };
  type BrowserGlobalLike = {
    document: { querySelectorAll(selector: string): ArrayLike<BrowserElementLike> };
    getComputedStyle(el: BrowserElementLike): { visibility: string; display: string };
  };
  const els = await page.evaluate(() => {
    const browser = globalThis as unknown as BrowserGlobalLike;
    const SEL =
      'a[href], button, input:not([type="hidden"]), textarea, select, [role="button"], [role="link"], ' +
      '[role="textbox"], [role="checkbox"], [role="menuitem"], [role="tab"], [contenteditable="true"]';
    const nodes = Array.from(browser.document.querySelectorAll(SEL));
    const out: { ref: string; tag: string; label: string; extra: string }[] = [];
    let i = 0;
    for (const el of nodes) {
      const rect = el.getBoundingClientRect();
      const style = browser.getComputedStyle(el);
      if (rect.width <= 0 || rect.height <= 0 || style.visibility === 'hidden' || style.display === 'none') continue;
      i += 1;
      const ref = `ref_${i}`;
      el.setAttribute('data-y-ref', ref);
      const tag = el.tagName.toLowerCase();
      const rawLabel =
        el.value ||
        el.innerText ||
        el.getAttribute('placeholder') ||
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        '';
      const label = rawLabel.replace(/\s+/g, ' ').trim().slice(0, 80);
      let extra = '';
      if (tag === 'a') extra = el.getAttribute('href') || '';
      else if (tag === 'input') extra = `type=${el.getAttribute('type') || 'text'}`;
      out.push({ ref, tag, label, extra });
      if (i >= 200) break;
    }
    return out;
  });
  if (els.length === 0) return '(aucun élément interactif visible détecté)';
  return els.map((e) => `[${e.ref}] ${e.tag}${e.extra ? ` (${e.extra})` : ''} "${e.label}"`).join('\n');
}

function normalizeUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

async function toolNavigate(args: Record<string, unknown>): Promise<string> {
  const url = typeof args.url === 'string' ? args.url.trim() : '';
  if (!url) return 'Refused: url is empty -- provide a full URL and retry.';
  const target = normalizeUrl(url);
  const s = await ensureSession();
  const page = activePage(s);
  try {
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (e) {
    return `Error: navigation vers ${target} échouée -- ${errText(e)}`;
  }
  const title = await page.title().catch(() => '');
  const elements = await tagAndListElements(page);
  return `Page chargée : "${title}" (${page.url()})\n\nÉléments interactifs visibles :\n${elements}`;
}

async function toolReadPage(): Promise<string> {
  const s = await ensureSession();
  const page = activePage(s);
  const title = await page.title().catch(() => '');
  const elements = await tagAndListElements(page);
  const tabsInfo = s.pages.map((p, idx) => `  [${idx}]${idx === s.activeIndex ? ' (actif)' : ''} ${p.url()}`).join('\n');
  return `Page actuelle : "${title}" (${page.url()})\nOnglets ouverts :\n${tabsInfo}\n\nÉléments interactifs visibles :\n${elements}`;
}

async function toolClick(args: Record<string, unknown>): Promise<string> {
  const target = typeof args.ref === 'string' ? args.ref.trim() : '';
  if (!target) return 'Refused: ref is empty -- call web_read_page first and pass one of the returned [ref_N] values (or a raw CSS selector), then retry.';
  const s = await ensureSession();
  const page = activePage(s);
  try {
    await locatorFor(page, target).first().click({ timeout: 10000 });
  } catch (e) {
    return `Error: clic sur "${target}" échoué -- ${errText(e)}. Rappelle web_read_page pour rafraîchir la liste (la page a peut-être changé).`;
  }
  await page.waitForTimeout(300);
  return `Clic effectué sur "${target}". Page actuelle : ${page.url()}`;
}

async function toolFill(args: Record<string, unknown>): Promise<string> {
  const target = typeof args.ref === 'string' ? args.ref.trim() : '';
  const text = typeof args.text === 'string' ? args.text : '';
  if (!target) return 'Refused: ref is empty -- call web_read_page first and pass one of the returned [ref_N] values, then retry.';
  const s = await ensureSession();
  const page = activePage(s);
  const locator = locatorFor(page, target);
  try {
    await locator.first().fill(text, { timeout: 10000 });
  } catch (e) {
    return `Error: remplissage de "${target}" échoué -- ${errText(e)}`;
  }
  if (args.submit === true) {
    await locator.first().press('Enter').catch(() => {});
  }
  return `Champ "${target}" rempli.${args.submit === true ? ' Touche Entrée envoyée.' : ''}`;
}

async function toolPressKey(args: Record<string, unknown>): Promise<string> {
  const key = typeof args.key === 'string' ? args.key.trim() : '';
  if (!key) return 'Refused: key is empty.';
  const s = await ensureSession();
  const page = activePage(s);
  try {
    await page.keyboard.press(key);
  } catch (e) {
    return `Error: touche "${key}" invalide -- ${errText(e)}`;
  }
  return `Touche "${key}" envoyée.`;
}

async function toolScroll(args: Record<string, unknown>): Promise<string> {
  const direction = typeof args.direction === 'string' ? args.direction : 'down';
  const amount = typeof args.amount === 'number' && args.amount > 0 ? args.amount : 800;
  const s = await ensureSession();
  const page = activePage(s);
  const dx = direction === 'left' ? -amount : direction === 'right' ? amount : 0;
  const dy = direction === 'up' ? -amount : direction === 'down' ? amount : 0;
  await page.mouse.wheel(dx, dy);
  await page.waitForTimeout(200);
  return `Défilement effectué (${direction}, ${amount}px).`;
}

async function toolScreenshot(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const s = await ensureSession();
  const page = activePage(s);
  const fullPage = args.full_page === true;
  const outPath = resolveWebOutputPath(workspaceDir, typeof args.path === 'string' ? args.path : undefined, `capture_${Date.now()}.png`);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  try {
    await page.screenshot({ path: outPath, fullPage });
  } catch (e) {
    return `Error: capture d'écran échouée -- ${errText(e)}`;
  }
  return `Capture d'écran enregistrée : ${outPath}`;
}

async function toolGetText(): Promise<string> {
  const s = await ensureSession();
  const page = activePage(s);
  let text = '';
  try {
    text = await page.innerText('body');
  } catch (e) {
    return `Error: extraction du texte échouée -- ${errText(e)}`;
  }
  const trimmed = text.replace(/\n{3,}/g, '\n\n').trim();
  const MAX = 8000;
  return trimmed.length > MAX ? `${trimmed.slice(0, MAX)}\n\n[...tronqué, ${trimmed.length} caractères au total]` : trimmed;
}

async function toolExecuteJs(args: Record<string, unknown>): Promise<string> {
  const code = typeof args.code === 'string' ? args.code : '';
  if (!code.trim()) return 'Refused: code is empty.';
  const s = await ensureSession();
  const page = activePage(s);
  try {
    const result = await page.evaluate((src) => {
      // eslint-disable-next-line no-eval
      return (0, eval)(src);
    }, code);
    return `Résultat : ${JSON.stringify(result) ?? 'undefined'}`;
  } catch (e) {
    return `Error: exécution JS échouée -- ${errText(e)}`;
  }
}

async function toolWait(args: Record<string, unknown>): Promise<string> {
  const ms = typeof args.ms === 'number' ? Math.max(0, Math.min(args.ms, 15000)) : 1000;
  const s = await ensureSession();
  const page = activePage(s);
  await page.waitForTimeout(ms);
  return `Attente de ${ms} ms terminée.`;
}

async function toolHistoryNav(args: Record<string, unknown>): Promise<string> {
  const action = typeof args.action === 'string' ? args.action : '';
  const s = await ensureSession();
  const page = activePage(s);
  try {
    if (action === 'back') await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 });
    else if (action === 'forward') await page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 });
    else if (action === 'reload') await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
    else return 'Refused: action must be "back", "forward" or "reload".';
  } catch (e) {
    return `Error: navigation (${action}) échouée -- ${errText(e)}`;
  }
  return `Navigation "${action}" effectuée. Page actuelle : ${page.url()}`;
}

async function toolNewTab(args: Record<string, unknown>): Promise<string> {
  const s = await ensureSession();
  const url = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : undefined;
  const p = await s.context.newPage();
  const idx = s.pages.indexOf(p);
  if (url) {
    try {
      await p.goto(normalizeUrl(url), { waitUntil: 'domcontentloaded', timeout: 30000 });
    } catch (e) {
      return `Nouvel onglet créé (index ${idx}) mais navigation échouée -- ${errText(e)}`;
    }
  }
  return `Nouvel onglet créé, index ${idx}, actif. URL : ${p.url()}`;
}

async function toolSwitchTab(args: Record<string, unknown>): Promise<string> {
  const s = await ensureSession();
  const index = typeof args.index === 'number' ? args.index : -1;
  if (index < 0 || index >= s.pages.length) {
    return `Refused: index invalide -- ${s.pages.length} onglet(s) ouvert(s) (0 à ${s.pages.length - 1}).`;
  }
  s.activeIndex = index;
  return `Onglet actif : index ${index}, URL : ${s.pages[index].url()}`;
}

async function toolCloseTab(args: Record<string, unknown>): Promise<string> {
  const s = await ensureSession();
  const index = typeof args.index === 'number' ? args.index : s.activeIndex;
  if (index < 0 || index >= s.pages.length) return 'Refused: index invalide.';
  if (s.pages.length === 1) return 'Refused: impossible de fermer le dernier onglet -- utilise close_browser_session pour terminer la session entière.';
  await s.pages[index].close();
  return `Onglet ${index} fermé. Onglet actif désormais : ${s.activeIndex}.`;
}

async function toolDownload(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const target = typeof args.ref === 'string' ? args.ref.trim() : '';
  if (!target) return "Refused: ref is empty -- appelle web_read_page puis passe le ref du lien/bouton qui déclenche le téléchargement.";
  const s = await ensureSession();
  const page = activePage(s);
  const locator = locatorFor(page, target);
  const explicitPath = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined;
  try {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), locator.first().click()]);
    const suggested = download.suggestedFilename();
    const finalPath = resolveWebOutputPath(workspaceDir, explicitPath, suggested || `download_${Date.now()}`);
    await fs.mkdir(path.dirname(finalPath), { recursive: true });
    await download.saveAs(finalPath);
    return `Fichier téléchargé : ${finalPath}`;
  } catch (e) {
    return `Error: téléchargement échoué -- ${errText(e)}`;
  }
}

async function toolUpload(args: Record<string, unknown>): Promise<string> {
  const target = typeof args.ref === 'string' ? args.ref.trim() : '';
  const filePath = typeof args.file_path === 'string' ? args.file_path.trim() : '';
  if (!target || !filePath) return 'Refused: ref et file_path sont requis.';
  const s = await ensureSession();
  const page = activePage(s);
  try {
    await locatorFor(page, target).first().setInputFiles(filePath);
  } catch (e) {
    return `Error: envoi du fichier échoué -- ${errText(e)}`;
  }
  return `Fichier "${filePath}" attaché au champ "${target}".`;
}

async function toolPdf(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const s = await ensureSession();
  const page = activePage(s);
  const outPath = resolveWebOutputPath(workspaceDir, typeof args.path === 'string' ? args.path : undefined, `page_${Date.now()}.pdf`);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  try {
    await page.pdf({ path: outPath, format: 'A4', printBackground: true });
  } catch (e) {
    return `Error: export PDF échoué -- ${errText(e)} (l'export PDF Chromium ne fonctionne qu'en mode headless).`;
  }
  return `Page exportée en PDF : ${outPath}`;
}

async function toolCloseSession(): Promise<string> {
  const hadSession = session !== null;
  await closeWebSession();
  return hadSession ? 'Session de navigateur fermée.' : "Aucune session active à fermer.";
}

export async function runWebAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  try {
    switch (name) {
      case 'web_navigate':
        return await toolNavigate(args);
      case 'web_read_page':
        return await toolReadPage();
      case 'web_click':
        return await toolClick(args);
      case 'web_fill':
        return await toolFill(args);
      case 'web_press_key':
        return await toolPressKey(args);
      case 'web_scroll':
        return await toolScroll(args);
      case 'web_screenshot':
        return await toolScreenshot(args, workspaceDir);
      case 'web_get_text':
        return await toolGetText();
      case 'web_execute_js':
        return await toolExecuteJs(args);
      case 'web_wait':
        return await toolWait(args);
      case 'web_navigate_history':
        return await toolHistoryNav(args);
      case 'web_new_tab':
        return await toolNewTab(args);
      case 'web_switch_tab':
        return await toolSwitchTab(args);
      case 'web_close_tab':
        return await toolCloseTab(args);
      case 'web_download_file':
        return await toolDownload(args, workspaceDir);
      case 'web_upload_file':
        return await toolUpload(args);
      case 'web_export_pdf':
        return await toolPdf(args, workspaceDir);
      case 'close_browser_session':
        return await toolCloseSession();
      default:
        return `Refused: unknown web tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${errText(e)}`;
  }
}
