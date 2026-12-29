import { db } from '../db';
import { tryDecryptSecret } from '../secrets/crypto';
import type { ChatMessage } from './providers';

const MIN_SECRET_LENGTH = 8;
const CACHE_TTL_MS = 2000;

const REDACTED = '[REDACTED]';
// What the model sees instead of a stored secret. Deliberately distinctive, so
// that containsHiddenSecret() never mistakes ordinary text for a masked value.
export const HIDDEN_SECRET = '[STORED_SECRET_HIDDEN]';

// Non-secret identifiers stored in the shared secrets table (or LLM profile
// metadata) that should never be redacted from ordinary user-visible text.
const NON_SECRET_KEY_RE =
  /^(?:.*_EMAIL_USER|.*_EXPIRES_AT|.*_USERNAME|TELEGRAM_API_ID|AWS_REGION|SLACK_TEAM_ID|JIRA_URL|CONFLUENCE_URL|SALESFORCE_INSTANCE_URL)$/;

let cachedValues: string[] = [];
let cacheExpiresAt = 0;

export function clearSecretScrubCache(): void {
  cachedValues = [];
  cacheExpiresAt = 0;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function loadActiveSecretValues(): string[] {
  const now = Date.now();
  if (now < cacheExpiresAt) return cachedValues;

  const unique = new Set<string>();
  try {
    const secretRows = db.prepare('SELECT name, value FROM secrets').all() as Array<{ name: string; value: string }>;
    for (const row of secretRows) {
      if (!row?.name || typeof row.value !== 'string') continue;
      if (NON_SECRET_KEY_RE.test(row.name)) continue;
      const trimmed = (tryDecryptSecret(row.value) ?? '').trim();
      if (trimmed.length >= MIN_SECRET_LENGTH) unique.add(trimmed);
    }

    const profileRows = db
      .prepare('SELECT api_key FROM llm_profiles WHERE api_key IS NOT NULL')
      .all() as Array<{ api_key: string | null }>;
    for (const row of profileRows) {
      if (typeof row?.api_key !== 'string') continue;
      const trimmed = (tryDecryptSecret(row.api_key) ?? '').trim();
      if (trimmed.length >= MIN_SECRET_LENGTH) unique.add(trimmed);
    }
  } catch {
    // Allow isolated module tests or startup paths before tables exist.
    return [];
  }

  // Sort longest-first so shorter substrings never mask a longer token partially.
  cachedValues = [...unique].sort((a, b) => b.length - a.length);
  cacheExpiresAt = now + CACHE_TTL_MS;
  return cachedValues;
}

function normalizeSecretValues(secretValues: string[]): string[] {
  return [...new Set(secretValues.map((v) => v.trim()).filter((v) => v.length >= MIN_SECRET_LENGTH))].sort(
    (a, b) => b.length - a.length
  );
}

export function scrubSecretsWithValues(text: string, secretValues: string[], marker = REDACTED): string {
  if (!text || secretValues.length === 0) return text;
  const filtered = normalizeSecretValues(secretValues);
  if (filtered.length === 0) return text;
  const pattern = new RegExp(filtered.map(escapeRegExp).join('|'), 'g');
  return text.replace(pattern, marker);
}

// Output-boundary safety net: replaces stored secret values and LLM API keys
// with [REDACTED] before text is emitted to the UI or persisted in events.
export function scrubSecrets(text: string): string {
  if (!text) return text;
  const values = loadActiveSecretValues();
  return scrubSecretsWithValues(text, values);
}

// Arguments that carry a secret being saved. It is not stored yet when the
// action event is emitted, so scrubSecrets() cannot recognise it.
const SECRET_ARGUMENTS: Record<string, string> = { set_secret: 'value', manage_llm_profile: 'apiKey' };

export function redactSecretArguments(toolName: unknown, action: unknown): unknown {
  const key = typeof toolName === 'string' ? SECRET_ARGUMENTS[toolName] : undefined;
  if (!key || !action || typeof action !== 'object' || !(key in action)) return action;
  return { ...action, [key]: REDACTED };
}

// Masks stored secrets in tool results before they are sent to the model:
// with a cloud provider, a key read from a file would otherwise leave this
// machine. Returns a new array, the running conversation is left untouched.
export function hideSecretsInToolResults(
  messages: ChatMessage[],
  secretValues: string[] = loadActiveSecretValues()
): ChatMessage[] {
  if (secretValues.length === 0) return messages;
  return messages.map((m) =>
    m.role === 'tool' ? { ...m, content: scrubSecretsWithValues(m.content, secretValues, HIDDEN_SECRET) } : m
  );
}

// True when a tool call carries the placeholder instead of the real value:
// writing it back would destroy the secret it stands for.
export function containsHiddenSecret(args: unknown): boolean {
  return JSON.stringify(args ?? null).includes(HIDDEN_SECRET);
}

// Masks secrets in streamed text. A secret can be split across several deltas,
// so any tail that could still turn into one is held back until the next
// push() or the final flush().
export function createSecretStreamMasker(secretValues: string[] = loadActiveSecretValues()): {
  push: (delta: string) => string;
  flush: () => string;
} {
  const values = normalizeSecretValues(secretValues);
  let pending = '';

  const drain = (final: boolean): string => {
    let out = '';
    let i = 0;
    while (i < pending.length) {
      const remaining = pending.length - i;
      if (!final && values.some((v) => v.length > remaining && v.startsWith(pending.slice(i)))) break;
      const hit = values.find((v) => pending.startsWith(v, i));
      out += hit ? REDACTED : pending[i];
      i += hit ? hit.length : 1;
    }
    pending = pending.slice(i);
    return out;
  };

  return {
    push: (delta) => {
      if (values.length === 0) return delta;
      pending += delta;
      return drain(false);
    },
    flush: () => drain(true)
  };
}
