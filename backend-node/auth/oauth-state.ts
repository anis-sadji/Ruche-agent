import { randomBytes } from 'crypto';

// Ties each sign-in callback to a sign-in this app really started. Without
// it, any page open in the browser could call the callback with its own code
// and silently connect the app to somebody else's mailbox.
//
// The state is also shown as the window title, which is how
// authenticate_provider finds the window to close: letters and digits only.
export type OAuthProvider = 'google' | 'microsoft';

const STATE_LIFETIME_MS = 10 * 60_000;
const pending = new Map<string, { provider: OAuthProvider; expiresAt: number }>();

export function isOAuthProvider(value: unknown): value is OAuthProvider {
  return value === 'google' || value === 'microsoft';
}

export function createOAuthState(provider: OAuthProvider, now = Date.now()): string {
  for (const [state, entry] of pending) if (entry.expiresAt <= now) pending.delete(state);
  const state = `yauth${provider}${randomBytes(24).toString('hex')}`;
  pending.set(state, { provider, expiresAt: now + STATE_LIFETIME_MS });
  return state;
}

export function isPendingOAuthState(provider: OAuthProvider, state: unknown, now = Date.now()): state is string {
  const entry = typeof state === 'string' ? pending.get(state) : undefined;
  return !!entry && entry.provider === provider && entry.expiresAt > now;
}

// Single use: a callback replayed with the same state is refused.
export function consumeOAuthState(provider: OAuthProvider, state: unknown, now = Date.now()): boolean {
  const valid = isPendingOAuthState(provider, state, now);
  if (valid) pending.delete(state as string);
  return valid;
}
