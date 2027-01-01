import { TOOL_DEFINITIONS, READ_SKILL_TOOL, type ToolDef } from './tools';
import { isWindows } from './platform';
import { relevantToolNames } from './tool-relevance';
import { CALL_EMAILING_AGENT_TOOL } from './subagents/emailing';
import { emailingToolDefinitions } from './subagents/emailing/tool-definitions';
import { OFFICE_APP_TOOL_NAMES, CALL_OFFICE_AGENT_TOOL } from './subagents/office';
import { OFFICE_TOOL_DEFINITIONS } from './subagents/office/tool-definitions';
import { VISUALS_APP_TOOL_NAMES, CALL_VISUALS_AGENT_TOOL } from './subagents/visuals';
import { VISUALS_TOOL_DEFINITIONS } from './subagents/visuals/tool-definitions';
import { CALL_WEB_AGENT_TOOL } from './subagents/web';
import { WEB_TOOL_DEFINITIONS } from './subagents/web/tool-definitions';
import { CALL_SCRAPING_AGENT_TOOL } from './subagents/scraping';
import { SCRAPING_TOOL_DEFINITIONS } from './subagents/scraping/tool-definitions';
import { CALL_RUCHE_CODE_AGENT_TOOL } from './subagents/ruche-code';
import { RUCHE_CODE_TOOL_DEFINITIONS } from './subagents/ruche-code/tool-definitions';
import { CALL_DATABASE_AGENT_TOOL } from './subagents/database';
import { DATABASE_TOOL_DEFINITIONS } from './subagents/database/tool-definitions';
import { CALL_SECURITY_AGENT_TOOL } from './subagents/security';
import { SECURITY_TOOL_DEFINITIONS } from './subagents/security/tool-definitions';
import { CALL_DESKTOP_AGENT_TOOL } from './subagents/desktop';
import { DESKTOP_TOOL_DEFINITIONS } from './subagents/desktop/tool-definitions';
import { CALL_SOCIAL_AGENT_TOOL } from './subagents/social';
import { SOCIAL_TOOL_DEFINITIONS } from './subagents/social/tool-definitions';
import { CALL_PRICING_AGENT_TOOL } from './subagents/pricing';
import { PRICING_TOOL_DEFINITIONS } from './subagents/pricing/tool-definitions';
import { CALL_SEO_AGENT_TOOL } from './subagents/seo';
import { SEO_TOOL_DEFINITIONS } from './subagents/seo/tool-definitions';
import { CALL_DEEP_RESEARCH_AGENT_TOOL } from './subagents/deep-research';
import { DEEP_RESEARCH_TOOL_DEFINITIONS } from './subagents/deep-research/tool-definitions';
import { CALL_FILE_ANALYSIS_AGENT_TOOL } from './subagents/file-analysis';
import { FILE_ANALYSIS_TOOL_DEFINITIONS } from './subagents/file-analysis/tool-definitions';
import { CALL_KNOWLEDGE_BASE_AGENT_TOOL } from './subagents/knowledge-base';
import { KNOWLEDGE_BASE_TOOL_DEFINITIONS } from './subagents/knowledge-base/tool-definitions';
import { CALL_FILE_ORGANIZER_AGENT_TOOL } from './subagents/file-organizer';
import { FILE_ORGANIZER_TOOL_DEFINITIONS } from './subagents/file-organizer/tool-definitions';
import type { RunTurnOptions } from './turn-types';

// Which tools the model is offered for a turn, and how they are described.

// Models without native Ollama tool-calling support (e.g. Agent-Hermes) get
// the tool catalog described in the system prompt instead, and are asked to
// respond with a fenced ```tool_call block to invoke one. This mirrors the
// same prompt-based fallback the Python SDK uses for the same class of
// models (fn_call_converter.py) -- necessary because Ollama flatly rejects
// `tools` on a model that never declared tool-calling support.
//
// Terse on purpose (parameter NAMES only, first sentence of the description
// only) -- not a style choice, a real fix for a real bug: the full form
// (every parameter's complete JSON schema + full description) measured at
// ~6,700 tokens for this app's current 32 built-in tools alone, which -- for
// the 'local' provider specifically, always prompt-based, never native --
// left the model's context already full (or over) before a single reply
// token could be generated. Verified live: a fresh "t'es la ?" conversation
// on a real local profile sat at status "running" with the backend process's
// own CPU time completely flat (not grinding, genuinely stalled) for 8+
// minutes, no error, no output. This terse form measures ~1,090 tokens for
// the same 32 tools -- confirmed live afterward: the same turn that
// previously never returned anything now completes with a real reply.

