import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import os from 'os';
import AdmZip from 'adm-zip';
import { DATA_DIR } from '../data-dir';

// Reads an MCPB bundle (https://github.com/modelcontextprotocol/mcpb -- a
// zip archive containing a real MCP server plus a manifest.json describing
// it), the same format Claude Desktop itself uses for one-click "Desktop
// Extensions" install. This is the answer to the problem a raw command/args
// form can never solve for someone who doesn't code: whoever built the
// bundle already knows what "npx -y ..." to run, so the person installing
// it never has to.

type McpbUserConfigEntry = {
  type?: string;
  title?: string;
  description?: string;
  required?: boolean;
  default?: string | number | boolean;
  sensitive?: boolean;
};

type McpbManifest = {
  name?: string;
  display_name?: string;
  description?: string;
  server?: {
    mcp_config?: {
      command?: string;
      args?: string[];
      env?: Record<string, string>;
    };
  };
  user_config?: Record<string, McpbUserConfigEntry>;
};

const MCPB_EXTRACT_DIR = path.join(DATA_DIR, 'mcpb');

function sanitizeDirName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'server';
}

// The manifest's own placeholder syntax for standard directories, resolved
// once at import time since these never change per-launch.
function resolveStandardPlaceholders(value: string, extractDir: string): string {
  return value
    .replace(/\$\{__dirname\}/g, extractDir)
    .replace(/\$\{HOME\}/g, os.homedir())
    .replace(/\$\{DESKTOP\}/g, path.join(os.homedir(), 'Desktop'))
    .replace(/\$\{DOCUMENTS\}/g, path.join(os.homedir(), 'Documents'))
    .replace(/\$\{DOWNLOADS\}/g, path.join(os.homedir(), 'Downloads'));
}

// `${user_config.KEY}` inside an arg becomes this app's own `{{KEY}}`
// placeholder (already understood by agent/mcp.ts's fillArgPlaceholders,
// e.g. already used for redis's connection URL) -- no runtime code needs to
// learn a second placeholder syntax, the translation happens once here at
// import time. A user_config entry with a non-required default gets that
// literal value substituted directly instead, since the person is never
// asked for it.
function resolveUserConfigInArgs(value: string, userConfig: Record<string, McpbUserConfigEntry>, requiredSecrets: Set<string>): string {
  return value.replace(/\$\{user_config\.([a-zA-Z0-9_]+)\}/g, (_match, key: string) => {
    const entry = userConfig[key];
    if (entry && entry.required !== true && entry.default !== undefined) {
      return String(entry.default);
    }
    requiredSecrets.add(key);
    return `{{${key}}}`;
  });
}

export type ParsedMcpbBundle = {
  name: string;
  description: string;
  command: string;
  args: string[];
  requiredSecrets: string[];
};

export function parseMcpbBundle(buffer: Buffer): ParsedMcpbBundle {
  const zip = new AdmZip(buffer);
  const manifestEntry = zip.getEntry('manifest.json');
  if (!manifestEntry) throw new Error('Ce fichier ne contient pas de manifest.json -- ce n\'est probablement pas un vrai fichier .mcpb.');
  let manifest: McpbManifest;
  try {
    manifest = JSON.parse(manifestEntry.getData().toString('utf8'));
  } catch {
    throw new Error('manifest.json est illisible (JSON invalide).');
  }
  const name = manifest.display_name || manifest.name;
  const mcpConfig = manifest.server?.mcp_config;
  if (!name || !mcpConfig?.command) {
    throw new Error('manifest.json ne contient pas les informations minimales attendues (nom, commande de lancement).');
  }

  fs.mkdirSync(MCPB_EXTRACT_DIR, { recursive: true });
  // A short content hash keeps re-importing the same bundle idempotent
  // (same folder reused) while still separating genuinely different
  // bundles that happen to share a display name.
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  const extractDir = path.join(MCPB_EXTRACT_DIR, `${sanitizeDirName(name)}-${hash}`);
  zip.extractAllTo(extractDir, true);

  const requiredSecrets = new Set<string>();
  const userConfig = manifest.user_config ?? {};

  const resolveArgValue = (value: string): string =>
    resolveUserConfigInArgs(resolveStandardPlaceholders(value, extractDir), userConfig, requiredSecrets);

  const command = resolveArgValue(mcpConfig.command);
  const args = (mcpConfig.args ?? []).map(resolveArgValue);

  // env entries whose value is EXACTLY a user_config reference name the
  // real environment variable the bundled server reads (e.g.
  // {"NOTION_API_KEY": "${user_config.notion_key}"}) -- since this app
  // already spreads every stored secret straight into a spawned server's
  // env by its own name (see agent/mcp.ts's buildEnvForServer), the fix
  // here is simply to track that ENV VAR name (not the user_config key
  // name) as what the person needs to store. A literal, non-placeholder
  // env value is a static default the bundle author already baked in --
  // nothing for this app to do (this app has no per-custom-server static
  // env storage yet, but a plain literal needs none: it's just always
  // true, not something to collect from the person).
  const userConfigRefPattern = /^\$\{user_config\.([a-zA-Z0-9_]+)\}$/;
  for (const [envName, envValue] of Object.entries(mcpConfig.env ?? {})) {
    const match = envValue.match(userConfigRefPattern);
    if (!match) continue;
    const entry = userConfig[match[1]];
    if (!entry || entry.required === true || entry.default === undefined) {
      requiredSecrets.add(envName);
    }
  }

  return {
    name,
    description: manifest.description ?? '',
    command,
    args,
    requiredSecrets: [...requiredSecrets]
  };
}
