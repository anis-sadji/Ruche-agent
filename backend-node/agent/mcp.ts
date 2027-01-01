import fs from 'fs';
import path from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { db } from '../db';
import { relevantCatalogNames, getCatalogServer } from '../mcp/marketplace';
import { semanticRelevantCatalogNames } from './mcp-catalog-relevance';
import { getSecretsEnv } from '../secrets/service';
import { isWindows } from './platform';
import type { ToolDef } from './tools';

// Every `uvx`-launched catalog server (git, time, jira, confluence, office)
// depends on Python's uv tool being present on PATH -- verified
// live 2026-08-28 that this app never actually checked for that, it just
// assumed it: on a fresh end-user machine with no Python/uv installed at
// all (the normal case, uv is a niche developer tool, not something
// Windows ships), every one of those servers would silently fail to spawn,
// the exact "broken by default for virtually everyone" failure class this
// catalog has already been through once for `everything-search`. Same fix
// as the Security sub-agent's own gitleaks/osv-scanner bundling
// (agent/subagents/security/tools.ts's findBackendRoot/resolveBinary): a
// real uvx.exe is bundled at backend-node/vendor/uv/ so it works out of
// the box regardless of what's on the end user's system PATH, falling
// back to a bare PATH lookup only if that bundled copy is somehow absent.
let backendRootCache: string | null | undefined;
function findBackendRoot(): string | null {
  if (backendRootCache !== undefined) return backendRootCache;
  let dir = __dirname;
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, 'vendor', 'uv'))) {
      backendRootCache = dir;
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  backendRootCache = null;
  return null;
}

function resolveUvxCommand(): string {
  const root = findBackendRoot();
  if (!root) return 'uvx';
  const bundled = path.join(root, 'vendor', 'uv', isWindows ? 'uvx.exe' : 'uvx');
  return fs.existsSync(bundled) ? bundled : 'uvx';
}

type McpServerRow = {
  name: string;
  transport: 'stdio' | 'sse';
  url: string | null;
  command: string | null;
  args: string | null;
  enabled: number;
  source: 'catalog' | 'custom';
  catalog_key: string | null;
  required_secrets: string | null;
};

// Tool names get sent straight to the provider as a function name -- most
// (Gemini confirmed live: "GenerateContentRequest...Invalid function name.
// Must start with a letter or an underscore. Must be alphameric...") reject
// anything outside [a-zA-Z0-9_.:-]. Several catalog display names don't
// qualify on their own -- e.g. "Office (Word, Excel, Outlook, PowerPoint...)"
// -- so the prefix used in the wire-visible tool name is a sanitized slug,
// never the raw display name.
function sanitizeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_.:-]+/g, '_').replace(/^[^a-zA-Z_]/, '_');
}

// abortSignal here is Stop being clicked mid-connect -- without racing it
// too, a slow/stuck server's connection attempt used to keep this function
// (and the whole turn) waiting out the full CONNECT_TIMEOUT_MS regardless of
// what the person clicked, since only the eventual timeout or a successful
// connect could ever resolve the race before.
function withTimeout<T>(promise: Promise<T>, abortSignal?: AbortSignal, timeoutMs: number = CONNECT_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
    }),
    ...(abortSignal
      ? [
          new Promise<never>((_, reject) => {
            if (abortSignal.aborted) reject(new Error('Aborted by user'));
            else abortSignal.addEventListener('abort', () => reject(new Error('Aborted by user')), { once: true });
          })
        ]
      : [])
  ]);
}

// Resolves to null when the time is up or Stop is clicked.
function wait(ms: number, abortSignal?: AbortSignal): Promise<null> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      abortSignal?.removeEventListener('abort', finish);
      resolve(null);
    };
    const timer = setTimeout(finish, ms);
    if (abortSignal?.aborted) finish();
    else abortSignal?.addEventListener('abort', finish, { once: true });
  });
}

