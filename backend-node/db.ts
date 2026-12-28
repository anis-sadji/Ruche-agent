import Database from 'better-sqlite3';
import path from 'path';
import { DATA_DIR } from './data-dir';
import { listCatalog } from './mcp/marketplace';

// Single-user desktop app: one SQLite file, no server, no auth needed.
// Lives under the user's home dir so it survives reinstalls of this repo.
export const dbPath = path.join(DATA_DIR, 'app.db');

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_profiles (
  name TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  base_url TEXT,
  api_key TEXT,
  native_tool_calling INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL DEFAULT 'ollama'
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT,
  llm_profile TEXT,
  execution_status TEXT NOT NULL DEFAULT 'idle',
  mode TEXT NOT NULL DEFAULT 'auto',
  orchestration TEXT NOT NULL DEFAULT 'single',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_conversation ON events(conversation_id, timestamp);

CREATE TABLE IF NOT EXISTS skills (
  name TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user'
);

-- A skill's name here means "disabled" (deliberately not an enabled
-- column on skills itself) -- bundled skills (27 files shipped at the
-- repo root, read from disk, never written to this DB, see
-- agent/bundled-skills.ts) need to be individually toggleable too, and this
-- table works uniformly for both without needing to give a read-only,
-- on-disk bundled skill a row here just to store one boolean.
CREATE TABLE IF NOT EXISTS disabled_skills (
  name TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS mcp_servers (
  name TEXT PRIMARY KEY,
  transport TEXT NOT NULL,
  url TEXT,
  command TEXT,
  args TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'custom',
  catalog_key TEXT
);

-- User-defined secrets exposed as environment variables to tool execution
-- (e.g. execute_command) -- lets a skill/tool reference $env:MY_API_KEY
-- without the key living in chat history or the skill file itself.
CREATE TABLE IF NOT EXISTS secrets (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  description TEXT
);

-- Persistent memory, single-user/global (not per-conversation) -- unlike a
-- conversation's own event history, these entries survive across every
-- conversation. 'user' entries are facts about the person (preferences,
-- communication style, recurring context); 'project' entries are facts
-- about their work/environment (an ongoing project, a constraint, a
-- decision) that isn't already derivable from the code itself. Bounded by
-- a total-character cap per kind (enforced in agent/memory-store.ts), not
-- row count, so this can never grow into the kind of context bloat the
-- skills/tools trimming elsewhere in this file exists to prevent.
CREATE TABLE IF NOT EXISTS memory_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`);

// CREATE TABLE IF NOT EXISTS doesn't retroactively add columns to a table
// that already existed (this app's DB predates the `provider` column) --
// add it by hand for anyone upgrading from an older build.
const llmProfileColumns = db.prepare("PRAGMA table_info(llm_profiles)").all() as { name: string }[];
if (!llmProfileColumns.some((c) => c.name === 'provider')) {
  db.exec("ALTER TABLE llm_profiles ADD COLUMN provider TEXT NOT NULL DEFAULT 'ollama'");
}

const conversationColumns = db.prepare("PRAGMA table_info(conversations)").all() as { name: string }[];
if (!conversationColumns.some((c) => c.name === 'mode')) {
  db.exec("ALTER TABLE conversations ADD COLUMN mode TEXT NOT NULL DEFAULT 'auto'");
}
if (!conversationColumns.some((c) => c.name === 'orchestration')) {
  db.exec("ALTER TABLE conversations ADD COLUMN orchestration TEXT NOT NULL DEFAULT 'single'");
}

const mcpServerColumns = db.prepare('PRAGMA table_info(mcp_servers)').all() as { name: string }[];
if (!mcpServerColumns.some((c) => c.name === 'source')) {
  db.exec("ALTER TABLE mcp_servers ADD COLUMN source TEXT NOT NULL DEFAULT 'custom'");
}
if (!mcpServerColumns.some((c) => c.name === 'catalog_key')) {
  db.exec('ALTER TABLE mcp_servers ADD COLUMN catalog_key TEXT');
}
// Explicit request: a custom (hand-added) server has no static catalog
// entry to draw a description from (see marketplace.ts's CatalogServer
// type, which only exists for the bundled ones) -- this is a free-text note
// the person who added it can leave for themselves, e.g. what it's for or
// which secret it needs. Catalog rows keep using their own bundled
// description instead (see routes.ts) -- this column is only meant for
// custom ones, though nothing stops it being set either way.
if (!mcpServerColumns.some((c) => c.name === 'description')) {
  db.exec('ALTER TABLE mcp_servers ADD COLUMN description TEXT');
}
// Names of env vars a custom (source='custom') server needs, as a JSON
// array (e.g. ["WEATHER_API_KEY"]), set by the person when they add it.
// Catalog rows never use this column; their required secrets are already
// known from marketplace.ts's own CatalogServer.requiredSecrets.
if (!mcpServerColumns.some((c) => c.name === 'required_secrets')) {
  db.exec('ALTER TABLE mcp_servers ADD COLUMN required_secrets TEXT');
}
// Set to 1 the moment a person edits a server's command/args through the
// Settings screen (see mcp/routes.ts's PUT route). The seeding block right
// below normally keeps an already-seeded catalog row's command/args in sync
// with marketplace.ts on every boot (so a real upstream fix, like pinning
// mcp<2.0.0, reaches machines that already seeded the old args) -- without
// this flag that sync would silently overwrite a person's own edit back to
// the bundled default on the very next restart.
if (!mcpServerColumns.some((c) => c.name === 'command_customized')) {
  db.exec('ALTER TABLE mcp_servers ADD COLUMN command_customized INTEGER NOT NULL DEFAULT 0');
}

// Seeds every catalog server as an enabled row, once -- "everything on by
// default, the person can turn individual ones off" (explicit request).
// Only runs for catalog_keys that have never been seeded before, so a
// person's own enabled/disabled choice always survives a restart -- this
// never re-enables something they turned off.
{
  const seedCatalogServer = db.prepare(
    `INSERT INTO mcp_servers (name, transport, url, command, args, enabled, source, catalog_key)
     VALUES (@name, 'stdio', NULL, @command, @args, 1, 'catalog', @catalogKey)
     ON CONFLICT(name) DO NOTHING`
  );
  // Keeps an already-seeded row's actual launch command in sync with
  // marketplace.ts -- verified live this was a real gap, not theoretical:
  // fixing 5 catalog entries' args (adding `--with mcp<2.0.0` after finding
  // they crash on connect without it) had no effect at all on a database
  // that had already seeded the old args, since the insert above only ever
  // fires once per catalog_key. `enabled` is deliberately excluded from
  // this update -- that column is the person's own choice and nothing here
  // should ever touch it, only the mechanics of how the server launches
  // (command/args), which this app owns, not the person.
  const syncCatalogServer = db.prepare(
    `UPDATE mcp_servers SET command = @command, args = @args WHERE catalog_key = @catalogKey AND command_customized = 0`
  );
  for (const entry of listCatalog()) {
    const alreadySeeded = db
      .prepare('SELECT 1 FROM mcp_servers WHERE catalog_key = ?')
      .get(entry.qualifiedName);
    if (alreadySeeded) {
      syncCatalogServer.run({
        command: entry.command,
        args: JSON.stringify(entry.args),
        catalogKey: entry.qualifiedName
      });
      continue;
    }
    seedCatalogServer.run({
      name: entry.displayName,
      command: entry.command,
      args: JSON.stringify(entry.args),
      catalogKey: entry.qualifiedName
    });
  }

  // A catalog entry can later be retired from marketplace.ts (playwright,
  // fetch, sqlite, filesystem, sequential-thinking, discord,
  // everything-search, memory -- each superseded by a native tool or found
  // broken) -- the seeding above is additive-only, so without this that row
  // stays behind forever, orphaned (getCatalogServer can no longer find it,
  // so its description/requiredSecrets lookup in mcp/routes.ts falls
  // through to nothing). Only ever deletes source='catalog' rows -- a
  // custom row's catalog_key is always NULL, so it can never match here.
  const liveCatalogKeys = listCatalog().map((entry) => entry.qualifiedName);
  if (liveCatalogKeys.length > 0) {
    const placeholders = liveCatalogKeys.map(() => '?').join(',');
    db.prepare(`DELETE FROM mcp_servers WHERE source = 'catalog' AND catalog_key NOT IN (${placeholders})`).run(...liveCatalogKeys);
  }
}

