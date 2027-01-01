import type { PersonMessage } from './action-reviewer';
import type { ApprovalRequest } from './approvals';
import type { PromptInjectionTaintState } from './prompt-injection';
import type { ChatMessage, Provider } from './providers';

// Types shared by the agent loop (engine.ts), the modules it is made of, and
// the sub-agents.
export type EmittedEvent = Record<string, unknown>;
// Allows deep sub-agent tool helpers to emit events for a conversation without
// threading a callback through every intermediate signature.
export const conversationOnEventMap = new Map<string, (event: EmittedEvent) => void>();

// Orchestration style -- a separate axis from confirmationMode/planMode
// above (those control *permission*; this controls *how many passes the
// request gets*, and by "how many roles"). 'single' is today's only
// historical behavior: one continuous tool-using loop from request to
// answer. 'decompose': one upfront Planner pass breaks the request into a
// short concrete plan (shown to the person, then handed to the same loop as
// context) before the normal loop runs. 'team': the same Planner pass, then
// the normal loop as an explicitly-labeled "Executor", then a closing
// Verifier pass that reviews the Executor's answer against the plan and
// either confirms it or flags what's missing -- three distinct roles, each
// its own labeled message, same underlying model and tools throughout (this
// app has no mechanism for genuinely separate agent processes/contexts, so
// "multiple agents" here means multiple distinctly-framed passes over the
// same loop, not literally separate processes).
export type OrchestrationMode = 'single' | 'decompose' | 'team';

export type RunTurnOptions = {
  provider: Provider;
  model: string;
  baseUrl: string;
  apiKey: string | null;
  nativeToolCalling: boolean;
  workspaceDir: string;
  // Folders the person named in their messages (see everyday-commands.ts).
  projectDirs?: string[];
  // Only used by the 'local' provider -- see providers.ts's StreamChatArgs.
  conversationId?: string;
  history: ChatMessage[];
  // What the person really wrote, for the reviewer. A sub-agent's history holds
  // a task written by the main agent instead.
  personMessages?: PersonMessage[];
  confirmationMode: boolean;
  // Plan mode: the model gets no tools at all (native or prompt-based) and
  // an explicit instruction to only describe what it would do -- matches
  // Claude Code's own Plan Mode (propose, don't act). Takes priority over
  // confirmationMode (there's nothing to confirm if nothing can run).
  planMode: boolean;
  orchestration: OrchestrationMode;
  // Internal, set only by a subagent's own dispatch (see
  // runthe appSubagent below) when it recursively calls runAgentTurn for
  // itself -- never set by manager.ts for a real top-level user turn. When
  emailingSubagentMode?: boolean;
  // Same restricted-tool-list pattern as emailingSubagentMode above, for the Office (Word/Excel/PowerPoint/PDF)
  // and Visuals (chart/infographic) sub-agents -- see runOfficeSubagent/
  // runVisualsSubagent (subagents/office, subagents/visuals) and
  // getSubagentOnlyToolOwners() below, which blocks these tools' names from
  // being called directly outside their own sub-agent turn.
  officeSubagentMode?: boolean;
  visualsSubagentMode?: boolean;
  // Same pattern again for the Web (Chromium browser control) and Scraping
  // (Crawl4AI bulk extraction) sub-agents -- see runWebSubagent/
  // runScrapingSubagent (subagents/web, subagents/scraping).
  webSubagentMode?: boolean;
  scrapingSubagentMode?: boolean;
  // Same pattern again for the Ruche Code (Read/Write/Edit/Glob/Grep/Bash-
  // style software development) sub-agent -- see runRucheCodeSubagent
  // (subagents/ruche-code).
  rucheCodeSubagentMode?: boolean;
  // Same pattern again for the Database sub-agent -- see
  // runDatabaseSubagent (subagents/database).
  databaseSubagentMode?: boolean;
  // Same pattern again for the Cybersecurity sub-agent -- see
  // runSecuritySubagent (subagents/security).
  securitySubagentMode?: boolean;
  // Same pattern again for the Desktop-control sub-agent -- see
  // runDesktopSubagent (subagents/desktop).
  desktopSubagentMode?: boolean;
  // Same pattern again for the Social/messaging sub-agent -- see
  // runSocialSubagent (subagents/social).
  socialSubagentMode?: boolean;
  // Same pattern again for the Pricing sub-agent -- see
  // runPricingSubagent (subagents/pricing).
  pricingSubagentMode?: boolean;
  // Same pattern again for the SEO sub-agent -- see runSeoSubagent
  // (subagents/seo).
  seoSubagentMode?: boolean;
  // Same pattern again for the Deep Research sub-agent -- see
  // runDeepResearchSubagent (subagents/deep-research).
  deepResearchSubagentMode?: boolean;
  // Same pattern again for the File Analysis sub-agent -- see
  // runFileAnalysisSubagent (subagents/file-analysis).
  fileAnalysisSubagentMode?: boolean;
  // Same pattern again for the Knowledge Base sub-agent -- see
  // runKnowledgeBaseSubagent (subagents/knowledge-base).
  knowledgeBaseSubagentMode?: boolean;
  // Same pattern again for the File Organizer sub-agent -- see
  // runFileOrganizerSubagent (subagents/file-organizer).
  fileOrganizerSubagentMode?: boolean;
  onEvent: (event: EmittedEvent) => void;
  // Resolves once the person accepts/rejects the pending action -- see
  // manager.ts's confirmation resolver map. Only called when
  // confirmationMode is on.
  waitForConfirmation: (actionId: string, request: ApprovalRequest) => Promise<boolean>;
  // Resolves once the person picks an answer to an ask_clarifying_question
  // call -- same pause/resume shape as waitForConfirmation above, but
  // carries back which option(s) were chosen instead of a plain boolean.
  // Called unconditionally for that one tool regardless of confirmationMode
  // (it's not a sensitive-action gate, it's the model asking a real
  // question it needs an answer to before it can continue).
  waitForQuestionAnswer: (actionId: string) => Promise<string[]>;
  // Forceful stop -- see manager.ts's #abortControllers. Passed straight
  // through to the in-flight HTTP call (providers.ts) and the running tool
  // (tools.ts / mcp.ts), so Stop kills whatever is actually in flight
  // instead of only taking effect at the next loop boundary.
  // Shared across parent turn and nested sub-agent invocations so indirect
  // prompt-injection taint detected inside a sub-agent stays enforced for
  // subsequent high-impact tool calls in the same user turn.
  taintState?: PromptInjectionTaintState;
  abortSignal: AbortSignal;
};