// Real MCP client using the official SDK. Tool names are namespaced
// "serverName__toolName" so two servers can't collide, and so a call can be
// routed back to the right client.
//
// latestUserText: every catalog server is enabled by default (db.ts seeds
// all of them, "everything on, the person can turn individual ones off" was
// explicit), but spawning all dozen-plus of them as child processes on every
// single message -- most of which need none of them -- would be real,
// felt latency for no benefit (especially bad on the local engine, already
// fighting for every second). Only catalog rows whose keywords match this
// turn's message actually get connected; a person's own hand-added ("custom")
// servers were an explicit choice, so those always connect regardless.
//
// workspaceDir: given to the filesystem catalog server as its one allowed
// root. Without an explicit root it just sits there "waiting for client to
// provide roots via MCP protocol" (verified live) -- our Client never
// declares the `roots` capability, so that wait never ends. That isn't a
// failure this function's own try/catch can see: `connect()` and
// `listTools()` both resolve fine against a server that's alive but idle,
// so nothing ever throws -- the hang was invisible from here, and because
// this whole function used to be awaited before the turn's first event
// (even the "running" status), a single stuck server silently blocked the
// entire turn forever with no error surfaced anywhere. The per-server
// timeout below is the actual fix for that class of bug -- the root cause
// of a MUCH bigger set of "the agent doesn't even respond" reports than the
// local-engine-specific ones already fixed this session; the explicit root
// arg here just makes the filesystem server functional instead of merely
// non-hanging.
const CONNECT_TIMEOUT_MS = 12_000;
// A server the person names in the message is worth a longer wait: a large one
// (Microsoft 365) needs about 20 seconds to start.
const NAMED_CONNECT_TIMEOUT_MS = 30_000;
// The first use downloads the server. It goes on in the background after the
// turn stops waiting, instead of starting over at every message.
const BACKGROUND_CONNECT_TIMEOUT_MS = 180_000;
// A server that did not start in that time is left alone for a while.
const RETRY_DELAY_MS = 5 * 60_000;

type OpenServer = { client: Client; tools: Awaited<ReturnType<Client['listTools']>>['tools'] };

async function openServer(transport: StdioClientTransport | SSEClientTransport, clientName: string, timeoutMs: number): Promise<OpenServer> {
  const client = new Client({ name: clientName, version: '1.0.0' }, { capabilities: {} });
  const open = async (): Promise<OpenServer> => {
    await client.connect(transport, { timeout: timeoutMs });
    return { client, tools: (await client.listTools(undefined, { timeout: timeoutMs })).tools };
  };
  try {
    return await withTimeout(open(), undefined, timeoutMs);
  } catch (error) {
    // Otherwise the process stays behind, still running.
    await client.close().catch(() => {});
    throw error;
  }
}

// Explicit timeout guard for MCP tool calls so a hung server never freezes
// a turn forever. Longer than CONNECT_TIMEOUT_MS to allow slow legitimate
// operations.
const TOOL_CALL_TIMEOUT_MS = 90_000;

// Explicit request: connecting fresh every single turn ("MCP servers are
// cheap to (re)connect to") turned out not to hold up in practice -- a real
// child process + stdio handshake is genuinely felt latency (up to the full
// 12s timeout, per server, on a bad turn), and it was being paid on EVERY
// turn that mentioned a relevant topic, not just the first. Connections are
// now kept warm for the lifetime of the conversation instead: cached per
// conversationId, reused across turns, and only torn down when the
// conversation itself is deleted (see closeMcpConnectionsForConversation,
// called from conversations/manager.ts's delete()). A server that becomes
// irrelevant for one particular turn is NOT disconnected just for that --
// it stays warm in case the topic comes back up later in the same
// conversation -- but its tools are still only OFFERED to the model on
// turns where it's actually relevant (or a custom server, always offered),
// same filtering as before; the cache just avoids re-paying the connect
// cost when the same server turns out to be relevant again.
type ConversationMcpState = {
  workspaceDir: string;
  clients: Map<string, Client>; // keyed by server.name
  toolDefsByServer: Map<string, ToolDef[]>; // keyed by server.name
  toolsByName: Map<string, { client: Client; realToolName: string }>; // wire name -> handler
  // Keep any catalog server that was relevant earlier in this conversation
  // offered on short follow-up messages (e.g. "continue") so its stub tools
  // stay consistent with the warm cached connection.
  stickyRelevantKeys: Set<string>;
  // Servers still starting, and when those that failed may be tried again.
  starting: Map<string, Promise<OpenServer>>;
  retryAt: Map<string, number>;
};
const conversationMcpState = new Map<string, ConversationMcpState>();

