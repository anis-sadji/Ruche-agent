import { db } from '../db';
import path from 'path';
import { everydayCommandKind, isInside } from './everyday-commands';
import { isIsolationOn } from './sandbox';

// Which tool calls stop and wait for the person's agreement even when the
// conversation runs on its own: commands that are not everyday ones, messages
// that leave the computer, and deletions. On by default, with an "always allow" choice per tool.
//
// Kept apart from the settings the assistant may change itself
// (update_app_setting): nothing the model writes can loosen these rules.
export type ApprovalKind = 'command' | 'send' | 'delete' | 'protection';

export type ApprovalRequest = { toolName: string; canAlwaysAllow: boolean };

const SENSITIVE_TOOLS: Record<string, ApprovalKind> = {
  execute_command: 'command',
  code_run_command: 'command',
  // Adding a server makes the app run its command.
  manage_mcp_server: 'command',
  email_send: 'send',
  calendar_create_event: 'send',
  telegram_send_message: 'send',
  discord_send_message: 'send',
  delete_secret: 'delete',
  delete_llm_profile: 'delete',
  delete_excel_sheet: 'delete',
  remove_powerpoint_slide: 'delete'
};

const SQL_WRITE_RE =
  /\b(?:delete|drop|truncate|update|alter|replace|merge|insert|create|grant|revoke|exec|execute|call|copy|attach|into|do|set)\b/i;

// MCP tools are named by their authors, so only the name can tell.
const MCP_DELETE_RE = /(?:^|_)(?:delete|remove|drop|destroy|purge|trash|erase|wipe)(?:_|$)/;
const MCP_SEND_RE = /(?:^|_)(?:send|reply|forward|publish|post)(?:_|$)/;
const MCP_COMMAND_RE = /(?:^|_)(?:shell|terminal|bash|powershell|(?:run|execute|exec)_(?:command|code|script|shell|sql|process))(?:_|$)/;

export function sensitiveActionKind(
  toolName: string,
  args: Record<string, unknown>,
  isMcp: boolean
): ApprovalKind | null {
  if (isMcp) {
    const name = toolName.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase();
    if (MCP_COMMAND_RE.test(name)) return 'command';
    if (MCP_DELETE_RE.test(name)) return 'delete';
    if (MCP_SEND_RE.test(name)) return 'send';
    return null;
  }
  // Isolated from the project and the network unless it asks for the network.
  if (toolName === 'sandbox_run_command') return args.allow_network === true ? 'command' : null;
  if (toolName === 'db_query') return SQL_WRITE_RE.test(String(args.sql ?? args.query ?? '')) ? 'delete' : null;
  if (toolName === 'update_app_setting') {
    return args.confirmation_mode !== undefined && String(args.confirmation_mode) !== 'true' ? 'protection' : null;
  }
  return Object.hasOwn(SENSITIVE_TOOLS, toolName) ? SENSITIVE_TOOLS[toolName] : null;
}

const ENABLED_KEY = 'confirm_sensitive_actions';
const ALWAYS_ALLOWED_KEY = 'always_allowed_tools';

function readSetting(key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}

export function alwaysAllowedTools(): string[] {
  try {
    const parsed: unknown = JSON.parse(readSetting(ALWAYS_ALLOWED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((name): name is string => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

export function alwaysAllowTool(toolName: string): void {
  const tools = [...new Set([...alwaysAllowedTools(), toolName])];
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(ALWAYS_ALLOWED_KEY, JSON.stringify(tools));
}

// Isolated commands are limited to the project folder. Giving one the network
// opens a way out, so "always allow" does not cover it.
function leavesIsolation(toolName: string, args: Record<string, unknown>): boolean {
  return args.allow_network === true && ['code_run_command', 'execute_command'].includes(toolName) && isIsolationOn();
}

export type ApprovalContext = {
  workspaceDir: string;
  // The workspace, and the folders the person named.
  projectDirs: string[];
  // Something from outside (web page, email, message...) was read in this conversation.
  readFromOutside: boolean;
};

// An agent that asks before every command is not autonomous, and answers
// given without reading protect nobody. So only what can do harm asks.
function runsWithoutAsking(toolName: string, args: Record<string, unknown>, context: ApprovalContext): boolean {
  if (toolName !== 'code_run_command' && toolName !== 'execute_command') return false;
  const ownCwd = toolName === 'code_run_command' && typeof args.cwd === 'string' ? args.cwd.trim() : '';
  const cwd = path.resolve(context.workspaceDir, ownCwd);
  // In the container: no network, and nothing but this folder.
  if (isIsolationOn()) return args.allow_network !== true && isInside(cwd, context.projectDirs);
  if (Array.isArray(args.secrets) && args.secrets.length > 0) return false;
  const kind = everydayCommandKind(String(args.command ?? ''), cwd, context.projectDirs);
  // What was read could have told the agent which code to write and start.
  return kind === 'read' || (kind === 'run' && !context.readFromOutside);
}

// Read on every call: a choice made during a turn applies to the next action.
export function requiresApproval(
  toolName: string,
  args: Record<string, unknown>,
  isMcp: boolean,
  context?: ApprovalContext
): boolean {
  const kind = sensitiveActionKind(toolName, args, isMcp);
  if (!kind) return false;
  if (kind === 'protection') return true;
  if (readSetting(ENABLED_KEY) === 'false') return false;
  if (leavesIsolation(toolName, args)) return true;
  if (context && !isMcp && runsWithoutAsking(toolName, args, context)) return false;
  return !alwaysAllowedTools().includes(toolName);
}

// "Always allow" is only offered where it would have an effect.
export function canAlwaysAllow(toolName: string, args: Record<string, unknown>, isMcp: boolean): boolean {
  const kind = sensitiveActionKind(toolName, args, isMcp);
  return kind !== null && kind !== 'protection' && !leavesIsolation(toolName, args);
}