// Always fully described regardless of the message's content -- the tools
// BASE_SYSTEM_PROMPT already leans on directly (file/command/web basics),
// plus the two core interaction patterns (asking a clarifying question,
// showing a todo checklist) and the undo safety net. Everything else is
// specialized enough to gate behind a keyword match instead, the same
// "only pay for what's relevant this turn" idea marketplace.ts's
// relevantCatalogNames already applies to MCP servers.
// set_conversation_mode/switch_conversation_orchestration are core too, for
// a different reason than the others above: their relevance is the agent's
// OWN judgment call about task complexity ("this deserves planning" / "this
// is sensitive enough to confirm each step"), not something reliably tied
// to specific wording in the user's message the way "excel" implies
// read_excel -- keyword-gating them would mean the agent could never
// actually exercise the judgment BASE_SYSTEM_PROMPT explicitly grants it
// for a task that happens not to use the words "mode"/"plan"/"team".
// Deliberately small -- only tools needed on close to every turn regardless
// of topic (asking a question, checking off a todo, running a command,
// reading/writing a file, undoing a mistake). Explicit follow-up request
// ("je t'ai demandé de le faire pour tout pas que bi"): everything else,
// including what used to sit here unconditionally (list_directory,
// web_search/web_fetch/search_images, open_application, take_screenshot,
// set_conversation_mode/switch_conversation_orchestration, manage_skill,
// manage_memory), now goes through TOOL_CATEGORIES below instead -- gating
// it behind one extra discovery round-trip the first time a turn actually
// needs it, rather than paying its full schema on every single turn whether
// or not it's used.
const CORE_TOOL_NAMES = new Set([
  'ask_clarifying_question',
  'update_todo_list',
  'undo_last_change',
  'execute_command',
  'read_file',
  'write_file',
  // Single points of failure for their domains -- never relevance-filter these out.
  'call_office_agent',
  'call_visuals_agent',
  'call_emailing_agent',
  // 2026-08-20: added alongside the Web/Scraping agents for the exact same
  // reason as call_office_agent/call_visuals_agent/call_emailing_agent
  // above -- a call_X_agent gateway left out of this set is a single point
  // of failure for its whole domain on any turn that doesn't score above
  // tool-relevance.ts's cutoff.
  'call_web_agent',
  'call_scraping_agent',
  'call_ruche_code_agent',
  'call_database_agent',
  'call_security_agent',
  'call_desktop_agent',
  'call_social_agent',
  'call_pricing_agent',
  'call_seo_agent',
  'call_deep_research_agent',
  'call_file_analysis_agent',
  'call_knowledge_base_agent',
  'call_file_organizer_agent'
]);

// Formerly a hand-maintained per-tool keyword list (SPECIALIZED_TOOL_KEYWORDS)
// -- replaced by tool-relevance.ts's embedding-based search, same rationale
// as skill-relevance.ts. A tool left out of this turn's full list (because
// nothing scored above the relevance threshold) is never silently unusable
// -- its bare name is still listed (see promptBasedToolInstructions), and
// the loop (runAgentTurn) intercepts a call to one of these names before
// actually dispatching it, handing back its real signature instead of
// guessing at arguments or failing outright.