async function closeState(state: ConversationMcpState): Promise<void> {
  for (const opening of state.starting.values()) opening.then(({ client }) => client.close()).catch(() => {});
  for (const client of state.clients.values()) {
    try {
      await client.close();
    } catch {
      // best-effort
    }
  }
}

// Real teardown -- call when a conversation is actually done (deleted), not
// after every turn. Safe to call for a conversation with no cached
// connections (or one that was never connected at all) -- it's just a no-op.
export async function closeMcpConnectionsForConversation(conversationId: string): Promise<void> {
  const state = conversationMcpState.get(conversationId);
  if (!state) return;
  conversationMcpState.delete(conversationId);
  await closeState(state);
}

// A couple of catalog servers read an env var too generic to store directly
// under that literal name in the shared secrets table (e.g. a secret named
// "API_KEY" would silently collide with any other service that also happens
// to want a var called that) -- the catalog entry declares a namespaced
// requiredSecrets name instead (e.g. TODOIST_API_KEY), remapped here to the
// literal env var the package actually reads (verified against its README).
const ENV_VAR_REMAP: Record<string, Record<string, string>> = {
  todoist: { TODOIST_API_KEY: 'API_KEY' },
  hubspot: { HUBSPOT_PRIVATE_APP_ACCESS_TOKEN: 'PRIVATE_APP_ACCESS_TOKEN' }
};

// notion's official server doesn't read a plain token env var at all -- it
// wants a JSON-encoded headers blob (verified against makenotion's own
// README). Handled as its own case rather than folding into ENV_VAR_REMAP
// since it's a transform, not a rename.
export function buildEnvForServer(
  catalogKey: string | null,
  secretsEnv: Record<string, string>,
  requiredSecrets: string[] = [],
  rawArgs: string[] = []
): Record<string, string> {
  const catalogEntry = catalogKey ? getCatalogServer(catalogKey) : undefined;
  const allowedNames = new Set(requiredSecrets);
  // Also allow placeholders explicitly referenced in a server's own args (e.g. custom MCP servers).
  for (const arg of rawArgs) {
    for (const match of arg.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)) {
      allowedNames.add(match[1]);
    }
  }
  const env: Record<string, string> = {
    ...(catalogEntry?.staticEnv ?? {})
  };
  for (const secretName of allowedNames) {
    if (secretsEnv[secretName] !== undefined) env[secretName] = secretsEnv[secretName];
  }
  if (catalogKey) {
    const remap = ENV_VAR_REMAP[catalogKey];
    if (remap) {
      for (const [secretName, envVar] of Object.entries(remap)) {
        if (allowedNames.has(secretName) && secretsEnv[secretName] !== undefined) {
          env[envVar] = secretsEnv[secretName];
        }
      }
    }
    if (catalogKey === 'notion' && allowedNames.has('NOTION_TOKEN') && secretsEnv.NOTION_TOKEN) {
      env.OPENAPI_MCP_HEADERS = JSON.stringify({
        Authorization: `Bearer ${secretsEnv.NOTION_TOKEN}`,
        'Notion-Version': '2025-09-03'
      });
    }
  }
  return env;
}

// Fills in {{SECRET_NAME}} placeholders in a server's static args (e.g.
// redis's connection URL, which that package takes as a positional CLI arg
// rather than an env var) from the resolved secrets env, right before spawn.
function fillArgPlaceholders(args: string[], env: Record<string, string>): string[] {
  return args.map((arg) => arg.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_match, name) => env[name] ?? ''));
}

