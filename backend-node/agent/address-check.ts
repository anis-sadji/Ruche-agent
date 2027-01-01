import type { PromptInjectionTaintState } from './prompt-injection';

// Opening https://site/?note=... gives the note to that site, and so does
// typing it in one of its forms. An agent misled by what it read could send
// private data out that way. A link the person wrote, or found in a page, holds
// nothing the agent added: only what the agent wrote itself is checked.

// Their answers hold links from outside. Left out: answers written by an agent,
// by an MCP server or by a script, which could repeat an address made up here.
const SHOWS_LINKS = /^(?:web_(?:search|navigate|read_page|get_text)|search_images|email_read|scrape_|research_|seo_|pricing_|telegram_read|discord_read)/;

const ABSOLUTE = /https?:\/\/[^\s"'<>`\\]+/gi;
// "example.com/page", as people write it.
const BARE = /(?<![@\w./-])(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}(?::\d+)?(?:[/?#][^\s"'<>`\\]*)?/gu;

function parse(raw: string): URL | null {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

const hostOf = (url: URL) => url.host.replace(/^www\./, '');
const keyOf = (url: URL) => `${hostOf(url)}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`;

function addAddress(seen: Set<string>, raw: string, base?: URL): void {
  // The end of a sentence is not part of the link, but may look like it.
  for (const text of new Set([raw, raw.replace(/[.,;:!?)\]}*_]+$/, '')])) {
    let url: URL | null;
    try {
      url = base ? new URL(text, base) : parse(text);
    } catch {
      continue;
    }
    if (!url || !/^https?:$/.test(url.protocol)) continue;
    seen.add(keyOf(url));
    url.hash = '';
    seen.add(keyOf(url));
    seen.add(hostOf(url));
  }
}

export function recordSeenAddresses(state: PromptInjectionTaintState, toolName: string, args: Record<string, unknown>, isMcp: boolean, result: string): void {
  if (isMcp || !SHOWS_LINKS.test(toolName)) return;
  const seen = (state.seenAddresses ??= new Set());
  const asked = JSON.stringify(args);
  const found = result.match(ABSOLUTE) ?? [];
  // A tool often repeats what it was given: that is not a link it found.
  for (const address of found) if (!asked.includes(address.replace(/[.,;:!?)\]}*_]+$/, ''))) addAddress(seen, address);
  // web_navigate lists the links of a page as they are written in it: a (/contact) "Contact".
  const [first] = found;
  const page = first ? parse(first.replace(/\)+$/, '')) : null;
  if (page) for (const link of result.matchAll(/\] a \((.*?)\) "/g)) addAddress(seen, link[1], page);
}

const ADDRESS_ARGUMENT = /^(?:url|urls|start_url|site_url|page_url|uri|href|link|links|sites|website|domain)$/i;

function addressesOf(toolName: string, args: Record<string, unknown>, isMcp: boolean): string[] {
  const found: string[] = [];
  const collect = (value: unknown, name: string): void => {
    if (typeof value === 'string') {
      const text = value.trim();
      if (text && (ADDRESS_ARGUMENT.test(name) || (isMcp && /^https?:\/\/\S+$/i.test(text)))) found.push(text);
    } else if (Array.isArray(value)) value.forEach((item) => collect(item, name));
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) collect(item, key);
  };
  if (toolName === 'open_application') {
    const target = String(args.target ?? '').trim();
    return /^https?:/i.test(target) ? [target] : [];
  }
  // Possibly the address bar of a browser.
  if (toolName === 'desktop_type' || toolName === 'desktop_send_keys') {
    const text = String(args.text ?? args.keys ?? '');
    return [...(text.match(ABSOLUTE) ?? []), ...(text.match(BARE) ?? []).filter((item) => /[/?#]/.test(item))];
  }
  collect(args, '');
  return found;
}

// Where a search goes to the search engine, and nowhere else.
const SEARCH_HOST = /^(?:google\.(?:com|fr|de|es|it|ca|be|ch|co\.uk)|bing\.com|duckduckgo\.com|qwant\.com|ecosia\.org|youtube\.com)$/;
const SEARCH_PARAMETERS = new Set(['q', 'search_query', 'hl', 'gl', 'page', 'start', 'first', 'tbm', 'udm']);

function holdsNothing(url: URL): boolean {
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname)) return true;
  const host = hostOf(url);
  const isHome = url.pathname === '/' && !url.search && !url.hash;
  // Nobody owns every name a message could be hidden in, but one can own
  // every "message.site.com".
  if (isHome && !url.port && /^[a-z0-9-]+\.[a-z][a-z0-9-]+$/.test(host) && host.length <= 40) return true;
  if (url.hash) return false;
  if (/^[a-z-]{2,12}\.wikipedia\.org$/.test(host)) return url.pathname.startsWith('/wiki/') && !url.search;
  return SEARCH_HOST.test(host) && /^\/(?:search|results)?$/.test(url.pathname) && [...url.searchParams.keys()].every((name) => SEARCH_PARAMETERS.has(name));
}

// Long codes, as keys or encoded files are.
const CODED = /(?=[A-Za-z0-9+_=]*\d)(?=[A-Za-z0-9+_=]*[A-Za-z])[A-Za-z0-9+_=]{32,}/;

// 'person': no honest reason to let an AI decide alone.
export function checkAddresses(
  toolName: string,
  args: Record<string, unknown>,
  isMcp: boolean,
  context: { writtenByPerson: string; seenAddresses?: ReadonlySet<string> }
): 'none' | 'review' | 'person' {
  const urls = addressesOf(toolName, args, isMcp).map(parse).filter((url): url is URL => url !== null);
  if (urls.length === 0) return 'none';
  const written = new Set<string>();
  for (const address of [...(context.writtenByPerson.match(ABSOLUTE) ?? []), ...(context.writtenByPerson.match(BARE) ?? [])]) addAddress(written, address);
  let result: 'none' | 'review' = 'none';
  for (const url of urls) {
    if (url.username || url.password) return 'person';
    const key = keyOf(url);
    if (written.has(key) || context.seenAddresses?.has(key) || holdsNothing(url)) continue;
    if (url.href.length > 500 || CODED.test(decodeURIComponentSafely(url.href))) return 'person';
    result = 'review';
  }
  return result;
}

function decodeURIComponentSafely(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// Once accepted, opening the same address again tells nothing more.
export function acceptAddresses(state: PromptInjectionTaintState, toolName: string, args: Record<string, unknown>, isMcp: boolean): void {
  const seen = (state.seenAddresses ??= new Set());
  for (const address of addressesOf(toolName, args, isMcp)) {
    const url = parse(address);
    if (url) seen.add(keyOf(url));
  }
}

// What the person gave can be typed in a form; the rest is checked.
export function typesOwnWords(toolName: string, args: Record<string, unknown>, writtenByPerson: string): boolean {
  if (toolName === 'web_press_key') return [...String(args.key ?? '').trim()].length === 1;
  if (toolName !== 'web_fill') return false;
  const plain = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const text = plain(String(args.text ?? ''));
  return text !== '' && !plain(writtenByPerson).includes(text);
}
