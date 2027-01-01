import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { REPO_DIR } from '../app-paths';
import { db } from '../db';
import { consumeOAuthState, createOAuthState, isPendingOAuthState, type OAuthProvider } from './oauth-state';
import { generateGoogleAuthUrl, handleGoogleCallback, generateMicrosoftAuthUrl, handleMicrosoftCallback } from './service';

export const router = Router();

// Bug found live 2026-08-13, verified with a local repro (two-page navigation
// + this exact window.open('','_self','') + window.close() trick, launched
// the same way authenticateProvider launches the real thing): Chromium only
// allows a script to self-close a window whose session history has a single
// entry. The real OAuth flow always navigates through the provider's own
// login/consent pages first, so by the time this callback page runs its
// close script, history.length > 1 and Chromium silently blocks the close --
// no client-side trick fixes that, it's a hard browser rule, not a bug in
// this script. Kept as a harmless best-effort fallback, but the real fix is
// server-side: authenticateProvider (agent/subagents/emailing/tools.ts)
// polls for the token, then closes the window itself via a genuine OS-level
// WM_CLOSE request (Win32 EnumWindows + PostMessage, matched by a unique
// marker this callback page sets as its own <title>) -- window.close() from
// inside the page can't do this, but an external close request isn't
// subject to the same-page-script restriction at all. Process.
// CloseMainWindow() was tried first and rejected: on the shared/default
// Edge profile (not an isolated per-auth one), a new --app window shares
// its OS process with the user's other open Edge windows, and .NET's
// Process object only ever exposes ONE MainWindowTitle per process --
// verified live this could silently target the wrong window. EnumWindows
// operates on real top-level window handles instead (one per window, not
// per process), so it can only ever match the one window whose title is
// actually this marker.
function titleTag(state: unknown): string {
  const marker = typeof state === 'string' ? state.replace(/[^a-zA-Z0-9_-]/g, '') : '';
  return marker ? `<title>${marker}</title>` : '';
}

// Reuses the app's single source of truth for translations (the same 15
// locale files the Svelte frontend loads via svelte-i18n) instead of a
// second, backend-only copy that would drift out of sync -- this Express
// route is the one place in the backend that ever needs to render
// user-facing text, so a small on-demand loader is simpler than wiring in
// the frontend's i18n library itself. Cached per language since the language
// setting rarely changes mid-session.
const LOCALES_DIR = path.join(REPO_DIR, 'frontend-svelte', 'static', 'locales');
const translationsCache = new Map<string, Record<string, string>>();

function loadTranslations(lang: string): Record<string, string> | null {
  if (translationsCache.has(lang)) return translationsCache.get(lang)!;
  try {
    const raw = fs.readFileSync(path.join(LOCALES_DIR, lang, 'translation.json'), 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, string>;
    translationsCache.set(lang, parsed);
    return parsed;
  } catch {
    return null;
  }
}

// Hardcoded French as the last-resort fallback (matches what this page
// literally said before it became translatable) -- only used if the locale
// files can't be read at all (e.g. a deployment layout without
// frontend-svelte next to backend-node), so a read failure degrades to the
// previous behavior instead of rendering blank/undefined text.
const HARDCODED_FALLBACK: Record<string, string> = {
  'AUTH_WINDOW$SUCCESS_TITLE': '{provider}: Authentication successful',
  'AUTH_WINDOW$SUCCESS_CLOSING': 'This window will close automatically...',
  'AUTH_WINDOW$ERROR_TITLE': '{provider} error',
  'AUTH_WINDOW$ERROR_CLOSE_MANUALLY': 'You can close this tab.'
};

function currentLanguage(): string {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'language'").get() as { value: string } | undefined;
  return row?.value || 'en';
}

function t(lang: string, key: string, vars: Record<string, string> = {}): string {
  const translations = loadTranslations(lang) ?? loadTranslations('en') ?? {};
  let str = translations[key] ?? HARDCODED_FALLBACK[key] ?? key;
  for (const [k, v] of Object.entries(vars)) str = str.split(`{${k}}`).join(v);
  return str;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// authenticate_provider registers its state before opening the window. The
// login link can also be opened directly, which starts a new one.
function loginState(provider: OAuthProvider, requested: unknown): string {
  return isPendingOAuthState(provider, requested) ? requested : createOAuthState(provider);
}

const UNKNOWN_SIGN_IN = 'Connexion refusée : elle n\'a pas été lancée depuis Ruche, ou elle a expiré. Relancez la connexion.';

function authWindowPage(provider: string, opts: { success: true } | { success: false; message: string }, state: unknown): string {
  const lang = currentLanguage();
  if (opts.success) {
    return (
      `${titleTag(state)}` +
      `<h1 style="color: green; text-align: center; margin-top: 50px;">${t(lang, 'AUTH_WINDOW$SUCCESS_TITLE', { provider })}</h1>` +
      `<p style="text-align: center;">${t(lang, 'AUTH_WINDOW$SUCCESS_CLOSING')}</p>` +
      `<script>setTimeout(() => { window.open('', '_self', ''); window.close(); }, 1500);</script>`
    );
  }
  return (
    `${titleTag(state)}` +
    `<h1 style="color: red; text-align: center;">${t(lang, 'AUTH_WINDOW$ERROR_TITLE', { provider })}</h1>` +
    `<p style="text-align: center;">${escapeHtml(opts.message)}</p>` +
    `<p style="text-align: center;">${t(lang, 'AUTH_WINDOW$ERROR_CLOSE_MANUALLY')}</p>`
  );
}

router.get('/google/login', (req, res) => {
  try {
    const url = generateGoogleAuthUrl(loginState('google', req.query.state));
    res.redirect(url);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/google/callback', async (req, res) => {
  if (!consumeOAuthState('google', req.query.state)) {
    return res.status(403).send(authWindowPage('Google', { success: false, message: UNKNOWN_SIGN_IN }, undefined));
  }
  const code = req.query.code;
  if (typeof code !== 'string' || !code) return res.status(400).send("Code manquant.");
  try {
    await handleGoogleCallback(code);
    res.send(authWindowPage('Google', { success: true }, req.query.state));
  } catch (err: any) {
    res.status(500).send(authWindowPage('Google', { success: false, message: err.message }, req.query.state));
  }
});

router.get('/microsoft/login', async (req, res) => {
  try {
    const url = await generateMicrosoftAuthUrl(loginState('microsoft', req.query.state));
    res.redirect(url);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/microsoft/callback', async (req, res) => {
  if (!consumeOAuthState('microsoft', req.query.state)) {
    return res.status(403).send(authWindowPage('Microsoft', { success: false, message: UNKNOWN_SIGN_IN }, undefined));
  }
  const code = req.query.code;
  if (typeof code !== 'string' || !code) return res.status(400).send("Code manquant.");
  try {
    await handleMicrosoftCallback(code);
    res.send(authWindowPage('Microsoft', { success: true }, req.query.state));
  } catch (err: any) {
    res.status(500).send(authWindowPage('Microsoft', { success: false, message: err.message }, req.query.state));
  }
});