export async function connectMcpServers(
  conversationId: string | undefined,
  latestUserText: string,
  workspaceDir: string,
  abortSignal?: AbortSignal
): Promise<{
  tools: ToolDef[];
  stubTools: ToolDef[];
  toolsByStub: Map<string, ToolDef[]>;
  callTool: (name: string, args: Record<string, unknown>, abortSignal?: AbortSignal) => Promise<string>;
  closeAll: () => Promise<void>;
}> {
  const allEnabled = db.prepare('SELECT * FROM mcp_servers WHERE enabled = 1').all() as McpServerRow[];
  const named = relevantCatalogNames(latestUserText);
  const freshlyRelevant = new Set(named);
  for (const key of await semanticRelevantCatalogNames(latestUserText)) freshlyRelevant.add(key);

  // No conversationId (shouldn't happen in the real app -- manager.ts
  // always passes one -- but keep this function usable standalone/in tests
  // without a shared "undefined" bucket poisoning the cache): fall back to
  // an ephemeral state that's thrown away when this call returns, i.e. the
  // original connect-and-close-every-time behavior.
  const isEphemeral = !conversationId;
  let state = conversationId ? conversationMcpState.get(conversationId) : undefined;
  if (!state || state.workspaceDir !== workspaceDir) {
    // Workspace changed (shouldn't normally happen mid-conversation, but if
    // it ever does, stale connections would serve the wrong filesystem
    // root) -- close anything cached under this id and start fresh.
    if (state) await closeState(state);
    state = { workspaceDir, clients: new Map(), toolDefsByServer: new Map(), toolsByName: new Map(), stickyRelevantKeys: new Set(), starting: new Map(), retryAt: new Map() };
    if (conversationId) conversationMcpState.set(conversationId, state);
  }
  // See stickyRelevantKeys's doc comment above -- union, not replace, so a
  // topic that already came up earlier in this conversation never silently
  // drops off the model's tool list just because the latest single message
  // (e.g. "continue") doesn't happen to repeat its keywords.
  for (const key of freshlyRelevant) state.stickyRelevantKeys.add(key);
  const relevant = state.stickyRelevantKeys;
  const servers = allEnabled.filter(
    (s) => s.source !== 'catalog' || (s.catalog_key !== null && relevant.has(s.catalog_key))
  );

  const toConnect = servers.filter((s) => !state!.clients.has(s.name));
  const secretsEnv = getSecretsEnv();

  await Promise.all(
    toConnect.map(async (server) => {
      // officemcp hardcodes its working folder to "D:\@OfficeMCP" and makes
      // no attempt to handle a missing D: drive -- verified live (including
      // direct CLI testing outside this app) that it crashes outright on any
      // machine without one, this one included, and that its own --folder
      // flag is silently ignored in the default (stdio) mode we need -- it
      // only takes effect combined with a separate `sse` subcommand, which
      // would mean a different transport entirely. No known fix on our side;
      // skip connecting rather than pay a guaranteed-to-fail 12s timeout
      // every time an Office-related message is sent.
      if (server.catalog_key === 'office' && !fs.existsSync('D:\\')) return;
      // Servers that need a secret (GitHub token, Notion token, a DB
      // connection string...) can only ever fail without one -- skip
      // spawning them rather than paying a guaranteed-to-fail timeout, same
      // reasoning as the officemcp check above. A row's own required_secrets
      // column, once set, always wins over marketplace.ts's static list --
      // it starts NULL for a freshly-seeded catalog row and only becomes a
      // real (possibly empty) array the moment someone edits that row from
      // Settings (see mcp/routes.ts's PUT route), so NULL reliably means
      // "never customized, use the bundled default" and anything else means
      // "the person set this on purpose, respect it even if they cleared it
      // to nothing."
      const catalogEntry = server.catalog_key ? getCatalogServer(server.catalog_key) : undefined;
      const requiredSecrets = server.required_secrets !== null ? (JSON.parse(server.required_secrets) as string[]) : (catalogEntry?.requiredSecrets ?? []);
      if (requiredSecrets.some((name) => !secretsEnv[name])) return;
      if (abortSignal?.aborted) return;
      if ((state!.retryAt.get(server.name) ?? 0) > Date.now()) return;
      try {
        let args: string[] = server.args ? JSON.parse(server.args) : [];
        if (server.catalog_key === 'filesystem') args.push(workspaceDir);
        const env = buildEnvForServer(server.catalog_key, secretsEnv, requiredSecrets, args);
        args = fillArgPlaceholders(args, env);
        const command = server.command === 'uvx' ? resolveUvxCommand() : (server.command ?? '');
        const transport =
          server.transport === 'stdio'
            ? new StdioClientTransport({ command, args, env })
            : new SSEClientTransport(new URL(server.url ?? ''));

        let opening = state!.starting.get(server.name);
        if (!opening) {
          opening = openServer(transport, 'ruche-agent', BACKGROUND_CONNECT_TIMEOUT_MS);
          state!.starting.set(server.name, opening);
          const startedAt = Date.now();
          opening.catch((error) => {
            state!.starting.delete(server.name);
            if (Date.now() - startedAt > CONNECT_TIMEOUT_MS) state!.retryAt.set(server.name, Date.now() + RETRY_DELAY_MS);
            console.error(`MCP server "${server.name}" failed to connect:`, error instanceof Error ? error.message : error);
          });
        }
        const isNamed = server.catalog_key !== null && named.has(server.catalog_key);
        const ready = await Promise.race([
          opening,
          wait(isNamed ? NAMED_CONNECT_TIMEOUT_MS : CONNECT_TIMEOUT_MS, abortSignal)
        ]);
        if (!ready) {
          if (!abortSignal?.aborted) console.log(`MCP server "${server.name}" is still starting, it will be available for the next message.`);
          return;
        }
        const { client, tools: serverTools } = ready;
        state!.starting.delete(server.name);
        state!.clients.set(server.name, client);
        const slug = sanitizeName(server.name);

        // Keyed by the exact wire-visible tool name (see below) -- a direct
        // lookup, not "split the name back apart at call time". Splitting
        // was the original design and it was genuinely broken: sanitizeName
        // can leave a slug ending in "_" (any trailing invalid character
        // collapses to one), which butts up against the "__" separator to
        // form "___", and `indexOf('__')` then matches one character too
        // early -- verified live, it silently mis-split
        // "Office_..._​__IsAppAvailable" and the resulting lookup key never
        // matched anything that was actually registered ("MCP server ...
        // not connected", even though the server connected fine). Storing
        // the full resolved name as the map key sidesteps the ambiguity
        // entirely -- there's nothing to parse back apart.
        const defs: ToolDef[] = [];
        for (const tool of serverTools) {
          const wireName = `${slug}__${tool.name}`;
          state!.toolsByName.set(wireName, { client, realToolName: tool.name });
          defs.push({
            type: 'function',
            function: {
              name: wireName,
              description: tool.description ?? tool.name,
              parameters: tool.inputSchema ?? { type: 'object', properties: {} }
            }
          });
        }
        state!.toolDefsByServer.set(server.name, defs);
      } catch (e) {
        // Already reported where the server is opened, unless it never got there.
        if (!state!.starting.has(server.name)) return;
        state!.starting.delete(server.name);
        console.error(`MCP server "${server.name}":`, e instanceof Error ? e.message : e);
      }
    })
  );

  // Tools actually offered this turn = union of tool defs from servers that
  // are BOTH currently enabled/relevant AND successfully connected.
  const currentServerNames = new Set(servers.map((s) => s.name));
  const tools: ToolDef[] = [];
  for (const [serverName, defs] of state.toolDefsByServer) {
    if (currentServerNames.has(serverName)) tools.push(...defs);
  }

  // One lightweight stub per connected server; full tool definitions are
  // spliced into nativeTools on demand when the model calls the stub.
  const stubTools: ToolDef[] = [];
  const toolsByStub = new Map<string, ToolDef[]>();
  for (const [serverName, defs] of state.toolDefsByServer) {
    if (!currentServerNames.has(serverName) || defs.length === 0) continue;
    const server = servers.find((s) => s.name === serverName);
    const catalogEntry = server?.catalog_key ? getCatalogServer(server.catalog_key) : undefined;

    const stubName = `open_mcp_tools__${sanitizeName(serverName)}`;
    toolsByStub.set(stubName, defs);
    stubTools.push({
      type: 'function',
      function: {
        name: stubName,
        description:
          `[${catalogEntry?.displayName ?? serverName}] ${catalogEntry?.description ?? ''} ` +
          `Appelle cet outil pour voir la liste complète des ${defs.length} outils disponibles avant d'agir.`,
        parameters: { type: 'object', properties: {}, required: [] }
      }
    });
  }

  return {
    tools,
    stubTools,
    toolsByStub,
    async callTool(name: string, args: Record<string, unknown>, abortSignal?: AbortSignal): Promise<string> {
      const entry = state!.toolsByName.get(name);
      if (!entry) return `Unknown MCP tool: ${name}`;
      const { client, realToolName } = entry;
      try {
        const result = await withTimeout(
          client.callTool(
            { name: realToolName, arguments: args },
            undefined,
            abortSignal ? { signal: abortSignal } : undefined
          ),
          abortSignal,
          TOOL_CALL_TIMEOUT_MS
        );
        const content = result.content as { type: string; text?: string }[] | undefined;
        return (content ?? [])
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n') || JSON.stringify(result);
      } catch (e) {
        // Same propagation rule as tools.ts's runTool: an abort must not be
        // swallowed into a normal-looking failure string, or the loop would
        // keep going with a fake result instead of actually stopping.
        if (abortSignal?.aborted) throw e;
        return `MCP tool call failed: ${e instanceof Error ? e.message : String(e)}`;
      }
    },
    // A no-op for a real (cached-by-conversationId) state -- connections
    // stay warm until closeMcpConnectionsForConversation tears them down at
    // conversation-delete time. Only actually closes anything for the
    // ephemeral (no conversationId) fallback path above, matching the
    // previous connect-and-close-every-call behavior there.
    async closeAll(): Promise<void> {
      if (isEphemeral) await closeState(state!);
    }
  };
}

