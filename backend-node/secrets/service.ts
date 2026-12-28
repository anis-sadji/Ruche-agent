import { db } from '../db';
import { clearSecretScrubCache } from '../agent/secret-scrub';
import { encryptSecret, isEncrypted, tryDecryptSecret } from './crypto';

// Read by tools.ts when spawning execute_command -- kept separate from
// routes.ts so the agent engine doesn't need to import an Express router.
export function getSecretsEnv(): Record<string, string> {
  const rows = db.prepare('SELECT name, value FROM secrets').all() as { name: string; value: string }[];
  const env: Record<string, string> = {};
  for (const row of rows) {
    const value = tryDecryptSecret(row.value);
    if (value !== null) env[row.name] = value;
  }
  return env;
}

// The only way to write a secret: every caller goes through encryption.
export function saveSecret(name: string, value: string, description: string | null): void {
  db.prepare('INSERT OR REPLACE INTO secrets (name, value, description) VALUES (?, ?, ?)').run(
    name,
    encryptSecret(value),
    description
  );
  clearSecretScrubCache();
}

// Encrypts what an earlier version stored in clear text. Runs at every start
// and does nothing once everything is encrypted.
export function encryptStoredSecrets(): number {
  const secrets = (db.prepare('SELECT name, value FROM secrets').all() as { name: string; value: string }[]).filter(
    (r) => !isEncrypted(r.value)
  );
  const profiles = (
    db.prepare("SELECT name, api_key FROM llm_profiles WHERE api_key IS NOT NULL AND api_key <> ''").all() as {
      name: string;
      api_key: string;
    }[]
  ).filter((r) => !isEncrypted(r.api_key));
  const count = secrets.length + profiles.length;
  if (count === 0) return 0;

  const encryptChecked = (plain: string): string => {
    const stored = encryptSecret(plain);
    if (tryDecryptSecret(stored) !== plain) throw new Error('encryption check failed, nothing was changed');
    return stored;
  };
  db.transaction(() => {
    const updateSecret = db.prepare('UPDATE secrets SET value = ? WHERE name = ?');
    for (const r of secrets) updateSecret.run(encryptChecked(r.value), r.name);
    const updateProfile = db.prepare('UPDATE llm_profiles SET api_key = ? WHERE name = ?');
    for (const r of profiles) updateProfile.run(encryptChecked(r.api_key), r.name);
  })();

  // SQLite leaves overwritten values in free pages and in the WAL file.
  // Rebuilding the file once is what actually removes the clear text.
  try {
    db.exec('VACUUM');
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch (e) {
    console.warn('[secrets] Old clear-text copies may remain in app.db:', e instanceof Error ? e.message : e);
  }
  return count;
}