// Domains with several specialized tools each (Excel, documents,
// standalone charts) got a real, live-measured bug from two different
// per-domain fixes tried first: a hardcoded keyword list (rejected -- real
// phrasing varies too much: "mon tableau de bord", "ce visuel"...) and a
// semantic embedding search (measured live 2026-08-08 as non-discriminating
// for a small domain among ~38 total tools -- a top-20 window matched a
// the app tool for EVERY query tested, including "écris un mail" and "trie
// mes fichiers"). A real per-turn LLM classification call was also
// considered and rejected -- adds cost/latency on every single turn,
// defeats the purpose. This replaces all of that: instead of deciding
// in advance whether a domain is relevant, each domain gets ONE lightweight
// always-visible stub tool (cheap: a name + one-liner, no parameters) that
// reveals its real tools' exact signatures when called, rather than
// executing anything itself -- see the CATEGORY_STUB_NAMES intercept in
// runAgentTurn's tool-dispatch loop, which also splices the real tool defs
// into nativeTools so a native-tool-calling provider (which unlike the
// prompt-based nameOnly path above has no way to even mention a tool it
// wasn't given the schema for) can actually call them on its very next turn.
// The model itself decides which domain (if any) applies -- same "let the
// model reason instead of guessing for it" principle as CORE_TOOL_NAMES
// above, just for tool DISCOVERY instead of tool INCLUSION.
interface ToolCategory {
  stubName: string;
  label: string;
  description: string;
  toolNames: string[];
}

// Excel/Word/PDF (open_excel_tools/open_document_tools) and chart/infographic
// (open_chart_tools) category stubs were removed here -- those tools no
// longer live in the main loop's own list at all (in ANY form, stub or
// direct), they live behind call_office_agent/call_visuals_agent instead.
// See getSubagentOnlyToolOwners() below for the guard that redirects a
// direct call to one of their names toward the right call_X_agent tool.
export const TOOL_CATEGORIES: ToolCategory[] = [
  {
    stubName: 'open_settings_tools',
    label: 'Réglages & connexions',
    description: "Gestion des profils LLM, des serveurs MCP, des secrets et des réglages de l'application.",
    toolNames: ['update_app_setting', 'manage_llm_profile', 'delete_llm_profile', 'manage_mcp_server', 'set_secret', 'delete_secret']
  },
  {
    stubName: 'open_skills_tools',
    label: 'Skills & mémoire',
    description: 'Gestion des skills (activation, création, modification) et de la mémoire persistante.',
    toolNames: ['manage_skill', 'toggle_skill', 'manage_memory']
  },
  {
    stubName: 'open_conversation_tools',
    label: 'Conversation',
    description: "Mode de conversation, orchestration multi-agent, modèle utilisé, renommage de la conversation.",
    toolNames: ['set_conversation_mode', 'switch_conversation_orchestration', 'switch_conversation_model', 'rename_conversation']
  },
  {
    stubName: 'open_web_tools',
    label: 'Recherche & web',
    description: "Recherche web, recherche d'images.",
    toolNames: ['web_search', 'search_images']
  },
  {
    stubName: 'open_system_tools',
    label: 'Système & bureau',
    description: "Liste de fichiers/dossiers, ouverture d'application, capture d'écran.",
    toolNames: ['list_directory', 'open_application', 'take_screenshot']
  }
];

export const CATEGORY_STUB_NAMES = new Set(TOOL_CATEGORIES.map((c) => c.stubName));

for (const category of TOOL_CATEGORIES) {
  CORE_TOOL_NAMES.add(category.stubName);
}

function categoryStubToolDefs(): ToolDef[] {
  return TOOL_CATEGORIES.map((category) => ({
    type: 'function' as const,
    function: {
      name: category.stubName,
      description: `[${category.label}] ${category.description} Appelle cet outil pour voir la liste complète des outils disponibles avant d'agir dans ce domaine.`,
      parameters: { type: 'object', properties: {}, required: [] }
    }
  }));
}

export function paramSignature(params: ToolDef['function']['parameters']): string {
  const props = (params as { properties?: Record<string, unknown> } | undefined)?.properties;
  const required = new Set(((params as { required?: string[] } | undefined)?.required ?? []) as string[]);
  if (!props) return '';
  return Object.keys(props)
    .map((name) => (required.has(name) ? name : `${name}?`))
    .join(', ');
}

