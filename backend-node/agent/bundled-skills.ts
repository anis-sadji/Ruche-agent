import fs from 'fs';
import path from 'path';
import { REPO_DIR } from '../app-paths';

// Ports the old Python backend's global-skills-directory loading: a folder
// of markdown files with YAML frontmatter, bundled at the repo root (one
// level above backend-node/), shipped with the project. 27 files as of this
// port -- mostly git/dev-workflow skills (SSH, PR review, various git
// hosts). Loaded live off disk (not copied into SQLite) so editing/adding a
// file there takes effect on the next message with no restart, matching the
// old behavior.
const BUNDLED_SKILLS_DIR = path.join(REPO_DIR, 'skills');

export type BundledSkill = {
  name: string;
  type: string;
  triggers: string[];
  content: string;
};

function parseFrontmatter(raw: string): { frontmatter: Record<string, unknown>; body: string } | null {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return null;
  const [, fmBlock, body] = match;

  // Minimal YAML subset: "key: value" lines and one "key:\n  - item" list
  // (triggers). The bundled files never use nested objects for the fields
  // we read, so a full YAML parser isn't worth the dependency.
  const frontmatter: Record<string, unknown> = {};
  const lines = fmBlock.split(/\r?\n/);
  let currentListKey: string | null = null;
  for (const rawLine of lines) {
    // Some bundled files indent the whole frontmatter block by one space
    // (still valid YAML -- a uniformly-indented root mapping). Strip leading
    // whitespace on top-level "key:" lines so those aren't silently dropped;
    // list items already tolerated leading whitespace below.
    const line = rawLine.replace(/^\s+(?=[A-Za-z_])/, '');
    if (/^\s*#/.test(line) || !line.trim()) continue;
    const listItem = line.match(/^\s*-\s*(.+)$/);
    if (listItem && currentListKey) {
      (frontmatter[currentListKey] as string[]).push(listItem[1].trim().replace(/^["']|["']$/g, ''));
      continue;
    }
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) {
      const [, key, value] = kv;
      if (value.trim() === '') {
        frontmatter[key] = [];
        currentListKey = key;
      } else {
        frontmatter[key] = value.trim().replace(/^["']|["']$/g, '');
        currentListKey = null;
      }
    }
  }
  return { frontmatter, body: body.trim() };
}

let cache: BundledSkill[] | null = null;
let cacheTime = 0;
const CACHE_TTL_MS = 30_000;

export function getBundledSkills(): BundledSkill[] {
  if (cache && Date.now() - cacheTime < CACHE_TTL_MS) return cache;
  const skills: BundledSkill[] = [];
  let files: string[] = [];
  try {
    files = fs.readdirSync(BUNDLED_SKILLS_DIR).filter((f) => f.endsWith('.md'));
  } catch {
    cache = [];
    cacheTime = Date.now();
    return cache;
  }
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(BUNDLED_SKILLS_DIR, file), 'utf-8');
      const parsed = parseFrontmatter(raw);
      // No frontmatter at all (e.g. README.md) -- not a skill, skip it.
      if (!parsed) continue;
      // Frontmatter present but no explicit `name:` (a few files only set
      // `triggers`) -- fall back to the filename so the skill still loads.
      const name = parsed.frontmatter.name ? String(parsed.frontmatter.name) : file.replace(/\.md$/, '');
      skills.push({
        name,
        type: String(parsed.frontmatter.type ?? 'knowledge'),
        triggers: Array.isArray(parsed.frontmatter.triggers) ? (parsed.frontmatter.triggers as string[]) : [],
        content: parsed.body
      });
    } catch {
      // Skip unreadable/malformed files rather than failing the whole load.
    }
  }
  cache = skills;
  cacheTime = Date.now();
  return skills;
}
