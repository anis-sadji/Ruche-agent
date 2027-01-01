import path from 'path';
import { recordSeenAddresses } from './address-check';
import { readsFromOutside, type PromptInjectionTaintState } from './prompt-injection';

// Once something from outside was read (web page, email...), the code the
// agent writes may come from there. It is kept here until the reviewer or the
// person has accepted to start it.
export type WrittenCode = { path: string; text: string | null };

const DOCUMENTS = /\.(?:md|csv|tsv|pdf|docx?|xlsx?|pptx?|odt|ods|png|jpe?g|gif|webp|bmp|ico|mp[34]|wav|zip)$/i;
const MCP_WRITES = /(?:^|_)(?:write|edit|create|update|save|patch|insert|append|move|copy|rename|upload|put|set)(?:_|$)/;
const COMMANDS = new Set(['execute_command', 'code_run_command']);

export function writtenCode(toolName: string, args: Record<string, unknown>, isMcp: boolean): WrittenCode[] {
  if (isMcp) {
    const name = toolName.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    return MCP_WRITES.test(name) ? [{ path: toolName, text: JSON.stringify(args) }] : [];
  }
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const file = text(args.path) ?? '';
  let found: WrittenCode[] = [];
  if (toolName === 'write_file' || toolName === 'code_write_file') found = [{ path: file, text: text(args.content) }];
  else if (toolName === 'code_edit_file') found = [{ path: file, text: text(args.new_string) }];
  // The content comes from elsewhere: only the file can tell.
  else if (toolName === 'web_download_file') found = [{ path: file || 'download', text: null }];
  else if (toolName === 'organize_move_files' && Array.isArray(args.moves)) {
    found = args.moves.map((move) => ({ path: String((move as { to?: unknown } | null)?.to ?? ''), text: null }));
  }
  return found.filter((code) => !DOCUMENTS.test(code.path));
}

// The same command, in the same folder.
export function runKey(args: Record<string, unknown>, workspaceDir: string): string {
  return `${path.resolve(workspaceDir, typeof args.cwd === 'string' ? args.cwd.trim() : '')}\n${String(args.command ?? '').trim()}`;
}

export function recordWrittenCode(state: PromptInjectionTaintState, toolName: string, args: Record<string, unknown>, isMcp: boolean): void {
  if (!state.readFromOutside) return;
  const added = writtenCode(toolName, args, isMcp);
  if (added.length === 0) return;
  state.newCode = [...(state.newCode ?? []), ...added];
  state.acceptedRuns = [];
}

export function acceptRun(state: PromptInjectionTaintState, key: string): void {
  state.newCode = [];
  state.acceptedRuns = [...(state.acceptedRuns ?? []), key];
}

// What was read in an earlier message is still in the conversation, and can
// still influence the agent. Rebuilt from the saved events, in order.
export function createConversationTaintState(events: Record<string, unknown>[]): PromptInjectionTaintState {
  const state: PromptInjectionTaintState = { suspected: false, signals: [], readFromOutside: false, newCode: [], acceptedRuns: [] };
  // An argument named "kind" hides the one of the action.
  const external = new Set(
    events.filter((event) => (event.observation as { kind?: unknown } | undefined)?.kind === 'McpObservation').map((event) => event.action_id)
  );
  const calls = new Map<unknown, { toolName: string; args: Record<string, unknown>; isMcp: boolean }>();
  for (const event of events) {
    const call = event.kind === 'ObservationEvent' ? calls.get(event.action_id) : undefined;
    if (call) {
      const content = (event.observation as { content?: { text?: unknown }[] } | undefined)?.content;
      const text = Array.isArray(content) ? content.map((part) => String(part?.text ?? '')).join('\n') : '';
      recordSeenAddresses(state, call.toolName, call.args, call.isMcp, text);
    }
    if (event.kind === 'ActionReviewEvent' && typeof event.accepted_run === 'string') acceptRun(state, event.accepted_run);
    if (event.kind !== 'ActionEvent' || typeof event.tool_name !== 'string') continue;
    const args = (event.action ?? {}) as Record<string, unknown>;
    const isMcp = args.kind === 'McpAction' || external.has(event.id);
    calls.set(event.id, { toolName: event.tool_name, args, isMcp });
    recordWrittenCode(state, event.tool_name, args, isMcp);
    if (readsFromOutside(event.tool_name, isMcp)) state.readFromOutside = true;
  }
  return state;
}

export function isCommand(toolName: string): boolean {
  return COMMANDS.has(toolName);
}