// Lazily built, NOT a top-level eager loop -- see this file's own doc
// comment at the top about the circular import with subagents/office and
// subagents/visuals (both import RunTurnOptions/EmittedEvent from here).
// An earlier version of this built the same lookup table via a top-level
// `for...of` over OFFICE_APP_TOOL_NAMES/VISUALS_APP_TOOL_NAMES, which
// crashed at real startup with "OFFICE_APP_TOOL_NAMES is not iterable" --
// at module-evaluation time the office/visuals modules hadn't finished
// their own top-level evaluation yet (they're still in the middle of
// evaluating THIS file, to get RunTurnOptions/EmittedEvent). Calling this
// function only at real dispatch time (well after every module has fully
// loaded) avoids that entirely.
let subagentOnlyToolOwnersCache:
  | Record<string, { flag: 'officeSubagentMode' | 'visualsSubagentMode'; callTool: string; label: string }>
  | null = null;
export function getSubagentOnlyToolOwners() {
  if (!subagentOnlyToolOwnersCache) {
    subagentOnlyToolOwnersCache = {};
    for (const name of OFFICE_APP_TOOL_NAMES) {
      subagentOnlyToolOwnersCache[name] = { flag: 'officeSubagentMode', callTool: 'call_office_agent', label: 'Office' };
    }
    for (const name of VISUALS_APP_TOOL_NAMES) {
      subagentOnlyToolOwnersCache[name] = { flag: 'visualsSubagentMode', callTool: 'call_visuals_agent', label: 'Visuals' };
    }
  }
  return subagentOnlyToolOwnersCache;
}

// First sentence only -- full descriptions in tools.ts are deliberately
// thorough (edge cases, when NOT to use a tool, related tools) for a
// capable model reading them once; a small local model pays for every one
// of those tokens on every single turn, so only the one-line summary ships
// here. Capped as a hard length fallback too, in case a "first sentence"
// runs unusually long (no period before some other punctuation).
export function firstSentence(desc: string): string {
  const sentence = desc.split(/(?<=[.!?])\s/)[0] ?? desc;
  return sentence.length > 160 ? `${sentence.slice(0, 160)}...` : sentence;
}

// Explicit follow-up request, deliberately widened beyond local: "trouve une
// solution pour ne pas étouffer l'IA avec le contexte les outils les
// skills". A cloud provider's native `tools` parameter isn't free either --
// verified live, a free-tier Gemini quota (16,000 input tokens/minute) was
// getting exhausted by real usage, and the full JSON schema for this app's
// entire tool catalog is a meaningful, recurring chunk of that budget on
// EVERY single message, tool-needing or not. Reused for both the
// prompt-based text form (local models) and the native `tools:` array
// (cloud models with real tool-calling support) -- same relevance logic
// either way, just a different final shape.
async function partitionRelevantTools(tools: ToolDef[], latestUserText: string): Promise<{ full: ToolDef[]; nameOnly: string[] }> {
  // Now reaches MCP tools too (previously exempt -- see tool-relevance.ts's
  // doc comment), so CORE_TOOL_NAMES is the only remaining always-full case.
  //
  // Explicit bug report, root-caused live 2026-08-08: MCP catalog stubs
  // (connectMcpServers's stubTools, e.g. open_mcp_tools__<server>) are
  // dynamic -- generated per-request from whichever servers are connected,
  // so they can't be added to the static, module-load-time CORE_TOOL_NAMES
  // the way TOOL_CATEGORIES' own stubs are. Without an equivalent, they
  // were subject to the SAME relevance-ranking cutoff as every other tool
  // -- confirmed live, reproduced across 4 separate real turns: the
  // "navigation" sub-category stub (covering exactly what a request needed
  // -- perspectives/hierarchies/calculation groups) kept scoring below
  // whatever cutoff keeps a tool in `full`, so the model only ever saw its
  // bare NAME in the nameOnly footnote below -- no description, nothing
  // explaining it covered perspectives/hierarchies at all -- and reached
  // for execute_command/execute_the app_sql instead every single time.
  // These are cheap (a name + one-liner + empty params each), same as this
  // app's own category stubs -- always including them costs nothing like
  // the 105-raw-tool dump this whole mechanism was built to prevent.
  const relevant = await relevantToolNames(tools, latestUserText);
  const full: ToolDef[] = [];
  const nameOnly: string[] = [];
  for (const t of tools) {
    if (
      CORE_TOOL_NAMES.has(t.function.name) ||
      t.function.name.startsWith('open_mcp_tools__') ||
      relevant.has(t.function.name)
    ) {
      full.push(t);
    } else {
      nameOnly.push(t.function.name);
    }
  }
  return { full, nameOnly };
}