// "Tester la connexion" (Settings > MCP): a one-shot, ephemeral connect --
// spawns the server, lists its tools, closes it again, never touches the
// per-conversation cache (conversationMcpState) connectMcpServers itself
// uses. Explicit request: today, saving a secret and toggling a server on
// gives no feedback about whether it actually works -- the person only
// finds out later, mid-conversation, if it silently never connects. Same
// spawn logic as connectMcpServers's own per-server block (env building,
// bundled-uvx resolution, arg placeholders), just without the relevance
// filtering or the warm-connection cache, since a one-off test has no
// conversation to cache against.
export async function testMcpServerConnection(
  name: string
): Promise<{ success: true; toolCount: number } | { success: false; error: string }> {
  const server = db.prepare('SELECT * FROM mcp_servers WHERE name = ?').get(name) as McpServerRow | undefined;
  if (!server) return { success: false, error: 'Server not found.' };

  // Same officemcp D:-drive check as connectMcpServers's own skip -- a real,
  // specific reason to fail immediately instead of paying a guaranteed
  // 12-second timeout only to report a generic connection error.
  if (server.catalog_key === 'office' && !fs.existsSync('D:\\')) {
    return { success: false, error: 'This server needs a D: drive, which this PC does not have.' };
  }

  const catalogEntry = server.catalog_key ? getCatalogServer(server.catalog_key) : undefined;
  const requiredSecrets =
    server.required_secrets !== null ? (JSON.parse(server.required_secrets) as string[]) : (catalogEntry?.requiredSecrets ?? []);
  const secretsEnv = getSecretsEnv();
  const missing = requiredSecrets.filter((n) => !secretsEnv[n]);
  if (missing.length > 0) {
    return { success: false, error: `Missing secret${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.` };
  }

  try {
    let args: string[] = server.args ? JSON.parse(server.args) : [];
    const env = buildEnvForServer(server.catalog_key, secretsEnv, requiredSecrets, args);
    args = fillArgPlaceholders(args, env);
    const command = server.command === 'uvx' ? resolveUvxCommand() : (server.command ?? '');
    const transport =
      server.transport === 'stdio'
        ? new StdioClientTransport({ command, args, env })
        : new SSEClientTransport(new URL(server.url ?? ''));
    // Long enough for a first download.
    const { client, tools } = await openServer(transport, 'ruche-agent-test', BACKGROUND_CONNECT_TIMEOUT_MS);
    await client.close().catch(() => {});
    return { success: true, toolCount: tools.length };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function isMcpTool(
  name: string,
  mcpTools: { function: { name: string } }[]
): boolean {
  return mcpTools.some((t) => t.function.name === name);
}
