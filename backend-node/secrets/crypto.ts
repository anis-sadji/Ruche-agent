import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../data-dir';

// Encryption at rest for stored secrets and LLM API keys (AES-256-GCM, one
// random key per installation). On Windows that key is itself protected by
// DPAPI, so app.db and secrets.key are useless on another machine or account.
// Elsewhere the key file is only protected by its permissions: this keeps
// secrets out of a copied or synced app.db, not away from the same user.
export const KEY_PATH = path.join(DATA_DIR, 'secrets.key');

const PREFIX = 'enc:v1:';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

type KeyFile = { version: 1; protection: 'dpapi' | 'none'; key: string };

let cachedKey: Buffer | null = null;
let cachedKeyError: Error | null = null;

// The key goes through stdin/stdout, never the command line, which other
// processes and PowerShell's own logs can record.
function dpapi(operation: 'Protect' | 'Unprotect', data: Buffer): Buffer {
  const script =
    "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Security; " +
    '$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ' +
    `$out = [System.Security.Cryptography.ProtectedData]::${operation}($in, $null, 'CurrentUser'); ` +
    '[Console]::Out.Write([Convert]::ToBase64String($out))';
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: data.toString('base64'),
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  return Buffer.from(out.trim(), 'base64');
}

function createKey(): Buffer {
  const key = crypto.randomBytes(KEY_BYTES);
  let file: KeyFile = { version: 1, protection: 'none', key: key.toString('base64') };
  if (process.platform === 'win32') {
    try {
      const wrapped = dpapi('Protect', key);
      // Never rely on a protected key that cannot be opened again.
      if (!dpapi('Unprotect', wrapped).equals(key)) throw new Error('round trip mismatch');
      file = { version: 1, protection: 'dpapi', key: wrapped.toString('base64') };
    } catch (e) {
      console.warn('[secrets] Windows DPAPI unavailable, the key file is not protected:', e instanceof Error ? e.message : e);
    }
  }
  // 'wx' refuses to replace an existing key: losing it loses every secret.
  fs.writeFileSync(KEY_PATH, JSON.stringify(file), { mode: 0o600, flag: 'wx', flush: true });
  return key;
}

// A missing key is only created when there is something to encrypt. Doing it
// on a read would hide the loss of the real one, which may still be restored.
function loadKey(createIfMissing: boolean): Buffer {
  if (cachedKey) return cachedKey;
  // Remembered so that a broken key does not start PowerShell on every read.
  if (cachedKeyError) throw cachedKeyError;
  if (!fs.existsSync(KEY_PATH)) {
    if (createIfMissing) return (cachedKey = createKey());
    throw new Error(`The secrets key is missing (${KEY_PATH}). Restore it, or enter your secrets and API keys again.`);
  }
  try {
    const file = JSON.parse(fs.readFileSync(KEY_PATH, 'utf8')) as KeyFile;
    const raw = Buffer.from(file.key, 'base64');
    const key = file.protection === 'dpapi' ? dpapi('Unprotect', raw) : raw;
    if (key.length !== KEY_BYTES) throw new Error('unexpected key length');
    return (cachedKey = key);
  } catch (e) {
    cachedKeyError = new Error(
      `Cannot open the secrets key (${KEY_PATH}): ${e instanceof Error ? e.message : String(e)}. Restore that file, ` +
        'or delete it and enter your secrets and API keys again, then restart the app.'
    );
    throw cachedKeyError;
  }
}

export function isEncrypted(stored: string): boolean {
  return stored.startsWith(PREFIX);
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', loadKey(true), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

// Values written before encryption existed are returned as they are.
export function decryptSecret(stored: string): string {
  if (!isEncrypted(stored)) return stored;
  const raw = Buffer.from(stored.slice(PREFIX.length), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', loadKey(false), raw.subarray(0, IV_BYTES), {
    authTagLength: TAG_BYTES
  });
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
}

let reportedFailure = false;

// One unreadable value (lost key, damaged row) must not take down every
// feature that lists secrets: it is treated as missing and reported once.
export function tryDecryptSecret(stored: string | null): string | null {
  if (!stored) return null;
  try {
    return decryptSecret(stored);
  } catch (e) {
    if (!reportedFailure) console.error('[secrets] A stored secret cannot be decrypted:', e instanceof Error ? e.message : e);
    reportedFailure = true;
    return null;
  }
}