async function promptBasedToolInstructions(
  tools: ToolDef[],
  latestUserText: string,
  skipRelevanceFilter = false
): Promise<{ text: string; nameOnly: Set<string> }> {
  const { full, nameOnly } = skipRelevanceFilter ? { full: tools, nameOnly: [] as string[] } : await partitionRelevantTools(tools, latestUserText);
  const toolList = full
    .map((t) => `- ${t.function.name}(${paramSignature(t.function.parameters)}): ${firstSentence(t.function.description)}`)
    .join('\n');
  const otherToolsNote = nameOnly.length
    ? `\n\nOther tools also exist but aren't detailed above since they don't look relevant to this message: ` +
      `${nameOnly.join(', ')}. If you actually need one of these, call it anyway with your best-guess arguments -- ` +
      `you'll get its exact parameters back instead of it running, then you can call it again correctly.`
    : '';
  return {
    text:
      `\n\nYou have access to these tools:\n${toolList}${otherToolsNote}\n\n` +
      'To call a tool, respond with ONLY a fenced code block like this (nothing else):\n' +
      '```tool_call\n{"name": "read_file", "arguments": {"path": "..."}}\n```\n' +
      'If you do not need a tool, just answer normally in plain text.',
    nameOnly: new Set(nameOnly)
  };
}

export type PromptBasedTools = { text: string; nameOnly: Set<string> };
export type TurnTools = {
  // Everything that exists for this turn.
  allTools: ToolDef[];
  // Shown to a model that makes real tool calls. Grows when a group is opened.
  nativeTools: ToolDef[] | null;
  // Shown, as text, to a model that does not.
  promptBasedTools: PromptBasedTools | null;
};

// Offering these elsewhere would only lead the model to a dead end.
const WINDOWS_ONLY_TOOLS = new Set(['call_desktop_agent']);

