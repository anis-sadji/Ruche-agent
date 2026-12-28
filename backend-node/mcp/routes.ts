import express from 'express';
import fs from 'fs';
import multer from 'multer';
import { db } from '../db';
import { descriptionKey, getCatalogServer } from './marketplace';
import { parseMcpbBundle } from './mcpb-import';
import { testMcpServerConnection } from '../agent/mcp';

export const router = express.Router();

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

type McpServerRow = {
  name: string;
  transport: 'stdio' | 'sse';
  url: string | null;
  command: string | null;
  args: string | null;
  enabled: number;
  source: 'catalog' | 'custom';
  catalog_key: string | null;
  description: string | null;
  required_secrets: string | null;
};

// Catalog keys whose server is reserved for internal subagent wiring only.
const SUBAGENT_ONLY_CATALOG_KEYS = new Set<string>();

// 'office' (officemcp) hardcodes its working folder to "D:\@OfficeMCP" and
// crashes outright on any machine with no D: drive (see mcp.ts's own
// connect-time check, same condition, for the full explanation). It works
// fine on a machine that does have one, so this is a conditional hide, not
// a permanent catalog removal like the entries retired in marketplace.ts.
// Re-checked on every request (a cheap fs.existsSync call) rather than
// cached, since a drive letter can appear or disappear (USB drive, network
// mount).
function isHiddenRightNow(catalogKey: string | null): boolean {
  if (!catalogKey) return false;
  if (SUBAGENT_ONLY_CATALOG_KEYS.has(catalogKey)) return true;
  if (catalogKey === 'office' && !fs.existsSync('D:\\')) return true;
  return false;
}

// Every catalog server (see mcp/marketplace.ts) is seeded into this same
// table by db.ts on first boot, enabled by default: "everything on, the
// person can turn individual ones off" was explicit. Both a catalog row and
// a custom one can now be edited (command/args/description/required
// secrets) -- a catalog row's `catalog_key` is never touched by an edit, so
// the special per-server wiring keyed on it (mcp.ts's Notion header
// transform, the office D: drive check, filesystem's workspace-dir arg)
// keeps working exactly the same after an edit.
// `descriptionKey` is still returned for a catalog row too, as the
// original bundled/translated text to fall back to when no custom
// `description` override has been set for it.
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM mcp_servers').all() as McpServerRow[];
  res.json(
    rows
      .filter((r) => !isHiddenRightNow(r.catalog_key))
      .map((r) => {
        const catalogEntry = r.catalog_key ? getCatalogServer(r.catalog_key) : undefined;
        // Same NULL-means-never-customized precedence as mcp.ts's real
        // connection logic (see connectMcpServers): required_secrets starts
        // NULL for a freshly-seeded catalog row and only becomes a real
        // array once someone edits it, so falling back to the catalog's own
        // static list here means an unedited row's edit form actually shows
        // what governs its connection right now (e.g. Notion's real
        // NOTION_TOKEN requirement) instead of always looking empty until
        // the person has already edited it once.
        const requiredSecrets = r.required_secrets !== null ? (JSON.parse(r.required_secrets) as string[]) : (catalogEntry?.requiredSecrets ?? []);
        return {
          name: r.name,
          transport: r.transport,
          enabled: !!r.enabled,
          source: r.source,
          descriptionKey: r.source === 'catalog' && r.catalog_key ? descriptionKey(r.catalog_key) : undefined,
          description: r.description ?? '',
          command: r.command ?? '',
          args: r.args ? (JSON.parse(r.args) as string[]) : [],
          requiredSecrets,
          // Always the catalog's own static help (never edited/stored per-row
          // -- purely informational, same reasoning as descriptionKey above).
          // A custom row, or a customized required_secrets list, simply has
          // none, since there's no catalog entry to look it up from.
          secretHelp: catalogEntry?.secretHelp ?? {}
        };
      })
  );
});

router.post('/:name/toggle', (req, res) => {
  const { enabled } = req.body ?? {};
  const result = db.prepare('UPDATE mcp_servers SET enabled = ? WHERE name = ?').run(enabled ? 1 : 0, req.params.name);
  if (result.changes === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ success: true, name: req.params.name, enabled: !!enabled });
});

// "Tester la connexion" -- explicit request: saving a secret and toggling a
// server on gave no feedback about whether it actually connects; this is
// the one-off, ephemeral check (see testMcpServerConnection's own doc
// comment in agent/mcp.ts for why it never touches the per-conversation
// connection cache). Async, can take up to ~12s (a real spawn + handshake),
// so this route's own response time follows suit -- the frontend shows a
// spinner rather than assuming this is instant.
router.post('/:name/test', async (req, res) => {
  const row = db.prepare('SELECT 1 FROM mcp_servers WHERE name = ?').get(req.params.name);
  if (!row) return res.status(404).json({ error: 'Not found' });
  const result = await testMcpServerConnection(req.params.name);
  res.json(result);
});

type ServerFormBody = {
  name?: unknown;
  command?: unknown;
  args?: unknown;
  description?: unknown;
  requiredSecrets?: unknown;
};

// Shared validation for add and edit (of either a custom or a catalog
// server): every server talks over stdio (launching a local process), the
// two fields that make it actually runnable are the command and its
// arguments. All three routes go through this so they can never drift out
// of sync on what counts as a valid server.
function parseServerFormBody(body: ServerFormBody): { name: string; command: string; args: string[]; description: string; requiredSecrets: string[] } | null {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const command = typeof body.command === 'string' ? body.command.trim() : '';
  if (!name || !command) return null;
  const args = Array.isArray(body.args) ? body.args.filter((a): a is string => typeof a === 'string') : [];
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const requiredSecrets = Array.isArray(body.requiredSecrets)
    ? body.requiredSecrets.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
    : [];
  return { name, command, args, description, requiredSecrets };
}

