import express from 'express';
import { db } from '../db';
import { dockerState } from '../agent/sandbox';
import { clearSecretScrubCache } from '../agent/secret-scrub';
import { encryptSecret } from '../secrets/crypto';

export const router = express.Router();

const DEFAULT_SETTINGS: Record<string, string | boolean | null> = {
  language: 'en',
  light_theme_enabled: true,
  confirm_sensitive_actions: true
};

const BOOLEAN_KEYS = new Set([
  'light_theme_enabled',
  'confirmation_mode',
  'confirm_sensitive_actions',
  'isolate_commands',
  'enable_sound_notifications'
]);

// For the isolation switch, which needs Docker to be started.
router.get('/docker', async (req, res) => {
  res.json({ state: await dockerState() });
});

router.get('/', (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (row.value === 'null') {
      settings[row.key] = null;
    } else if (BOOLEAN_KEYS.has(row.key)) {
      settings[row.key] = row.value === 'true';
    } else {
      settings[row.key] = row.value;
    }
  }
  res.json(settings);
});

router.post('/', (req, res) => {
  const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const remove = db.prepare('DELETE FROM settings WHERE key = ?');
  const tx = db.transaction((entries: [string, unknown][]) => {
    for (const [key, value] of entries) {
      if (value === null || value === undefined) {
        remove.run(key);
      } else {
        upsert.run(key, String(value));
      }
    }
  });
  tx(Object.entries(req.body ?? {}));
  res.json({ success: true });
});

type ProfileRow = {
  name: string;
  model: string;
  base_url: string | null;
  api_key: string | null;
  native_tool_calling: number;
  is_active: number;
  provider: string;
};

router.get('/profiles', (req, res) => {
  const rows = db.prepare('SELECT * FROM llm_profiles').all() as ProfileRow[];
  const active = rows.find((r) => r.is_active);
  res.json({
    profiles: rows.map((r) => ({
      name: r.name,
      model: r.model,
      base_url: r.base_url,
      native_tool_calling: !!r.native_tool_calling,
      api_key_set: !!r.api_key,
      provider: r.provider
    })),
    active_profile: active?.name ?? null
  });
});

router.post('/profiles/:name', (req, res) => {
  const { model, base_url, api_key, native_tool_calling, provider } = req.body ?? {};
  if (!model) return res.status(400).json({ error: 'model required' });
  const existing = db.prepare('SELECT api_key FROM llm_profiles WHERE name = ?').get(req.params.name) as
    | { api_key: string | null }
    | undefined;
  // No manual "Activate" step in the UI anymore (see conversations/manager.ts's
  // setProfile -- switching a conversation's model now keeps this in sync).
  // The one case that still needs a default here is the very first profile
  // ever created: with nothing to switch away from yet, it must become
  // active on its own so a brand-new conversation has something to use.
  db.prepare(
    `INSERT INTO llm_profiles (name, model, base_url, api_key, native_tool_calling, is_active, provider)
     VALUES (
       @name, @model, @base_url, @api_key, @native_tool_calling,
       COALESCE(
         (SELECT is_active FROM llm_profiles WHERE name = @name),
         (SELECT CASE WHEN COUNT(*) = 0 THEN 1 ELSE 0 END FROM llm_profiles)
       ),
       @provider
     )
     ON CONFLICT(name) DO UPDATE SET model = @model, base_url = @base_url, api_key = @api_key, native_tool_calling = @native_tool_calling, provider = @provider`
  ).run({
    name: req.params.name,
    model,
    base_url: base_url ?? null,
    // A blank api_key on an edit means "keep the existing one" (the UI never
    // re-shows a saved key) -- only overwrite when a real value was sent.
    api_key: api_key ? encryptSecret(String(api_key)) : existing?.api_key || null,
    native_tool_calling: native_tool_calling === false ? 0 : 1,
    provider: provider || 'ollama'
  });
  clearSecretScrubCache();
  res.json({ success: true, name: req.params.name });
});

router.post('/profiles/:name/activate', (req, res) => {
  const tx = db.transaction(() => {
    db.prepare('UPDATE llm_profiles SET is_active = 0').run();
    db.prepare('UPDATE llm_profiles SET is_active = 1 WHERE name = ?').run(req.params.name);
  });
  tx();
  res.json({ success: true, name: req.params.name });
});

router.delete('/profiles/:name', (req, res) => {
  db.prepare('DELETE FROM llm_profiles WHERE name = ?').run(req.params.name);
  clearSecretScrubCache();
  res.json({ success: true });
});