export async function selectTurnTools(
  opts: RunTurnOptions,
  mcp: { stubTools: ToolDef[] },
  latestUserText: string,
  isLocal: boolean
): Promise<TurnTools> {
  const { planMode, nativeToolCalling } = opts;
  // execute_command is deliberately excluded from the PARENT's own tool list (unlike every
  // sub-agent, which still gets it via coreInfraToolDefs below, since CORE_TOOL_NAMES still
  // contains it) to keep raw shell execution routed through call_ruche_code_agent.
  const mainToolDefs = TOOL_DEFINITIONS.filter((t) => t.function.name !== 'execute_command');
  const officeAppToolDefs = OFFICE_TOOL_DEFINITIONS as ToolDef[];
  const visualsAppToolDefs = VISUALS_TOOL_DEFINITIONS;
  const coreInfraToolDefs = TOOL_DEFINITIONS.filter((t) => CORE_TOOL_NAMES.has(t.function.name));
  const emailingAppToolDefs = emailingToolDefinitions;
  const webAppToolDefs = WEB_TOOL_DEFINITIONS as ToolDef[];
  const scrapingAppToolDefs = SCRAPING_TOOL_DEFINITIONS as ToolDef[];
  const rucheCodeAppToolDefs = RUCHE_CODE_TOOL_DEFINITIONS as ToolDef[];
  const databaseAppToolDefs = DATABASE_TOOL_DEFINITIONS as ToolDef[];
  const securityAppToolDefs = SECURITY_TOOL_DEFINITIONS as ToolDef[];
  const desktopAppToolDefs = DESKTOP_TOOL_DEFINITIONS as ToolDef[];
  const socialAppToolDefs = SOCIAL_TOOL_DEFINITIONS as ToolDef[];
  const pricingAppToolDefs = PRICING_TOOL_DEFINITIONS as ToolDef[];
  const seoAppToolDefs = SEO_TOOL_DEFINITIONS as ToolDef[];
  const deepResearchAppToolDefs = DEEP_RESEARCH_TOOL_DEFINITIONS as ToolDef[];
  const fileAnalysisAppToolDefs = FILE_ANALYSIS_TOOL_DEFINITIONS as ToolDef[];
  const knowledgeBaseAppToolDefs = KNOWLEDGE_BASE_TOOL_DEFINITIONS as ToolDef[];
  const fileOrganizerAppToolDefs = FILE_ORGANIZER_TOOL_DEFINITIONS as ToolDef[];
  const availableTools: ToolDef[] = planMode
    ? []
    : opts.emailingSubagentMode
        ? [...emailingAppToolDefs, ...coreInfraToolDefs]
        : opts.officeSubagentMode
          ? [...officeAppToolDefs, ...coreInfraToolDefs]
          : opts.visualsSubagentMode
            ? [...visualsAppToolDefs, ...coreInfraToolDefs]
            : opts.webSubagentMode
              ? [...webAppToolDefs, ...coreInfraToolDefs]
              : opts.scrapingSubagentMode
                ? [...scrapingAppToolDefs, ...coreInfraToolDefs]
                : opts.rucheCodeSubagentMode
                  ? [...rucheCodeAppToolDefs, ...coreInfraToolDefs]
                  : opts.databaseSubagentMode
                    ? [...databaseAppToolDefs, ...coreInfraToolDefs]
                    : opts.securitySubagentMode
                      ? [...securityAppToolDefs, ...coreInfraToolDefs]
                      : opts.desktopSubagentMode
                        ? [...desktopAppToolDefs, ...coreInfraToolDefs]
                        : opts.socialSubagentMode
                          ? [...socialAppToolDefs, ...coreInfraToolDefs]
                          : opts.pricingSubagentMode
                            ? [...pricingAppToolDefs, ...coreInfraToolDefs]
                            : opts.seoSubagentMode
                              ? [...seoAppToolDefs, ...coreInfraToolDefs]
                              : opts.deepResearchSubagentMode
                                ? [...deepResearchAppToolDefs, ...coreInfraToolDefs]
                                : opts.fileAnalysisSubagentMode
                                  ? [...fileAnalysisAppToolDefs, ...coreInfraToolDefs]
                                  : opts.knowledgeBaseSubagentMode
                                    ? [...knowledgeBaseAppToolDefs, ...coreInfraToolDefs]
                                    : opts.fileOrganizerSubagentMode
                                      ? [...fileOrganizerAppToolDefs, ...coreInfraToolDefs]
                                      : isLocal
                              ? [
                                  ...mainToolDefs,
                                  READ_SKILL_TOOL,
                                  ...mcp.stubTools,
                                  ...categoryStubToolDefs(),
                                  CALL_EMAILING_AGENT_TOOL,
                                  CALL_OFFICE_AGENT_TOOL,
                                  CALL_VISUALS_AGENT_TOOL,
                                  CALL_WEB_AGENT_TOOL,
                                  CALL_SCRAPING_AGENT_TOOL,
                                  CALL_RUCHE_CODE_AGENT_TOOL,
                                  CALL_DATABASE_AGENT_TOOL,
                                  CALL_SECURITY_AGENT_TOOL,
                                  CALL_DESKTOP_AGENT_TOOL,
                                  CALL_SOCIAL_AGENT_TOOL,
                                  CALL_PRICING_AGENT_TOOL,
                                  CALL_SEO_AGENT_TOOL,
                                  CALL_DEEP_RESEARCH_AGENT_TOOL,
                                  CALL_FILE_ANALYSIS_AGENT_TOOL,
                                  CALL_KNOWLEDGE_BASE_AGENT_TOOL,
                                  CALL_FILE_ORGANIZER_AGENT_TOOL
                                ]
                              : [
                                  ...mainToolDefs,
                                  ...mcp.stubTools,
                                  ...categoryStubToolDefs(),
                                  CALL_EMAILING_AGENT_TOOL,
                                  CALL_OFFICE_AGENT_TOOL,
                                  CALL_VISUALS_AGENT_TOOL,
                                  CALL_WEB_AGENT_TOOL,
                                  CALL_SCRAPING_AGENT_TOOL,
                                  CALL_RUCHE_CODE_AGENT_TOOL,
                                  CALL_DATABASE_AGENT_TOOL,
                                  CALL_SECURITY_AGENT_TOOL,
                                  CALL_DESKTOP_AGENT_TOOL,
                                  CALL_SOCIAL_AGENT_TOOL,
                                  CALL_PRICING_AGENT_TOOL,
                                  CALL_SEO_AGENT_TOOL,
                                  CALL_DEEP_RESEARCH_AGENT_TOOL,
                                  CALL_FILE_ANALYSIS_AGENT_TOOL,
                                  CALL_KNOWLEDGE_BASE_AGENT_TOOL,
                                  CALL_FILE_ORGANIZER_AGENT_TOOL
                                ];

  const allTools = isWindows ? availableTools : availableTools.filter((t) => !WINDOWS_ONLY_TOOLS.has(t.function.name));

  // Explicit bug found live 2026-08-09: the subagent's own tool list
  // (the appAppToolDefs + the appStubTools + coreInfraToolDefs, see
  // allTools above) is ALREADY a small, deliberately-curated, focused set
  // -- exactly the fix for "too many tools" partitionRelevantTools exists
  // to approximate for the MAIN loop's much broader, unrestricted catalog.
  // Running it again here on the subagent's already-small list was pure
  // harm, not redundant caution: delete_the app_measure (needed for a task
  // whose text literally said "supprime cette mesure") scored below
  // whatever cutoff this relevance search uses and got silently dropped
  // from `.full` -- for native tool calling only `.full` is ever used
  // (see the nativeTools line below), so the tool vanished from the
  // model's schema entirely. Confirmed live: the model methodically opened
  // every single MCP group looking for a delete-measure tool, correctly
  // concluded none existed, and gave up -- it never had access to the one
  // that did, right there in allTools, the entire time. Skipped
  // unconditionally for the subagent -- nothing in its already-restricted
  // list needs a second, narrower cut.
  const skipToolRelevanceFilter = Boolean(
      opts.emailingSubagentMode ||
      opts.officeSubagentMode ||
      opts.visualsSubagentMode ||
      opts.webSubagentMode ||
      opts.scrapingSubagentMode ||
      opts.rucheCodeSubagentMode ||
      opts.databaseSubagentMode ||
      opts.securitySubagentMode ||
      opts.desktopSubagentMode ||
      opts.socialSubagentMode ||
      opts.pricingSubagentMode ||
      opts.seoSubagentMode ||
      opts.deepResearchSubagentMode ||
      opts.fileAnalysisSubagentMode ||
      opts.knowledgeBaseSubagentMode ||
      opts.fileOrganizerSubagentMode
  );
  // Computed once per turn, outside the loop below, so runExecutorLoop's
  // per-call dispatch (further down) can check against the SAME set that
  // was actually shown to the model this turn -- see the intercept there
  // for a name in this set.
  const promptBasedTools =
    !planMode && !nativeToolCalling
      ? await promptBasedToolInstructions(allTools, latestUserText, skipToolRelevanceFilter)
      : null;
  // Same relevance filter, native-tool-calling shape -- see
  // partitionRelevantTools's doc comment for why this applies to cloud
  // providers too now, not just the prompt-based/local path.
  const nativeTools = !planMode && nativeToolCalling
    ? skipToolRelevanceFilter
      ? allTools
      : (await partitionRelevantTools(allTools, latestUserText)).full
    : null;
  return { allTools, nativeTools, promptBasedTools };
}