// Shared by the manual "Ajouter" form and the .mcpb import below -- both end
// up wanting the exact same thing: a new custom row, name-uniqueness
// checked the same way. Returns the same 409 shape either caller already
// used before this was split out, so no response contract changed.
function insertCustomServer(parsed: { name: string; command: string; args: string[]; description: string; requiredSecrets: string[] }): { ok: true } | { ok: false; status: number; error: string } {
  const existing = db.prepare('SELECT name FROM mcp_servers WHERE name = ?').get(parsed.name);
  if (existing) return { ok: false, status: 409, error: 'A server with this name already exists' };
  db.prepare(
    `INSERT INTO mcp_servers (name, transport, command, args, enabled, source, catalog_key, description, required_secrets)
     VALUES (@name, 'stdio', @command, @args, 1, 'custom', NULL, @description, @requiredSecrets)`
  ).run({
    name: parsed.name,
    command: parsed.command,
    args: JSON.stringify(parsed.args),
    description: parsed.description,
    requiredSecrets: JSON.stringify(parsed.requiredSecrets)
  });
  return { ok: true };
}

// Adding a brand new server always creates a custom one (there is no such
// thing as "add a new catalog entry" from here -- the catalog is the
// pre-verified list in marketplace.ts). Editing an EXISTING one, catalog or
// custom, is handled by the PUT route right below.
router.post('/', (req, res) => {
  const parsed = parseServerFormBody(req.body ?? {});
  if (!parsed) return res.status(400).json({ error: 'name and command are required' });
  const result = insertCustomServer(parsed);
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.json({ success: true, name: parsed.name });
});

// .mcpb import (https://github.com/modelcontextprotocol/mcpb): the simple
// path for someone who can't write a raw launch command themselves --
// upload the bundle, we parse+extract it and insert the result as a normal
// custom server exactly like the manual form would, just pre-filled from the
// bundle's own manifest instead of typed by hand.
router.post('/import-mcpb', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  let parsed: ReturnType<typeof parseMcpbBundle>;
  try {
    parsed = parseMcpbBundle(req.file.buffer);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to parse .mcpb file' });
  }
  // A name collision here is common (re-importing the same bundle, or one
  // whose display_name happens to match something already added) -- suffix
  // with a short counter rather than making the person rename it themselves
  // for what's supposed to be the one-click path.
  let name = parsed.name;
  let attempt = 1;
  while (db.prepare('SELECT name FROM mcp_servers WHERE name = ?').get(name)) {
    attempt += 1;
    name = `${parsed.name} (${attempt})`;
  }
  const result = insertCustomServer({
    name,
    command: parsed.command,
    args: parsed.args,
    description: parsed.description,
    requiredSecrets: parsed.requiredSecrets
  });
  if (!result.ok) return res.status(result.status).json({ error: result.error });
  res.json({ success: true, name, requiredSecrets: parsed.requiredSecrets });
});

// Editing works for a catalog server too now (explicit request), not just a
// custom one -- `catalog_key` is never part of the update below, so a
// catalog row keeps its identity (and every bit of special wiring keyed on
// it in mcp.ts) even after its command/args/description/required secrets
// are changed. Renaming is allowed here for either kind: nothing elsewhere
// in this app looks a server up by name, only by catalog_key (catalog rows)
// or by whatever alias the agent already resolved this turn (custom rows).
router.put('/:name', (req, res) => {
  const row = db.prepare('SELECT name FROM mcp_servers WHERE name = ?').get(req.params.name) as { name: string } | undefined;
  if (!row) return res.status(404).json({ error: 'Not found' });
  const parsed = parseServerFormBody(req.body ?? {});
  if (!parsed) return res.status(400).json({ error: 'name and command are required' });
  if (parsed.name !== req.params.name) {
    const existing = db.prepare('SELECT name FROM mcp_servers WHERE name = ?').get(parsed.name);
    if (existing) return res.status(409).json({ error: 'A server with this name already exists' });
  }
  db.prepare(
    `UPDATE mcp_servers SET name = @newName, command = @command, args = @args, description = @description, required_secrets = @requiredSecrets, command_customized = 1
     WHERE name = @oldName`
  ).run({
    oldName: req.params.name,
    newName: parsed.name,
    command: parsed.command,
    args: JSON.stringify(parsed.args),
    description: parsed.description,
    requiredSecrets: JSON.stringify(parsed.requiredSecrets)
  });
  res.json({ success: true, name: parsed.name });
});

// Deleting stays custom-only: removing a catalog row would just have it
// silently reappear the next time db.ts's own catalog-seeding step runs
// (it only inserts a missing catalog_key back in, see db.ts), which would
// be a confusing "I deleted it and it came back" experience rather than an
// actual safeguard -- disabling it is the real, persistent way to turn a
// catalog server off.
router.delete('/:name', (req, res) => {
  const row = db.prepare('SELECT source FROM mcp_servers WHERE name = ?').get(req.params.name) as { source: string } | undefined;
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.source !== 'custom') return res.status(403).json({ error: 'Only a custom server can be deleted' });
  db.prepare('DELETE FROM mcp_servers WHERE name = ?').run(req.params.name);
  res.json({ success: true });
});
