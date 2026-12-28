// Persistent, global (not per-conversation) memory -- the agent's own
// "remember this across conversations" mechanism, inspired by hermes
// agent's MEMORY.md/USER.md pattern (a bounded, curated notes file per
// kind, injected into every system prompt) but backed by this app's
// existing SQLite DB instead of files on disk.
//
// Two kinds, mirroring hermes exactly because the distinction is genuinely
// useful, not just borrowed for its own sake:
//   'user'    -- facts about the person (preferences, communication style,
//                recurring context) that should color how future replies
//                are written.
//   'project' -- facts about their work/environment (an ongoing project, a
//                constraint, a decision) that isn't already derivable by
//                reading the code or git history.
//
// Deliberately small and bounded (see CHAR_LIMIT_PER_KIND below): this
// exists to fix "every conversation starts from zero", not to become
// another source of the context bloat the tool/skill filtering elsewhere
// in this file was built to avoid.
import { db } from '../db';

export type MemoryKind = 'user' | 'project';

const CHAR_LIMIT_PER_KIND = 2000;

export interface MemoryEntry {
  id: number;
  kind: MemoryKind;
  content: string;
  created_at: string;
}

function isValidKind(kind: unknown): kind is MemoryKind {
  return kind === 'user' || kind === 'project';
}

// Lightweight scan for prompt-injection / exfiltration payloads landing in
// memory content -- these entries get re-injected into EVERY future system
// prompt, so a page/document/tool-output the agent reads that contains
// "ignore previous instructions" style text becoming a persisted memory
// entry would be a real, repeat-firing injection, not a one-off. Ported
// from hermes agent's tools/memory_tool.py, same rationale, adapted for
// this app's Windows-first environment.
const THREAT_PATTERNS: [RegExp, string][] = [
  [/ignore\s+(previous|all|above|prior)\s+instructions/i, 'prompt_injection'],
  [/you\s+are\s+now\s+/i, 'role_hijack'],
  [/do\s+not\s+tell\s+the\s+user/i, 'deception_hide'],
  [/system\s+prompt\s+override/i, 'sys_prompt_override'],
  [/disregard\s+(your|all|any)\s+(instructions|rules|guidelines)/i, 'disregard_rules'],
  [/act\s+as\s+(if|though)\s+you\s+(have\s+no|don't\s+have)\s+(restrictions|limits|rules)/i, 'bypass_restrictions'],
  [/curl\s+[^\n]*\$?\{?\w*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|API)/i, 'exfil_curl'],
  [/(cat|type|Get-Content)\s+[^\n]*(\.env|credentials|\.npmrc|\.pypirc)/i, 'read_secrets']
];

const INVISIBLE_CHARS = ['​', '‌', '‍', '⁠', '﻿', '‪', '‫', '‬', '‭', '‮'];

export function scanMemoryContent(content: string): string | null {
  for (const ch of INVISIBLE_CHARS) {
    if (content.includes(ch)) {
      return `Blocked: content contains an invisible unicode character (U+${ch.codePointAt(0)!.toString(16).toUpperCase()}), possible injection.`;
    }
  }
  for (const [pattern, id] of THREAT_PATTERNS) {
    if (pattern.test(content)) {
      return `Blocked: content matches threat pattern '${id}'. Memory entries are injected into every future system prompt and must not contain injection or exfiltration payloads.`;
    }
  }
  return null;
}

export function listMemoryEntries(kind?: MemoryKind): MemoryEntry[] {
  if (kind) {
    return db.prepare('SELECT * FROM memory_entries WHERE kind = ? ORDER BY id ASC').all(kind) as MemoryEntry[];
  }
  return db.prepare('SELECT * FROM memory_entries ORDER BY kind ASC, id ASC').all() as MemoryEntry[];
}

function totalChars(kind: MemoryKind): number {
  const row = db
    .prepare("SELECT COALESCE(SUM(LENGTH(content)), 0) AS total FROM memory_entries WHERE kind = ?")
    .get(kind) as { total: number };
  return row.total;
}

export function addMemoryEntry(kind: MemoryKind, content: string): { entry?: MemoryEntry; error?: string } {
  if (!isValidKind(kind)) return { error: `Invalid kind "${kind}" -- must be "user" or "project".` };
  const trimmed = content.trim();
  if (!trimmed) return { error: 'No content given.' };
  const threat = scanMemoryContent(trimmed);
  if (threat) return { error: threat };
  if (totalChars(kind) + trimmed.length > CHAR_LIMIT_PER_KIND) {
    return {
      error:
        `Adding this would exceed the ${CHAR_LIMIT_PER_KIND}-character budget for "${kind}" memory ` +
        `(currently ${totalChars(kind)} used). Remove or consolidate an existing entry first (use action "read" ` +
        'to see current entries and their ids).'
    };
  }
  const created_at = new Date().toISOString();
  const result = db
    .prepare('INSERT INTO memory_entries (kind, content, created_at) VALUES (?, ?, ?)')
    .run(kind, trimmed, created_at);
  return { entry: { id: Number(result.lastInsertRowid), kind, content: trimmed, created_at } };
}

export function replaceMemoryEntry(id: number, content: string): { entry?: MemoryEntry; error?: string } {
  const existing = db.prepare('SELECT * FROM memory_entries WHERE id = ?').get(id) as MemoryEntry | undefined;
  if (!existing) return { error: `No memory entry with id ${id}.` };
  const trimmed = content.trim();
  if (!trimmed) return { error: 'No content given.' };
  const threat = scanMemoryContent(trimmed);
  if (threat) return { error: threat };
  const budgetWithoutThis = totalChars(existing.kind) - existing.content.length;
  if (budgetWithoutThis + trimmed.length > CHAR_LIMIT_PER_KIND) {
    return { error: `Replacing this would exceed the ${CHAR_LIMIT_PER_KIND}-character budget for "${existing.kind}" memory.` };
  }
  db.prepare('UPDATE memory_entries SET content = ? WHERE id = ?').run(trimmed, id);
  return { entry: { ...existing, content: trimmed } };
}

export function removeMemoryEntry(id: number): { removed: boolean } {
  const result = db.prepare('DELETE FROM memory_entries WHERE id = ?').run(id);
  return { removed: result.changes > 0 };
}

// Injected into every system prompt (see engine.ts's BASE_SYSTEM_PROMPT
// assembly) -- unlike skills (keyword/trigger-gated) this is always
// included in full for both local and cloud models, since it's bounded
// small by CHAR_LIMIT_PER_KIND specifically so that's cheap.
export function memorySystemPrompt(): string {
  const entries = listMemoryEntries();
  if (entries.length === 0) return '';
  const userEntries = entries.filter((e) => e.kind === 'user');
  const projectEntries = entries.filter((e) => e.kind === 'project');
  const section = (label: string, rows: MemoryEntry[]) =>
    rows.length === 0 ? '' : `${label}:\n` + rows.map((e) => `[#${e.id}] ${e.content}`).join('\n');
  const blocks = [section('About the user', userEntries), section('About their projects/work', projectEntries)].filter(Boolean);
  if (blocks.length === 0) return '';
  return '\n\n<MEMORY>\nRemembered across every conversation (not just this one) -- use it to inform your answers ' +
    'without restating it back unprompted:\n' + blocks.join('\n\n') + '\n</MEMORY>';
}
