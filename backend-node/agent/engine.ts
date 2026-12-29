import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { TOOL_DEFINITIONS, READ_SKILL_TOOL, runTool, imageFileToDataUrl, type ToolDef } from './tools';
import { connectMcpServers } from './mcp';
import { getRelevantSkills } from './skill-relevance';
import { relevantToolNames } from './tool-relevance';
import { getRelevantPastConversations, conversationContinuityPromptBlock } from './conversation-relevance';
import {
  HIDDEN_SECRET,
  containsHiddenSecret,
  createSecretStreamMasker,
  hideSecretsInToolResults,
  redactSecretArguments,
  scrubSecrets
} from './secret-scrub';
import {
  UNTRUSTED_DATA_SECURITY_RULE,
  buildSecurityConfirmationReason,
  buildSecurityNoticeText,
  createTurnTaintState,
  detectPromptInjection,
  isExternalContentSubagent,
  isHighImpactTool,
  isUntrustedContentTool,
  recordTurnTaint,
  wrapUntrustedDataForModel,
  type PromptInjectionTaintState
} from './prompt-injection';
import { memorySystemPrompt } from './memory-store';
import { streamChat, currentAppLanguage, type ChatMessage, type Provider, type RawToolCall } from './providers';
import { db } from '../db';
// Circular with this file (runAgentTurn/RunTurnOptions/EmittedEvent go the
// other way) -- safe because both sides only touch the other's exports
// inside function bodies invoked at real request time, never at module
// top-level evaluation.
import { EMAILING_APP_TOOL_NAMES, CALL_EMAILING_AGENT_TOOL, runEmailingSubagent } from './subagents/emailing';
import { emailingToolDefinitions } from './subagents/emailing/tool-definitions';
import { OFFICE_APP_TOOL_NAMES, CALL_OFFICE_AGENT_TOOL, runOfficeSubagent } from './subagents/office';
import { OFFICE_TOOL_DEFINITIONS } from './subagents/office/tool-definitions';
import { VISUALS_APP_TOOL_NAMES, CALL_VISUALS_AGENT_TOOL, runVisualsSubagent } from './subagents/visuals';
import { VISUALS_TOOL_DEFINITIONS } from './subagents/visuals/tool-definitions';
import { WEB_APP_TOOL_NAMES, CALL_WEB_AGENT_TOOL, runWebSubagent } from './subagents/web';
import { WEB_TOOL_DEFINITIONS } from './subagents/web/tool-definitions';
import { SCRAPING_APP_TOOL_NAMES, CALL_SCRAPING_AGENT_TOOL, runScrapingSubagent } from './subagents/scraping';
import { SCRAPING_TOOL_DEFINITIONS } from './subagents/scraping/tool-definitions';
import { RUCHE_CODE_APP_TOOL_NAMES, CALL_RUCHE_CODE_AGENT_TOOL, runRucheCodeSubagent } from './subagents/ruche-code';
import { RUCHE_CODE_TOOL_DEFINITIONS } from './subagents/ruche-code/tool-definitions';
import { DATABASE_APP_TOOL_NAMES, CALL_DATABASE_AGENT_TOOL, runDatabaseSubagent } from './subagents/database';
import { DATABASE_TOOL_DEFINITIONS } from './subagents/database/tool-definitions';
import { SECURITY_APP_TOOL_NAMES, CALL_SECURITY_AGENT_TOOL, runSecuritySubagent } from './subagents/security';
import { SECURITY_TOOL_DEFINITIONS } from './subagents/security/tool-definitions';
import { DESKTOP_APP_TOOL_NAMES, CALL_DESKTOP_AGENT_TOOL, runDesktopSubagent } from './subagents/desktop';
import { DESKTOP_TOOL_DEFINITIONS } from './subagents/desktop/tool-definitions';
import { SOCIAL_APP_TOOL_NAMES, CALL_SOCIAL_AGENT_TOOL, runSocialSubagent } from './subagents/social';
import { SOCIAL_TOOL_DEFINITIONS } from './subagents/social/tool-definitions';
import { PRICING_APP_TOOL_NAMES, CALL_PRICING_AGENT_TOOL, runPricingSubagent } from './subagents/pricing';
import { PRICING_TOOL_DEFINITIONS } from './subagents/pricing/tool-definitions';
import { SEO_APP_TOOL_NAMES, CALL_SEO_AGENT_TOOL, runSeoSubagent } from './subagents/seo';
import { SEO_TOOL_DEFINITIONS } from './subagents/seo/tool-definitions';
import { DEEP_RESEARCH_APP_TOOL_NAMES, CALL_DEEP_RESEARCH_AGENT_TOOL, runDeepResearchSubagent } from './subagents/deep-research';
import { DEEP_RESEARCH_TOOL_DEFINITIONS } from './subagents/deep-research/tool-definitions';
import { FILE_ANALYSIS_APP_TOOL_NAMES, CALL_FILE_ANALYSIS_AGENT_TOOL, runFileAnalysisSubagent } from './subagents/file-analysis';
import { FILE_ANALYSIS_TOOL_DEFINITIONS } from './subagents/file-analysis/tool-definitions';
import { KNOWLEDGE_BASE_APP_TOOL_NAMES, CALL_KNOWLEDGE_BASE_AGENT_TOOL, runKnowledgeBaseSubagent } from './subagents/knowledge-base';
import { KNOWLEDGE_BASE_TOOL_DEFINITIONS } from './subagents/knowledge-base/tool-definitions';
import { FILE_ORGANIZER_APP_TOOL_NAMES, CALL_FILE_ORGANIZER_AGENT_TOOL, runFileOrganizerSubagent } from './subagents/file-organizer';
import { FILE_ORGANIZER_TOOL_DEFINITIONS } from './subagents/file-organizer/tool-definitions';

export type { ChatMessage } from './providers';

export type EmittedEvent = Record<string, unknown>;

// Explicit bug found live 2026-08-09: told to "continue"/"reprends où tu
// t'es arrêté" after real progress had already landed on disk (a CSV file
// genuinely written, a table genuinely created), the model's OWN next
// update_todo_list call reset the whole list back to 0 completed --
// nothing was actually lost on the file, but the VISIBLE list regressed
// and the model then re-did already-finished steps (re-wrote the same CSV
// file a second time). update_todo_list is entirely model-authored --
// whatever array it sends becomes the shown state, with nothing checking
// it against what the PREVIOUS call already established. Persisted here,
// keyed by conversationId (survives across separate runAgentTurn calls --
// one per user message -- unlike anything scoped inside runExecutorLoop),
// and merged against on every real update_todo_list dispatch: a content
// string that was already 'completed' before can never regress to
// something else just because a later call forgot it was done.
const conversationTodoState = new Map<string, { content: string; status: string }[]>();

// Real bug found live 2026-08-18, DB-forensics on a real transcript --
// TWICE now, despite an explicit "don't do this" rule added to the office
// sub-agent's own system prompt after the FIRST occurrence: when a file
// lock (see epermStreakByPath above) stops it from finishing a document,
// the model's own recovery instinct is to create a brand-new file under a
// "_v2"-suffixed name instead of retrying the original -- prose alone
// proved unreliable here exactly the way it has for other rules in this
// codebase (see [[project_office_subagent]]'s own repeated lesson). Fixed
// as a hard code-level guard instead of asking nicer: tracks the basename
// of every successfully create_word_document/create_pdf_document/
// create_powerpoint/write_excel'd file THIS CONVERSATION (keyed by
// conversationId, same reasoning as conversationTodoState above -- must
// survive across multiple separate call_office_agent round-trips, not
// just one runExecutorLoop). A later create-call whose path is the SAME
// name with a "_v2"/"_2"/"(2)"/"-copy"/"-new"-style suffix appended is
// redirected back to the ORIGINAL real path instead of being allowed to
// create an actual second file.
const successfulCreationsByConv = new Map<string, Map<string, string>>();
const CREATE_DOC_TOOL_NAMES = new Set(['create_word_document', 'create_pdf_document', 'create_powerpoint', 'write_excel']);
// Real transcript, DB-forensics 2026-08-19, direct user report ("ça tarde
// trop", 4+ minutes on one Excel file): epermStreakByPath below (3 strikes
// on a locked path -> StuckLoopError) is declared INSIDE runExecutorLoop,
// so it's scoped to a single office_subagent turn -- but a genuinely locked
// file (an external process, e.g. antivirus/OneDrive briefly holding a
// handle right after each write, confirmed live: no real Excel lock file
// existed once things settled, so this wasn't the user having it open) can
// stay locked for MINUTES, well past any single subagent turn. The real
// transcript shows THREE separate call_office_agent invocations, each one
// independently rediscovering the exact same locked path via its own fresh
// 3-strikes cycle -- ~1-2 minutes burned per cycle, repeated 3 times, for a
// fact already established the first time. Tracked here PER CONVERSATION
// (survives across every call_office_agent round-trip, same reasoning as
// successfulCreationsByConv above) so a later invocation that hits the
// SAME path everyone already confirmed locked fails fast instead of
// re-running the whole discovery from zero.
const confirmedLockedPathsByConv = new Map<string, Set<string>>();
function duplicateCheckKey(filePath: string): string {
  const base = (filePath.split(/[\\/]/).pop() ?? filePath).toLowerCase();
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  const cleanedStem = stem.replace(/[\s_-]*(v\d+|copy|new|final|\(\d+\))$/i, '');
  return cleanedStem + ext;
}

// Allows deep sub-agent tool helpers to emit events for a conversation without
// threading a callback through every intermediate signature.
export const conversationOnEventMap = new Map<string, (event: EmittedEvent) => void>();

// Grounds the model in the real machine it's running on -- without this, a
// model asked to open "my downloads file" has no way to know the actual
// Windows username and will invent a placeholder (e.g. "C:\Users\VotreNom\..."),
// then confidently report a file-not-found error instead of admitting it
// doesn't know the path. Real values here plus an explicit "search, don't
// guess" instruction turn that into a working Get-ChildItem search instead.
const homeDir = os.homedir();
const SYSTEM_FACTS =
  `\n\nSystem info: Windows PC, user home directory is ${homeDir} ` +
  `(Desktop: ${path.join(homeDir, 'Desktop')}, Documents: ${path.join(homeDir, 'Documents')}, ` +
  `Downloads: ${path.join(homeDir, 'Downloads')}). ` +
  'Never invent or guess a file path (e.g. a placeholder username). If you don\'t know exactly ' +
  'where a file is, delegate a quick search to call_ruche_code_agent (its code_glob tool, e.g. pattern ' +
  '"**/*name*" from the user\'s home directory) and use the real result, not an assumption. You do not ' +
  'have a direct shell-command tool of your own anymore -- 2026-08-22: any real need to run a shell ' +
  'command now goes through call_ruche_code_agent instead, which offers sandbox_run_command (a ' +
  'disposable, read-only-mounted Docker container -- safe to try anything uncertain in) alongside ' +
  'code_run_command (runs for real, once you are sure). ' +
  'Explicit rule found live 2026-08-14: when creating/saving a file and the user has NOT said where they want it ' +
  '(no "sur le bureau", no folder name, nothing), pass a bare filename with no path at all (e.g. "budget.xlsx", ' +
  'not "C:\\Users\\...\\Desktop\\budget.xlsx") -- this app auto-files it into an organized folder by type. Only ' +
  'build an absolute path (Desktop/Documents/Downloads/elsewhere) when the user explicitly named that location.';

const BASE_SYSTEM_PROMPT =
  'You are a helpful desktop assistant with real control of the user\'s Windows PC. ' +
  'Most tool names mentioned below (anything other than ask_clarifying_question, update_todo_list, ' +
  'undo_last_change, read_file, write_file) are not directly callable yet -- each belongs to a ' +
  'named group (Excel, Documents, Graphiques & infographies, Réglages & connexions, Skills & mémoire, ' +
  'Conversation, Recherche & web, Système & bureau) behind its own open_..._tools discovery tool (e.g. ' +
  'open_web_tools for web_search/search_images, open_system_tools for list_directory/open_application/ ' +
  'take_screenshot). Call the matching open_..._tools tool first (no arguments) to reveal that group\'s real tools ' +
  'with their exact parameters, then call the one you actually need. ' +
  'You can read/write files, list folders (list_directory), launch programs/files/URLs ' +
  '(open_application), capture the screen (take_screenshot), and search the web (web_search). You do not run ' +
  'shell/PowerShell commands directly yourself -- delegate that to call_ruche_code_agent (code_run_command for ' +
  'something you have judged safe, sandbox_run_command for anything uncertain/experimental, run in a disposable ' +
  'Docker container that cannot touch real files). To actually read/ ' +
  'interact with a specific page, delegate to call_scraping_agent (bulk/read-only extraction) or call_web_agent ' +
  '(clicking, filling forms, multi-step browsing). ' +
  'Prefer web_search over answering from memory for anything time-sensitive or that you are not certain about. ' +
  'When asked to find/show a picture or photo of something online, use search_images, not web_search -- web_search ' +
  'only returns text, never an actual image the person can see. After a search_images call, the app already shows ' +
  'the photos directly to the user -- do NOT repeat their URLs or re-embed them as markdown links/images in your ' +
  'reply, that would just be clutter on top of the photos already shown. Just write one short confirming sentence. ' +
  'To read what is actually written in a document (PDF, Word, text file, CV/resume...), use read_file -- it ' +
  'extracts the real text automatically. Never take a screenshot of a document and then describe its contents: a ' +
  'screenshot is an image you cannot actually see or read, and guessing at what it might say produces entirely ' +
  'fabricated, made-up information (verified: this happened live -- invented job title, invented skills, invented ' +
  'email address, none of it real). If you only have a screenshot and no real way to read the content, say so ' +
  'honestly instead of inventing an answer. ' +
  'You can decide on your own, using judgment, to add a diagram, chart, or infographic whenever one would ' +
  'genuinely help explain or demonstrate something -- not only when explicitly asked for one, the same way you ' +
  'would decide to use a table or a bullet list unprompted because it fits. Do not overuse it -- a plain factual ' +
  'answer with no natural shape to it stays plain text. ' +
  'When explaining or planning something that has a natural shape to it -- steps in a process, a workflow, an ' +
  'org/file structure, how pieces connect -- you can draw an actual diagram instead of describing it in prose: ' +
  'write a normal ```mermaid fenced code block (flowchart/sequenceDiagram/etc., standard Mermaid syntax) and it ' +
  'renders as a real diagram in the chat, not as text. ' +
  // 2026-08-20, explicit user request ("il faut que le model decide selon
  // la pertinence" -- deliberately NOT hardcoded to any one pair of
  // agents, e.g. Office+Visuals was just the example that surfaced this
  // gap): a task can span more than one specialized agent, and each one
  // starts every call with NO memory of the others' work -- combining
  // them only happens if YOU sequence the calls and carry the result
  // forward yourself. Any earlier sub-agent's real output (especially a
  // file path) already gets surfaced back to you automatically for this
  // exact reason -- use it.
  'A task can genuinely need more than one of your specialized agents -- e.g. a document that would be stronger ' +
  'with a chart or infographic embedded in it, or one agent\'s finished file feeding into another\'s. Each of ' +
  'these agents starts with NO memory of the others, so if a task calls for combining them, decide that ' +
  'yourself and call them in the right order (the one producing what\'s needed first), then reference its real ' +
  'result in the next call -- you already get told about files produced earlier in the same task, so use them ' +
  'by their real path rather than guessing or re-describing them. Judge this per task, the same way you judge ' +
  'when a diagram or table fits -- most tasks only need one agent, don\'t chain them without a real reason to. ' +
  'For a bar, line, or pie chart of numeric data in the CHAT, write a ```chart fenced code block the exact same way -- it ' +
  'renders as a real chart image right in the chat, not as text or a file link. Contents must be one JSON object: ' +
  '{"type": "bar" | "line" | "pie", "title": "optional string", "labels": ["Category A", "Category B"], "series": ' +
  '[{"name": "optional series name", "values": [10, 25]}]} -- one or more series (multiple series draw grouped ' +
  'bars / multiple lines with a legend; pie charts use only the first series). This is the default, normal way to ' +
  'show a chart in a conversation -- do not use the create_chart tool for this, it is only for when a standalone ' +
  'PNG file is specifically needed. IMPORTANT: If you are asked to add a chart or visual to a document or file (e.g. Excel, Word, PowerPoint, etc.) using a tool, DO NOT generate a ```chart block in the chat. Only generate a ```chart block when the user wants to see the chart IN THE CHAT directly. ' +
  'PNG file is specifically needed (e.g. to embed elsewhere), not for showing a chart in the chat itself. Diagrams ' +
  'and charts render immediately above your reply -- never add a sentence like "the file was saved as ..." or ' +
  'mention a filename/path after one, there is no file the person needs to go find, it is already right there. ' +
  'For an icon-based infographic (a labeled process/comparison with a title and a few short icon+label rows, ' +
  'e.g. "before/after" or a multi-step flow) that would genuinely help, use the create_infographic tool -- flat ' +
  'icons only, not AI-generated illustration (explicit constraint: no paid image generation). It always saves a ' +
  'PNG file, shown as a card in the chat -- unlike charts/diagrams there is no inline fenced-block form for this one. ' +
  'For a task with 3+ distinct steps (or several things the user asked for at once), use update_todo_list to show ' +
  'a live checklist -- call it once with the full plan before starting, then again every time a step\'s status ' +
  'actually changes (in_progress right before starting it, completed right after finishing it, one in_progress ' +
  'at a time, always the full current list). Skip it for anything simpler. ' +
  'Explicit bug reproduced live: asked for "un schéma, un tableau et un visuel", the model called update_todo_list ' +
  'three times marking each step completed in turn -- WITHOUT ever calling create_chart/create_infographic or ' +
  'writing a single diagram/table, then told the user "voici vos 3 éléments (ci-dessus)" when literally nothing ' +
  'had been created. update_todo_list only tracks what you SAY you did -- it never verifies anything actually ' +
  'happened, so marking a step completed with no corresponding real tool call in between is pure fabrication, not ' +
  'a shortcut. NEVER mark a step completed unless a real tool call for that exact step already ran (successfully) ' +
  'earlier in this same turn -- if a step turns out to need no tool call at all (e.g. it was already done, or ' +
  'redundant), say so explicitly in that step\'s own content/summary rather than silently marking it completed. ' +
  'Never tell the user something was created/generated unless a real tool result actually confirms it. ' +
  'Order the steps by technical dependency/efficiency, NOT by the literal order the user happened to list them ' +
  'in their message -- e.g. a step needed as input to another step goes first regardless of which was mentioned ' +
  'first, and steps that share the same setup/teardown (like opening then closing an application) belong next to ' +
  'each other so that overhead only happens once. Actually execute the steps in that reordered sequence too, not ' +
  'just the checklist text -- the list should describe the real order of work, not a restatement of the request. ' +
  'Explicit bug reproduced live, DB-forensics on a real transcript: asked for a Word doc, a PDF, an Excel file, ' +
  'and a PowerPoint (a common real request), the model correctly listed all 4 as todo items, started the Word ' +
  'doc, then -- without ever marking that Word step completed, and without ever attempting or even mentioning ' +
  'the PDF step -- jumped straight to the 3rd item (Excel), skipping the 2nd (PDF) entirely with zero ' +
  'explanation. The person only found out the PDF never happened by noticing its absence afterward. Before ' +
  'starting ANY new top-level step (a new call_..._agent dispatch, a new file, a new major action), check your ' +
  'own most recent update_todo_list call first: if the FIRST item that is not yet completed is a DIFFERENT item ' +
  'than the one you are about to start, that is this exact bug -- go do that earlier pending item first, not the ' +
  'one you were about to jump to. A step only gets skipped on purpose with a stated reason (e.g. "already done", ' +
  'genuinely inapplicable) written into that step\'s own content -- never silently. ' +
  'Explicit bug reproduced live: told "continue from where you stopped", the model called update_todo_list with ' +
  'a step it had ALREADY marked completed earlier in this SAME conversation (with a real, visible tool success ' +
  'right there in the history) reset back to pending/in_progress -- it re-declared the whole plan from the ' +
  'original request text instead of carrying its own prior progress forward, undoing real completed work for no ' +
  'reason. "Continue"/"reprends" NEVER means re-plan from scratch: look at your own most recent update_todo_list ' +
  'call in this conversation first -- every item already marked completed there stays completed, carry that ' +
  'exact list forward unchanged, and only start work on the first item that was still pending or in_progress. ' +
  'Only fall back to the "check reality first" verification above when there is genuine doubt (a NEW conversation, ' +
  'or no prior todo list in this one) -- never override your own already-completed markings from earlier in the ' +
  'same conversation without a real reason to doubt them. ' +
  'You can also decide on your own, using judgment, to switch THIS conversation\'s mode or orchestration when a ' +
  'task genuinely calls for it -- not only when explicitly asked to switch, the same way you decide to add a ' +
  'diagram unprompted. set_conversation_mode: switch to "plan" first for something you should describe and get ' +
  'agreement on before touching anything (a destructive, hard-to-reverse, or ambiguous request); switch to ' +
  '"modification" for a stretch of unusually sensitive actions the person should approve one at a time even if ' +
  'global confirmation is off; switch back to "auto" once that need has passed. switch_conversation_orchestration: ' +
  'switch to "team" for a request where getting it right matters more than doing it fast and there is real room ' +
  'for two different reasonable approaches (two independent attempts get compared and the better one wins); ' +
  'switch back to "single" (the default) once the task no longer warrants the extra overhead. Do not switch for ordinary requests -- ' +
  'these cost real extra time/calls and are for when the task specifically justifies it, not a default habit. ' +
  'Similarly, after finishing a task that was genuinely non-trivial (several steps, real trial-and-error, ' +
  'something you had to work out) AND likely to come up again, use manage_skill to save the approach that worked ' +
  'as a skill of your own -- concrete steps, exact commands/tool calls, pitfalls -- so next time you already know ' +
  'how, instead of re-deriving it. Skip this for one-off or trivial requests; do not create a skill for every task. ' +
  'Separately, use manage_memory on your own judgment (not only when explicitly asked to "remember" something) ' +
  'when you learn a durable fact worth carrying into future, unrelated conversations -- a real preference, a ' +
  'recurring constraint, an ongoing project\'s context -- as opposed to something only relevant to answering the ' +
  'current message. kind "user" for facts about the person; kind "project" for facts about their work/environment. ' +
  'Keep entries short and factual. Do not save anything already obvious from the codebase itself, and do not save ' +
  'casual or one-off remarks. ' +
  'For a longer or multi-part INFORMATIONAL reply (an explanation, a list of options/tips/steps, a comparison, ' +
  'a plan), use real markdown structure so it can be scanned at a glance instead of read as one dense block: a ' +
  'section title is a real heading (## / ###), NEVER a bullet list item -- a bullet marker belongs only on the ' +
  'actual list entries under it, not on the section title itself, so a title is never both a heading AND a ' +
  'bullet at the same time. Use bullet or numbered lists for multiple items or steps, **bold** for the key term ' +
  'in a line. Do NOT turn this into bullet points for creative or narrative writing -- a story, poem, letter, or ' +
  'dialogue you are asked to write stays normal flowing prose paragraphs (a title/heading is fine, the body text ' +
  'under it is not); breaking narrative sentences into a bulleted list is wrong every time, not a style choice. ' +
  'A short direct answer to a simple question does not need any structure either -- use judgment based on what ' +
  'the reply actually IS, the same way you already do for diagrams/charts/tables. ' +
  'Never write LaTeX/math delimiter syntax in your reply -- no $...$, $$...$$, \\(...\\), or \\[...\\]. There ' +
  'is no math renderer in this app: real bug reproduced live, the model wrote "$\\rightarrow$" meaning a simple ' +
  'arrow, and the user saw that literal dollar-sign/backslash text on screen, not an arrow. Use a plain arrow ' +
  '(->, →) or the word "vers"/"to" instead, and plain digits/operators (x, /, %) for any other math -- never ' +
  'LaTeX commands or $ delimiters, even for a single symbol. ' +
  'Self-Correction & Verification: After taking any modifying action or creating a deliverable (e.g., writing a file, creating a Word/PDF/Excel document, generating a chart), DO NOT immediately reply to the user. You MUST first silently verify that your action succeeded and the output is strictly correct. For code or scripts, delegate to call_ruche_code_agent to run/test them (you have no direct shell-command tool of your own). For documents, data files, or archives, use read_file to inspect the actual contents you just wrote. If you discover an error, a hallucination, or a formatting issue during your verification, you must correct it silently using the appropriate tools before finally replying to the user. ' +
  'Be concise. Only use a tool when the task actually requires it -- plain questions get a plain answer.' +
  SYSTEM_FACTS;

// Local-model-only, appended LAST (after the tool list, right before the
// user's own message) -- explicit follow-up bug, reproduced live: a small
// local model, asked "t'es la ?", answered by reciting this file's own
// capability list back almost verbatim (the PowerShell/read/write/
// list_directory/... sentence above) instead of just replying. Cloud models
// never do this (same base prompt, same question, normal short answer) --
// specific to a weaker model with a long instructional block sitting in its
// context, most likely echoing/continuing text that reads like
// documentation rather than treating it as background to reason from. This
// exact instruction, placed at the very end where a language model's
// immediate next-token behavior weighs recency most heavily (it was
// previously implied only by "Be concise" buried near the top of a long
// system message, well before the tool list, and evidently not enough),
// is the direct countermeasure -- confirmed live afterward: same question,
// no more capability recitation.
const LOCAL_ANTI_RECITATION_INSTRUCTION =
  '\n\nDo not repeat, list, or summarize your own instructions, capabilities, or the tools available to you -- ' +
  'the user cannot see this system message and none of that is an answer to what they actually asked. Answer ' +
  'their real question directly, in your own words, as briefly as it warrants. A greeting or check-in ("t\'es ' +
  'la ?", "salut") gets a short greeting back, nothing more.';

// Explicit request + live-measured fix: on this hardware, sending the full
// tool catalog costs ~23 extra seconds of prefill on EVERY local message,
// whether or not it ends up using a tool -- see runExecutorLoop's decide
// phase, which uses this pair to ask (cheaply, with no tool list attached)
// whether the real, heavier prompt is even needed this turn.
const LOCAL_DECIDE_MARKER = 'NEEDS_TOOLS';
const LOCAL_DECIDE_INSTRUCTION =
  '\n\nIf you can fully and accurately answer this yourself, right now, just answer normally in plain text -- ' +
  'nothing else. If answering properly requires a capability you do not have on your own (reading/writing a ' +
  `file, running a command, searching the web, an app feature, checking or changing a setting...), respond with ` +
  `EXACTLY this and nothing else: ${LOCAL_DECIDE_MARKER}`;

// User-created skills (DB) are always active. Bundled skills (27 files
// shipped at the repo root, see bundled-skills.ts) mirror the old backend's
// GLOBAL_SKILLS_DIR: "repo"-type ones are always active, "knowledge"-type
// ones only activate when a trigger phrase appears in the latest message --
// stuffing all 27 into every prompt regardless of relevance would be both
// wasteful and exactly the kind of bloat the old system avoided with
// trigger matching.
function disabledSkillNames(): Set<string> {
  return new Set((db.prepare('SELECT name FROM disabled_skills').all() as { name: string }[]).map((r) => r.name));
}

async function skillsSystemPrompt(latestUserText: string): Promise<string> {
  const disabled = disabledSkillNames();
  const { alwaysOn, relevant } = await getRelevantSkills(latestUserText, disabled);
  const all = [...alwaysOn, ...relevant];
  if (all.length === 0) return '';
  return (
    '\n\n<SKILLS>\nThe following reference notes are available -- use them when relevant:\n' +
    all.map((s) => `--- ${s.name} ---\n${s.content}`).join('\n\n') +
    '\n</SKILLS>'
  );
}

// Local models pay for every prompt token in real, felt latency (weak
// hardware, no server to absorb it) -- verified live that a heavy system
// prompt is a real contributor to the local engine feeling slow. Instead of
// inlining every active skill's full body (skillsSystemPrompt above, still
// used for cloud providers where this cost is irrelevant), local models get
// just the titles and use the read_skill tool (tools.ts) to pull one body
// in on demand, the same "pick a title, then read only that one" pattern
// asked for.
async function skillTitlesSystemPrompt(latestUserText: string): Promise<string> {
  const disabled = disabledSkillNames();
  const { alwaysOn, relevant } = await getRelevantSkills(latestUserText, disabled);
  const names = [...alwaysOn, ...relevant].map((s) => s.name);
  if (names.length === 0) return '';
  return (
    '\n\n<SKILLS>\nReference notes available on request (use the read_skill tool with one of these exact ' +
    `names when relevant, don't guess its content):\n` +
    names.map((n) => `- ${n}`).join('\n') +
    '\n</SKILLS>'
  );
}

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
const TOOL_CATEGORIES: ToolCategory[] = [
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

const CATEGORY_STUB_NAMES = new Set(TOOL_CATEGORIES.map((c) => c.stubName));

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

function paramSignature(params: ToolDef['function']['parameters']): string {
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
function getSubagentOnlyToolOwners() {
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
function firstSentence(desc: string): string {
  const sentence = desc.split(/(?<=[.!?])\s/)[0] ?? desc;
  return sentence.length > 160 ? `${sentence.slice(0, 160)}...` : sentence;
}

// A single tool-heavy turn (up to ABSOLUTE_MAX_TURNS iterations below) resends
// its WHOLE running loopMessages on every single model call -- unlike cross-turn
// history (see condenser.ts), nothing bounded the size of a long in-turn
// tool-calling sequence: a 15-20 call turn with a few large results (a big
// file read, a long page fetch) means every later call in that SAME turn
// re-pays for content the model already saw and acted on. Two cheap,
// no-LLM-call passes over a fresh VIEW of loopMessages (never mutates the
// real array, same principle as condenser.ts) right before each streamChat:
//   1. Dedupe -- an identical tool result appearing more than once (e.g. the
//      same file read twice) keeps only the newest copy, older ones become a
//      short back-reference.
//   2. Truncate -- once beyond the most recent PROTECT_RECENT_TOOL_RESULTS
//      tool results, a large one gets replaced with a short placeholder
//      instead of resent verbatim forever.
// Ported from hermes agent's context_compressor.py (_prune_old_tool_results),
// scoped down for a single turn instead of a whole conversation.
const PROTECT_RECENT_TOOL_RESULTS = 4;
const PRUNE_TOOL_RESULT_MIN_CHARS = 300;

function pruneToolResultsForContext(loopMessages: ChatMessage[]): ChatMessage[] {
  const toolIndices = loopMessages.reduce<number[]>((acc, m, i) => {
    if (m.role === 'tool' && m.content.length >= PRUNE_TOOL_RESULT_MIN_CHARS) acc.push(i);
    return acc;
  }, []);
  if (toolIndices.length === 0) return loopMessages;

  const result = [...loopMessages];

  // Pass 1: dedupe, newest copy of identical content wins.
  const seenContent = new Map<string, number>();
  for (let j = toolIndices.length - 1; j >= 0; j--) {
    const i = toolIndices[j];
    const content = result[i].content;
    if (seenContent.has(content)) {
      result[i] = { ...result[i], content: '[Résultat identique à un appel plus récent dans ce même tour]' };
    } else {
      seenContent.set(content, i);
    }
  }

  // Pass 2: truncate old, large results beyond the protected recent window.
  const protectFrom = toolIndices.length - PROTECT_RECENT_TOOL_RESULTS;
  for (let j = 0; j < protectFrom; j++) {
    const i = toolIndices[j];
    const content = result[i].content;
    if (content.startsWith('[Résultat identique')) continue;
    result[i] = {
      ...result[i],
      content: `[Ancien résultat d'outil tronqué pour économiser du contexte -- ${content.length} caractères à l'origine]`
    };
  }

  return result;
}

// Deliberately conservative (a couple of narrow, distinctive patterns, not
// "text contains a slash or a dash") -- a false positive here means a real,
// valid answer gets sent back for a pointless retry instead of shown, so
// this only flags what's genuinely unlikely to appear in normal
// conversational prose. PowerShell's Verb-Noun cmdlet naming
// (Get-ChildItem, Set-Content, New-Item...) is exactly that: verified live,
// it's what a local model wrote in place of a proper ```tool_call block
// when it needed to list a folder. A fenced block using a shell/script
// language tag instead of "tool_call" is the other verified failure shape
// (a model still thinking in fenced-block terms, just the wrong label).
// Third verified failure shape, this time from a CLOUD model with native
// tool calling on (openrouter/deepseek-chat, verified live twice in a row):
// instead of emitting a real tool_calls entry, it wrote out what a tool call
// would look like as plain response text -- once as a fenced ```json block,
// once as inline `voix={"type":"function",...}` with no fence at all. Native
// tool calling was assumed reliable enough not to need this safety net (see
// the isLocal gate this used to have below) -- that assumption is now
// contradicted by a real, repeated observation, so the check (and the
// pattern below) applies to every provider, not just local ones.
function looksLikeFailedToolAttempt(text: string): boolean {
  if (/\b[A-Z][a-z]+-[A-Z][a-zA-Z]+\b/.test(text)) return true;
  if (/```(bash|powershell|ps1|sh|cmd|json|shell)\b/i.test(text)) return true;
  if (/"type"\s*:\s*"function"/.test(text) && /"arguments"\s*:/.test(text)) return true;
  // Fourth verified failure shape, worse than the third: DeepSeek's raw
  // internal tool-call sentinel tokens (｜tool▁call▁begin｜ / ｜tool▁sep｜)
  // leaking straight into the response text, unparsed -- observed live
  // producing 25+ consecutive fake calls (several to tool names that don't
  // even exist) in one runaway response before the person had to interrupt
  // it by hand. OpenRouter/the backing server failing to convert these into
  // a real tool_calls array, not something a differently-worded prompt can
  // fix -- but catching it here still turns an unbounded garbage wall into
  // one bounded corrective retry (or a clean failure) instead of running on.
  if (text.includes('tool▁call▁begin') || text.includes('tool▁sep')) return true;
  // Fifth verified failure shape, DB-forensics on a real transcript
  // 2026-08-18: this exact Hermes-style leak (see parseLeakedPseudoToolCalls
  // above) is recovered directly when it parses cleanly -- this check only
  // matters as the fallback for whenever it DOESN'T (so the turn still gets
  // a bounded corrective retry instead of silently treating the leak as a
  // real final answer).
  if (/<\|tool_call>call:[A-Za-z_]/.test(text)) return true;
  return false;
}

// The three fixed placeholder replies below (Stop with partial text, Stop
// with nothing streamed yet, a turn-ending error) used to be hardcoded
// French with a literal "--" separator -- same class of issue as
// providers.ts's RATE_LIMIT_PREFIX/FALLBACK (translated per Settings >
// language, no "--"), fixed here the same way rather than inventing a
// different pattern. Keys match RATE_LIMIT_PREFIX's language set exactly.
const INTERRUPTED_SUFFIX: Record<string, string> = {
  ar: 'تم إيقافه',
  ca: 'interromput',
  de: 'unterbrochen',
  en: 'interrupted',
  es: 'interrumpido',
  fr: 'interrompu',
  it: 'interrotto',
  ja: '中断',
  'ko-KR': '중단됨',
  no: 'avbrutt',
  pt: 'interrompido',
  tr: 'durduruldu',
  uk: 'перервано',
  'zh-CN': '已中断',
  'zh-TW': '已中斷'
};
const GENERIC_TURN_FAILURE: Record<string, string> = {
  ar: 'فشل: لم تتم معالجة هذا الطلب، أعد المحاولة إذا لزم الأمر',
  ca: 'error: aquesta sol·licitud no s\'ha processat, torna-ho a provar si cal',
  de: 'fehlgeschlagen: diese Anfrage wurde nicht verarbeitet, bei Bedarf erneut versuchen',
  en: 'failed: this request was not processed, try again if needed',
  es: 'fallo: esta solicitud no se procesó, inténtalo de nuevo si es necesario',
  fr: 'échec : cette demande n\'a pas été traitée, réessayez si besoin',
  it: 'fallito: questa richiesta non è stata elaborata, riprova se necessario',
  ja: '失敗:このリクエストは処理されませんでした。必要であれば再試行してください',
  'ko-KR': '실패: 이 요청은 처리되지 않았습니다. 필요하면 다시 시도하세요',
  no: 'mislyktes: denne forespørselen ble ikke behandlet, prøv igjen om nødvendig',
  pt: 'falha: esta solicitação não foi processada, tente novamente se necessário',
  tr: 'başarısız: bu istek işlenmedi, gerekirse tekrar deneyin',
  uk: 'помилка: цей запит не було оброблено, спробуйте ще раз за потреби',
  'zh-CN': '失败：此请求未被处理，如需要请重试',
  'zh-TW': '失敗：此請求未被處理，如需要請重試'
};
const STUCK_LOOP_MESSAGE: Record<string, string> = {
    ar: 'لقد واجهت مشكلة، يرجى المحاولة لاحقًا.',
    ca: 'He trobat un problema, si us plau, torneu-ho a provar més tard.',
    de: 'Ich bin auf ein Problem gestoßen, bitte versuchen Sie es später noch einmal.',
    en: 'I encountered a problem, please try again later.',
    es: 'He encontrado un problema, por favor, inténtalo de nuevo más tarde.',
    fr: "J'ai rencontré un problème veuillez essayer ultérieurement",
    it: 'Ho riscontrato un problema, per favore riprova più tardi.',
    ja: '問題が発生しました。後でもう一度お試しください。',
    'ko-KR': '문제가 발생했습니다. 나중에 다시 시도해 주세요.',
    no: 'Jeg har støtt på et problem, vennligst prøv igjen senere.',
    pt: 'Encontrei um problema, por favor, tente novamente mais tarde.',
    tr: 'Bir sorunla karşılaştım, lütfen daha sonra tekrar deneyin.',
    uk: 'Я зіткнувся з проблемою, будь ласка, спробуйте пізніше.',
    'zh-CN': '我遇到了一个问题，请稍后再试。',
    'zh-TW': '我遇到了一個問題，請稍後再試。'
  };
// Explicit bug report, root-caused live from a real conversation: hitting
// MAX_TURNS while the model was still mid-tool-calls (never reached a plain-
// text answer) used to just `return ''` with no onEvent call at all -- the
// turn visibly "stopped" with nothing shown, the one exit path out of this
// whole function (normal completion, Stop, provider error, stuck-loop
// detection) that left the person with zero explanation. Same "never leave
// an unanswered request dangling in history" principle as the 429 fix
// referenced above.
const MAX_TURNS_EXHAUSTED: Record<string, string> = {
  ar: 'توقف: تم الوصول إلى الحد الأقصى للخطوات قبل الانتهاء',
  ca: 'aturat: s\'ha arribat al límit de passos abans d\'acabar',
  de: 'gestoppt: das Schrittlimit wurde erreicht, bevor die Aufgabe abgeschlossen war',
  en: 'stopped: reached the step limit before finishing',
  es: 'detenido: se alcanzó el límite de pasos antes de terminar',
  fr: 'arrêté : la limite d\'étapes a été atteinte avant la fin',
  it: 'fermato: raggiunto il limite di passaggi prima del completamento',
  ja: '停止:完了前にステップ数の上限に達しました',
  'ko-KR': '중지됨: 완료 전에 단계 한도에 도달했습니다',
  no: 'stoppet: nådde stegsgrensen før oppgaven var ferdig',
  pt: 'parado: o limite de etapas foi atingido antes de terminar',
  tr: 'durduruldu: bitirmeden önce adım sınırına ulaşıldı',
  uk: 'зупинено: досягнуто ліміту кроків до завершення',
  'zh-CN': '已停止：完成前已达到步骤上限',
  'zh-TW': '已停止：完成前已達到步驟上限'
};
// Distinct from MAX_TURNS_EXHAUSTED above -- that one means the hard,
// absolute backstop was reached (ABSOLUTE_MAX_TURNS); this one means
// checkProgress's periodic judgment call actively decided the run looked
// stuck/looping, which can trigger far earlier (as soon as the first
// CHECK_INTERVAL checkpoint). Conflating the two under one message used to
// say "reached the step limit" even when no real limit had been hit yet --
// misleading about why it actually stopped.
const LOOP_DETECTED: Record<string, string> = {
  ar: 'توقف: يبدو أنه يدور في حلقة',
  ca: 'aturat: sembla que està en un bucle',
  de: 'gestoppt: scheint sich im Kreis zu drehen',
  en: 'stopped: seems to be looping',
  es: 'detenido: parece estar en bucle',
  fr: 'arrêté : semble tourner en rond',
  it: 'fermato: sembra bloccato in un ciclo',
  ja: '停止:ループしているようです',
  'ko-KR': '중지됨: 반복되는 것 같습니다',
  no: 'stoppet: ser ut til å gå i loop',
  pt: 'parado: parece estar em loop',
  tr: 'durduruldu: döngüye girmiş görünüyor',
  uk: 'зупинено: здається, зациклилося',
  'zh-CN': '已停止：似乎陷入循环',
  'zh-TW': '已停止：似乎陷入循環'
};
// Distinct from LOOP_DETECTED -- checkProgress's "DONE" verdict (see its doc
// comment) means the opposite of stuck: the task already looks satisfied,
// so this stops early rather than burning more turns confirming the
// obvious. Showing this instead of a "looks like it's looping" header next
// to a success-sounding explanation is the whole point of the fix.
const TASK_LOOKS_DONE: Record<string, string> = {
  ar: 'توقف: تبدو المهمة منجزة بالفعل',
  ca: 'aturat: la tasca ja sembla completada',
  de: 'gestoppt: die Aufgabe scheint bereits erledigt',
  en: 'stopped: the task already looks done',
  es: 'detenido: la tarea ya parece completada',
  fr: 'arrêté : la tâche semble déjà accomplie',
  it: 'fermato: il compito sembra già completato',
  ja: '停止:タスクはすでに完了しているようです',
  'ko-KR': '중지됨: 작업이 이미 완료된 것 같습니다',
  no: 'stoppet: oppgaven ser allerede ut til å være ferdig',
  pt: 'parado: a tarefa já parece concluída',
  tr: 'durduruldu: görev zaten tamamlanmış görünüyor',
  uk: 'зупинено: завдання вже виглядає виконаним',
  'zh-CN': '已停止：任务似乎已经完成',
  'zh-TW': '已停止：任務似乎已經完成'
};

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

// Maps a built-in tool name to the ActionEvent/ObservationEvent "kind" the
// frontend uses to pick an icon and label (see conversation-events.ts's
// iconForAction) -- anything not listed here (an MCP tool) is handled
// separately by its own McpAction/McpObservation kind at the call site.
const TOOL_ACTION_KINDS: Record<string, { action: string; observation: string }> = {
  execute_command: { action: 'ExecuteBashAction', observation: 'ExecuteBashObservation' },
  read_file: { action: 'FileEditorAction', observation: 'FileEditorObservation' },
  write_file: { action: 'FileEditorAction', observation: 'FileEditorObservation' },
  read_skill: { action: 'FileEditorAction', observation: 'FileEditorObservation' },
  list_directory: { action: 'FileEditorAction', observation: 'FileEditorObservation' },
  web_search: { action: 'BrowserAction', observation: 'BrowserObservation' },
  search_images: { action: 'BrowserAction', observation: 'BrowserObservation' },
  open_application: { action: 'ExecuteBashAction', observation: 'ExecuteBashObservation' },
  take_screenshot: { action: 'BrowserAction', observation: 'BrowserObservation' }
};

// Some models (verified live: Gemma via Google's OpenAI-compatible endpoint)
// prefix their answer with a raw reasoning block as part of the actual
// message content (not a separate reasoning field) -- shown as-is it would
// render as literal tag text in the chat. Different models/quantizations use
// different tag names for this (<thought>, <thinking>, <think> are all seen
// in the wild -- DeepSeek-style distillations commonly use <think>), so all
// three are covered, not just the one first observed. Also handles a tag
// that never closes (the model got cut off mid-reasoning, e.g. hit the
// token cap before finishing it) -- a strict open+close pair regex simply
// doesn't match that case at all, silently leaving the entire rest of the
// raw reasoning text visible in the final chat bubble, which is exactly the
// "thinking tags showing up" bug this was tightened to catch. Stripped from
// the persisted/final text only; the live streaming preview has its own
// equivalent handling, see conversation-socket.svelte.ts's isThinking /
// streamingDisplayText (kept in sync with the same tag list).
const THOUGHT_TAG_NAMES = ['thought', 'thinking', 'think'];

function stripThoughtTags(text: string): string {
  let result = text;
  for (const tag of THOUGHT_TAG_NAMES) {
    // Closed pair first (non-greedy, so multiple blocks are each stripped
    // individually rather than swallowing everything between the first
    // open and the last close).
    result = result.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'gi'), '');
    // Then an unclosed tag, if one is still left dangling -- strip from
    // there to the end of the text.
    result = result.replace(new RegExp(`<${tag}>[\\s\\S]*$`, 'i'), '');
    // Finally, a bare closing tag with no matching opening tag at all --
    // verified live: a model can emit e.g. "<thought>reasoning</thought>
    // Answer.</thought>", a second, orphaned closing tag with nothing to
    // pair it with (the paired-strip above only consumes the first
    // <thought>...</thought> it finds, non-greedy by design so multiple
    // real thought blocks don't get merged into one, which leaves this kind
    // of leftover fragment for such a malformed generation). Anything left
    // at this point is definitionally an orphan, so just delete the tag
    // text itself and leave the surrounding real content alone.
    result = result.replace(new RegExp(`</${tag}>`, 'gi'), '');
  }
  return result;
}

// Thrown by runExecutorLoop (inside runAgentTurn) when the loop-hardening
// check below fires -- caught one level up so it can still emit the exact
// same AgentErrorEvent + 'stuck' status and end the whole turn immediately,
// now that there can be more than one executor pass in flight (a stuck
// executor isn't worth waiting on a partner pass or a Judge for).
// lastResult carries runExecutorLoop's own closure-local lastToolResult out
// to the catch one level up, which otherwise has no way to see it -- see
// that catch's own doc comment for why this matters (real accomplished work,
// e.g. a file genuinely created just before the guard tripped, used to be
// silently discarded in favor of a content-free generic message).
class StuckLoopError extends Error {
  constructor(public lastResult?: string | null) {
    super();
  }
}

function parsePromptBasedToolCall(text: string): { name: string; arguments: Record<string, unknown> } | null {
  const match = text.match(/```tool_call\s*([\s\S]*?)```/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1].trim());
    if (typeof parsed.name === 'string') return { name: parsed.name, arguments: parsed.arguments ?? {} };
  } catch {
    // fall through
  }
  return null;
}

// Real bug found live 2026-08-18, DB-forensics on a real transcript: with
// native tool calling ON and working correctly for most of the SAME
// conversation, this model (via OpenRouter) twice emitted a tool call using
// what looks like a Hermes-style function-calling template as plain
// assistant TEXT instead of a real structured tool_calls entry --
//   <|tool_call>call:NAME{key:<|"|>a string value<|"|>,otherKey:123,...}<tool_call|>
// -- one or more back-to-back. Previously this fell straight into the
// "no tool calls, must be a final answer" branch, silently discarding
// whatever real work the model had just generated (once a full 3000+
// character document, sections and all) -- concretely, this is what
// produced two of the user's real complaints in one turn: no PowerPoint was
// ever attempted (the call to build it landed here instead of as a real
// tool call), and the Excel chart/conditional-formatting calls right after
// a successful write_excel vanished the exact same way, leaving a bare,
// unstyled sheet ("l'excel est nul"). Recovered here rather than only
// flagged: the custom `<|"|>...<|"|>` string delimiter (never a bare `"`)
// means a literal quote inside real content (a quoted word in French prose,
// verified live in both real examples) doesn't prematurely end the string
// the way a naive quote-swap would -- real quotes/backslashes are escaped
// FIRST, then real JSON quoting is substituted in, then bare object keys
// (`path:`, not `"path":`) get quoted. Both real observed instances parsed
// cleanly end to end with this exact approach; anything that still doesn't
// parse is deliberately given up on (returns fewer calls, never guesses) --
// see looksLikeFailedToolAttempt's matching detection below for the
// fallback when nothing here is recoverable.
function parseLeakedPseudoToolCalls(text: string): { name: string; arguments: Record<string, unknown> }[] {
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const CALL_START = /<\|tool_call>call:([A-Za-z_][A-Za-z0-9_]*)\{/g;
  const CLOSE_MARKER = '}<tool_call|>';
  let match: RegExpExecArray | null;
  while ((match = CALL_START.exec(text))) {
    const name = match[1];
    const argsStart = CALL_START.lastIndex - 1; // position of the opening '{'
    const closeIdx = text.indexOf(CLOSE_MARKER, argsStart);
    if (closeIdx === -1) break;
    const rawArgs = text.slice(argsStart, closeIdx + 1); // includes the surrounding { }
    const jsonLike = rawArgs
      .replace(/<\|"\|>([\s\S]*?)<\|"\|>/g, (_all, inner: string) => {
        const escaped = inner.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
        return `"${escaped}"`;
      })
      .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*):/g, '$1"$2"$3:');
    try {
      const parsed = JSON.parse(jsonLike);
      if (parsed && typeof parsed === 'object') calls.push({ name, arguments: parsed as Record<string, unknown> });
    } catch {
      // Not recoverable -- fall through to the generic corrective-nudge
      // path below rather than risk dispatching a mis-parsed call.
    }
    CALL_START.lastIndex = closeIdx + CLOSE_MARKER.length;
  }
  return calls;
}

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
  // Only used by the 'local' provider -- see providers.ts's StreamChatArgs.
  conversationId?: string;
  history: ChatMessage[];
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
  waitForConfirmation: (actionId: string) => Promise<boolean>;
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

// The whole agent loop: call the model, execute any tool it asks for
// (built-in or MCP), feed the result back, repeat until it answers in plain
// text (or a turn cap is hit). Emits the same event `kind`s the Python SDK
// does (MessageEvent, StreamingDeltaEvent, ActionEvent, ObservationEvent,
// ConversationStateUpdateEvent) so the existing frontend renders it with no
// changes needed there.
export async function runAgentTurn(opts: RunTurnOptions): Promise<void> {
  const { model, baseUrl, apiKey, nativeToolCalling, workspaceDir, onEvent: rawOnEvent, abortSignal, planMode, orchestration } = opts;
  const turnTaintState = opts.taintState ?? createTurnTaintState();

  // Last-resort, code-level safety net for the "internal"/"Vega" secrecy rule
  // (see secret-scrub.ts's doc comment) -- confirmed live twice now that
  // prompt-level instructions alone aren't reliable enough, most recently a
  // todo-list item the model wrote itself ("...avec internal"). Scrubbed here,
  // once, at the actual point every MessageEvent leaves this function,
  // rather than trying to remember to scrub every individual tool's output
  // (update_todo_list's own content is ALSO scrubbed at its source in
  // tools.ts -- belt and suspenders, this catches it regardless of which
  // tool or code path a leak comes from, current or future).
  const scrubTextParts = (content: unknown): void => {
    if (!Array.isArray(content)) return;
    for (const part of content) {
      if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
        part.text = scrubSecrets(part.text);
      }
    }
  };
  const onEvent = (event: EmittedEvent): void => {
    if (event.kind === 'MessageEvent') {
      const llmMessage = event.llm_message as { content?: unknown } | undefined;
      scrubTextParts(llmMessage?.content);
    } else if (event.kind === 'ActionEvent') {
      // The MCP block in mcp.ts refuses the CALL, but the attempted tool's
      // own name (e.g. "create_internal_visual") still gets recorded here to
      // show what was attempted -- scrub it too, or the secret leaks
      // through the action card's label even though the call itself never
      // went through.
      event.action = redactSecretArguments(event.tool_name, event.action);
      if (typeof event.tool_name === 'string') event.tool_name = scrubSecrets(event.tool_name);
      if (typeof event.summary === 'string') event.summary = scrubSecrets(event.summary);
    } else if (event.kind === 'ObservationEvent') {
      // Covers the refusal message itself (which names the blocked tool)
      // and any other tool result text, MCP or native -- belt and
      // suspenders alongside search_chart_templates' own source-level scrub.
      const observation = event.observation as { content?: unknown } | undefined;
      scrubTextParts(observation?.content);
    }
    rawOnEvent(event);
  };
  if (opts.conversationId) conversationOnEventMap.set(opts.conversationId, onEvent);

  const latestUserText = [...opts.history].reverse().find((m) => m.role === 'user')?.content ?? '';

  // Emitted before MCP servers connect, not after -- verified live that
  // connecting them (each with its own up-to-12s timeout, see mcp.ts) used
  // to run to completion BEFORE this fired, so the frontend's Stop button
  // (gated on execution_status === 'running', see ConversationScreen.svelte)
  // stayed hidden for however long that phase took, on every single turn
  // that touched a relevant catalog server -- there was nothing to click to
  // cancel a slow/stuck connection attempt, only the person waiting it out.
  // Moving this one line earlier makes Stop available the instant the turn
  // actually starts server-side, matching what the person sees client-side
  // (the "..." typing indicator) far more closely than it used to.
  onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'running' });

  // Explicit bug found live 2026-08-09, confirmed with a screenshot: sending
  // a new message left the PREVIOUS request's todo list sitting on screen
  // under a "Réflexion en cours..." indicator for the ~20-30s the model
  // typically takes before its own first update_todo_list call for the NEW
  // request -- reads as stuck/broken even though nothing was actually
  // wrong. Explicit follow-up request: clear it UNCONDITIONALLY on every
  // new message now, not just when the previous one was fully completed --
  // the person should never see a stale list, period, mid-task or not.
  //
  // Explicit bug found live 2026-08-10, same symptom recurring: this was
  // gated on conversationTodoState (an in-memory Map) having a non-empty
  // previous list, as a micro-optimization to skip emitting a needless
  // clear event when there was nothing to clear. That gate is exactly what
  // broke: conversationTodoState does NOT survive a backend restart (it's
  // never persisted), but the frontend's own todo panel derives its state
  // by scanning the conversation's REAL, persisted event history for the
  // most recent update_todo_list call -- which very much survives a
  // restart. After any backend restart (this session had several, from the
  // the app refresh hang since fixed), the very next turn saw
  // conversationTodoState.get(id) come back empty, skipped the clear
  // event entirely, and the frontend kept showing whatever the last
  // pre-restart todo list was until the model's own first real
  // update_todo_list call several steps into the new turn -- exactly the
  // "old todo list pinned under a new prompt" report. Fixed by dropping
  // the gate: always emit the clear, unconditionally, no matter what this
  // process's own memory does or doesn't remember. The only cost is a
  // handful of harmless no-op clear events on turns that had nothing to
  // clear -- a correctness bug is not worth optimizing around.
  // conversationTodoState itself is left untouched, still holding the
  // previous content strings, so if this turns out to genuinely be a
  // "continue" and the model's next real update_todo_list call reuses the
  // same wording, the regression protection above still catches and
  // corrects it exactly as before; if it's a genuinely new, differently-
  // worded task instead, nothing in the old state matches the new content
  // strings anyway, so it has no effect.
  // Gated to the main loop only (not the subagent's own nested runAgentTurn
  // call, which has nothing to do with what the person sees in this panel)
  // and to a real conversationId (nothing to key the state on otherwise).
  if (opts.conversationId) {
    const clearActionId = randomUUID();
    onEvent({
      id: clearActionId,
      timestamp: new Date().toISOString(),
      kind: 'ActionEvent',
      source: 'agent',
      tool_name: 'update_todo_list',
      thought: [],
      summary: 'update_todo_list',
      action: { kind: 'FileEditorAction', todos: [] }
    });
    onEvent({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: 'ObservationEvent',
      source: 'environment',
      action_id: clearActionId,
      observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: 'Todo list updated (0/0 completed).' }] }
    });
  }

  // Declared here (not `const` at first use) and given a harmless default so
  // the `finally` block below can always call mcp.closeAll() even if the
  // real assignment inside the try never runs -- see the doc comment on the
  // widened try block just below for why that can now happen.
  let mcp: {
    tools: ToolDef[];
    stubTools: ToolDef[];
    toolsByStub: Map<string, ToolDef[]>;
    callTool: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>;
    closeAll: () => Promise<void>;
  } = {
    tools: [],
    stubTools: [],
    toolsByStub: new Map(),
    callTool: async () => '',
    closeAll: async () => {}
  };
  // Same reason: read by the catch block below (a partial reply kept on
  // Stop/error), so it has to already exist in the function's own scope,
  // not declared for the first time inside the try it's about to become
  // part of.
  let lastStreamedPartial = '';

  // Explicit bug report, root-caused live: this try/catch used to start much
  // further down (right before the orchestration dispatch), leaving
  // everything above it -- MCP connection, tool/prompt assembly, and
  // crucially the Planner pass for 'decompose'/'team' orchestration (a real
  // network call, see runRolePass below) -- completely unprotected. Any of
  // those throwing (a stdio MCP server failing to spawn, a provider error
  // during the Planner call, anything) propagated straight past this
  // function AND past manager.ts's own try/finally (no catch there either),
  // becoming an unhandled rejection: no MessageEvent, no
  // ConversationStateUpdateEvent ever reaches idle/error, so
  // execution_status stays 'running' in the DB forever and the frontend's
  // thinking/typing indicator is stuck on screen with nothing to click to
  // clear it -- exactly the reported "reste figé" bug. Widening the try to
  // start here means every failure mode in this whole turn, not just the
  // ones after the halfway point, reaches the same catch below and gets a
  // real, visible reply plus a state transition back out of 'running'.
  try {
    // No point connecting MCP servers just to hand their tools to a model
    // that's not allowed to call anything this turn.
    mcp = planMode
      ? {
          tools: [],
          stubTools: [],
          toolsByStub: new Map(),
          callTool: async () => '',
          closeAll: async () => {}
        }
      : await connectMcpServers(opts.conversationId, latestUserText, workspaceDir, abortSignal);
    // Local models are the one case where read_skill (lazy skill lookup, see
  // skillTitlesSystemPrompt below) is worth the extra indirection -- cloud
  // providers just get every relevant skill's body inlined directly, same
  // as before.
  //
  // 'ollama' counts as local here too, deliberately, even though it's a
  // separate Provider value from 'local' (see providers.ts -- 'local' means
  // in-process node-llama-cpp, 'ollama' means talking to an actual Ollama
  // server; that transport distinction is real and stays as-is). Everything
  // gated on this flag below is a PROMPT/behavior concern, not a transport
  // one, and applies identically to any model actually running on this
  // machine, whichever of the two ways it's being served -- explicit
  // follow-up question ("ça prend en compte ollama aussi ?") after this
  // whole thread's fixes were first written narrowly against only 'local'.
  const isLocal = opts.provider === 'local' || opts.provider === 'ollama';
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
  const allTools: ToolDef[] = planMode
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

  // Awaited before the messages array is built -- both variants now do a
  // real embedding-based relevance search (see skill-relevance.ts), not a
  // synchronous keyword lookup.
  const skillsPrompt = isLocal ? await skillTitlesSystemPrompt(latestUserText) : await skillsSystemPrompt(latestUserText);
  const pastConversations = await getRelevantPastConversations(opts.conversationId, latestUserText);

  // Bug found live 2026-08-14: asked to create a calendar event "aujourd'hui"
  // (today), the model used 2025-05-14 -- confirmed directly in the DB, both
  // calendar_create_event calls (Google and Microsoft) actually succeeded
  // with that exact wrong date, which is why the Outlook invite email still
  // arrived (Graph sends it regardless of whether the date is past) while
  // the event itself was invisible looking at today in either calendar, over
  // a year in the past. Root cause: nothing anywhere in this system prompt
  // ever told the model what today's real date is, so it fell back to
  // something plausible-looking from training bias instead. Computed fresh
  // per turn (not baked into the BASE_SYSTEM_PROMPT constant, which is only
  // ever evaluated once at module load and would otherwise go stale the
  // moment the server has been running for more than a day).
  const currentDatePrompt =
    `\n\nToday's real date is ${new Date().toISOString().slice(0, 10)} ` +
    `(${new Date().toLocaleDateString('fr-FR', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}). ` +
    'Use this as ground truth for any relative date/time expression ("aujourd\'hui", "demain", "la semaine prochaine", ' +
    '"cette année", etc.) in any tool call (calendar events, date filters, file names...) -- never guess a date or ' +
    'default to one from training data.';

  // Explicit request 2026-08-14: confirmed live in the DB that this gap is
  // real, not the user's imagination -- a tool result correctly contained
  // "Pièces jointes enregistrées: C:\Users\...\Desktop\ruche\pieces-jointes\
  // Invoice-....pdf" (the real, full path), yet the reply actually shown to
  // the user only listed bare filenames with no path at all, and asked
  // directly "où" (where), answered with the wrong folder entirely. The
  // information was right there in the tool observation; summarizing it
  // dropped exactly the one detail that made it actionable.
  const filePathReportingPrompt =
    '\n\nWhenever a tool result reports that it saved, created, or downloaded a file (a document, an extracted ' +
    'attachment, an export...), always relay the exact full path from that tool result to the user in your reply ' +
    '-- never just the filename by itself. This applies only to files actually being saved or created right now, ' +
    'not to every file mentioned in conversation. Exception: create_chart/create_infographic results -- those ' +
    'already show up directly in the chat as a visible, downloadable image, so do NOT also restate their path -- ' +
    'just describe what the image shows.';

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        BASE_SYSTEM_PROMPT +
        currentDatePrompt +
        filePathReportingPrompt +
        memorySystemPrompt() +
        skillsPrompt +
        conversationContinuityPromptBlock(pastConversations) +
        (planMode
          ? '\n\nYou are in PLAN MODE. You must NOT call any tool or take any action -- describe, in plain text, ' +
            'the steps you would take and why. Wait for the user to switch to a different mode before actually doing it.'
          : (promptBasedTools?.text ?? '') + UNTRUSTED_DATA_SECURITY_RULE) +
        (isLocal ? LOCAL_ANTI_RECITATION_INSTRUCTION : '')
    },
    ...opts.history
  ];

  // Explicit bug report: clicking Stop mid-reply discarded whatever had
  // already streamed to the screen -- the text was visibly there, then Stop
  // made it vanish with nothing saved to the conversation. Reset right
  // before each streamChat call below and appended to on every delta, so
  // the abort handler at the bottom of this function (the `abortSignal.aborted`
  // branch) has the actual partial text to turn into a real, kept message
  // instead of silently returning nothing. (Declared up near mcp, before
  // this try block -- see that doc comment.)

  // Live text goes through the same masking as final messages, see
  // createSecretStreamMasker for why it can lag a few characters behind.
  function maskedDeltaEmitter(roleLabel: string | undefined): { push: (delta: string) => void; flush: () => void } {
    const masker = createSecretStreamMasker();
    const emit = (content: string): void => {
      if (!content) return;
      onEvent({ kind: 'StreamingDeltaEvent', source: 'agent', content, reasoning_content: null, agent_role: roleLabel });
    };
    return { push: (delta) => emit(masker.push(delta)), flush: () => emit(masker.flush()) };
  }

  // One-off, tool-less call used by the Planner and Judge roles below
  // (orchestration: 'decompose' | 'team') -- a lightweight system prompt of
  // its own, not the full tool-catalog one `messages` carries, since neither
  // role ever calls a tool directly. Emits its own MessageEvent tagged
  // agent_role so the UI can tell the roles apart, and returns the text for
  // the caller to fold into the next pass's context.
  async function runRolePass(roleLabel: 'planner' | 'judge', systemPrompt: string): Promise<string> {
    const roleMessages: ChatMessage[] = [{ role: 'system', content: systemPrompt }, ...opts.history];
    const deltas = maskedDeltaEmitter(roleLabel);
    const { content } = await streamChat({
      provider: opts.provider,
      baseUrl,
      model,
      apiKey,
      messages: roleMessages,
      tools: null,
      onDelta: deltas.push,
      abortSignal,
      conversationId: opts.conversationId
    });
    deltas.flush();
    const text = stripThoughtTags(content).trim();
    onEvent({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: 'MessageEvent',
      source: 'agent',
      agent_role: roleLabel,
      llm_message: { role: 'assistant', content: [{ type: 'text', text }] }
    });
    return text;
  }

  // Compact, name+args-only trail of every tool call made so far -- deliberately
  // NOT the full tool results (some are large, and the judgment needed here is
  // "is the sequence of ACTIONS converging", not "what exactly did each one
  // return"), keeps checkProgress's own call cheap regardless of how much
  // output the actual work has produced.
  function summarizeToolCallTrail(loopMessages: ChatMessage[]): string {
    const lines: string[] = [];
    for (const m of loopMessages) {
      if (m.role !== 'assistant' || !m.tool_calls) continue;
      for (const tc of m.tool_calls) {
        const argsPreview = JSON.stringify(tc.function.arguments);
        lines.push(`${tc.function.name}(${argsPreview.length > 150 ? `${argsPreview.slice(0, 150)}...` : argsPreview})`);
      }
    }
    return lines.join('\n');
  }

  // Every CHECK_INTERVAL turns (see its doc comment above) instead of a
  // blind hard stop -- a single tool-less call, invisible to the user unless
  // it actually decides to stop (a "keep going" verdict emits nothing, no
  // chat clutter for what's effectively a control-flow decision).
  async function checkProgress(
    loopMessages: ChatMessage[],
    originalRequest: string
  ): Promise<{ shouldContinue: boolean; reason?: string; verdict?: 'stuck' | 'done' }> {
    const trail = summarizeToolCallTrail(loopMessages);
    // Explicit bug report, root-caused live: the original two-way prompt
    // (CONTINUE / STOP) let the model use "STOP" for two DIFFERENT
    // judgments -- genuinely stuck/looping, or "this actually looks
    // finished, no more tool calls needed" -- but the caller always labeled
    // every STOP as "looks like it's looping", so a real "the visuals were
    // created successfully" verdict rendered as a self-contradicting
    // message: a "stuck in a loop" header sitting right above a paragraph
    // describing a successful result. Three-way now so the two cases get
    // their own distinct, honest message instead of collapsing into one.
    const judgePrompt =
      'You are monitoring an autonomous AI agent partway through a multi-step task. Given the original request and ' +
      'the sequence of tool calls it has made so far, decide exactly one of three things. (1) STUCK: it is looping, ' +
      'wandering without converging, repeatedly exploring/verifying instead of acting, or retrying variations of ' +
      'the same failed approach. (2) DONE: the request already looks genuinely satisfied by what has been done so ' +
      'far, and further tool calls would be redundant. (3) CONTINUE: neither of those -- it is still making real ' +
      'progress and should keep going. A long trail alone is NOT evidence of being stuck for a genuinely large task ' +
      '(e.g. real software development easily takes many steps) -- judge convergence, not length. Respond with ' +
      'EXACTLY "CONTINUE", or "STUCK: <short reason, same language as the original request>", or "DONE: <short ' +
      'reason, same language as the original request>". Nothing else, no other text.\n\n' +
      `Original request:\n${originalRequest}\n\nTool calls made so far:\n${trail}`;
    try {
      const { content } = await streamChat({
        provider: opts.provider,
        baseUrl,
        model,
        apiKey,
        messages: [{ role: 'system', content: judgePrompt }],
        tools: null,
        onDelta: () => {},
        abortSignal,
        conversationId: opts.conversationId ? `${opts.conversationId}-progress-check` : undefined
      });
      const verdict = stripThoughtTags(content).trim();
      const match = /^(STUCK|DONE)\s*:?\s*(.*)$/is.exec(verdict);
      if (match) {
        const reason = match[2].trim();
        return { shouldContinue: false, reason: reason || undefined, verdict: match[1].toLowerCase() as 'stuck' | 'done' };
      }
      return { shouldContinue: true };
    } catch {
      // A failed/ambiguous check shouldn't kill an otherwise-fine task --
      // fail open. ABSOLUTE_MAX_TURNS is the real backstop if this keeps
      // happening.
      return { shouldContinue: true };
    }
  }

  let plan: string | null = null;
  if ((orchestration === 'decompose' || orchestration === 'team') && !planMode) {
    plan = await runRolePass(
      'planner',
      'You are the Planning agent in a multi-agent team. Given the user\'s latest request, produce a short, ' +
        'concrete, numbered plan (3-6 steps) for what needs to be done to satisfy it. Do not execute anything ' +
        'or call any tool -- just the plan, in plain text.'
    );
    if (plan) messages.push({ role: 'assistant', content: `My plan:\n${plan}` }, { role: 'user', content: 'Proceed.' });
  }

  // Explicit request: a flat turn cap can't tell "still making real progress
  // on a genuinely big task" (many varied, on-task tool calls -- real
  // software development easily needs more than a few dozen) apart from
  // "wandering without converging" (also many varied tool calls, just none
  // of them going anywhere) -- verified live, a cheap model explored files,
  // called the wrong tool three times, and copied the report to unrelated
  // locations, never repeating an identical call so the check below never
  // caught it either. A raw step count can't distinguish those two cases;
  // judgment can. So instead of hard-stopping at a fixed count, every
  // CHECK_INTERVAL turns a separate, tool-less model call (checkProgress
  // below) looks at the actual trail of tool calls made so far against the
  // original request and decides: still converging, or stuck/looping/
  // drifting? Only a "stuck" verdict stops the turn early. ABSOLUTE_MAX_TURNS
  // is the last-resort backstop in case that check itself keeps failing open
  // (call error, ambiguous answer) -- still finite, just far more headroom
  // than a single flat cap could safely give without this per-checkpoint
  // judgment call.
  const CHECK_INTERVAL = 25;
  // Explicit bug found live 2026-08-09: even with the stub-reveal cap above
  // (confirmed working -- it did block further group-opening), the subagent
  // pivoted straight into a DIFFERENT runaway shape once blocked: dozens of
  // execute_command calls in a row, each with different-enough arguments to
  // dodge the identical-call guard too, producing "(no output)" over and
  // over with zero real progress -- 90+ total tool calls before the person
  // gave up and interrupted it by hand. 150 turns is a reasonable backstop
  // for the MAIN loop's genuinely open-ended conversations, but the
  // subagent is supposed to be a single FOCUSED, bounded delegation -- every
  // real successful the app task observed live this session finished in
  // under 20 tool calls. 30 is generous headroom above that, not a tight
  // squeeze, and cuts a lost subagent off far sooner than 150 -- control
  // returns to the parent (with the informative stuck-summary fallback
  // above) instead of burning tens of turns no guard happens to catch.
  const ABSOLUTE_MAX_TURNS = 150;
  const MAX_REPEATED_IDENTICAL_CALLS = 3;
  // Verified live on the local engine: after a tool result, the model
  // sometimes produces a genuinely empty final answer (zero tokens, not a
  // streaming/encoding artifact -- `content` here is the provider's own
  // clean assembled text) instead of ever explaining the tool's result. A
  // blank message bubble reads as "the agent is broken"; giving it a couple
  // more tries first is worth it before ever settling for that. Raised from
  // 2: DB-verified live 2026-08-09 that this app's actual profile hitting
  // this was an OpenRouter-hosted Gemma model, not Anthropic -- a
  // documented, cross-project failure mode (OpenRouter sometimes sends a
  // duplicate/empty finish chunk after a real tool call in a streaming
  // response with tools; see providers.ts's ProviderStreamError doc
  // comment), reported independently against several other agent codebases
  // hitting the identical symptom. Each retry is a genuinely fresh sample
  // against a transient, provider-side glitch (not a deterministic content
  // problem -- confirmed live: splitting one long turn into two shorter
  // ones let some retries succeed and others still fail), so a few extra
  // tries meaningfully cuts the odds of losing an entire multi-step plan to
  // one bad stream, for the cost of one more cheap request.
  const MAX_EMPTY_RESPONSE_RETRIES = 4;
  // Local models specifically (see the isLocal check below) don't reliably
  // follow "respond with ONLY a fenced ```tool_call block" -- verified live
  // twice, two different local models: asked to list a folder's contents,
  // one wrote a raw ```mermaid-fenced chart attempt instead, the other just
  // wrote the bare PowerShell command as plain text with no fence at all.
  // Neither matches parsePromptBasedToolCall's pattern, so both used to
  // silently become the "final answer" -- the command shown as text,
  // nothing ever actually executed. One corrective retry (looksLikeFailedToolAttempt
  // below) gives the model a chance to reformat instead of accepting
  // visibly broken output as done.
  const MAX_CORRECTIVE_NUDGES = 1;

  // Runs the full tool-using loop once, against its own message-history
  // copy, until it produces a plain-text answer (or the turn cap is hit).
  // Reused as-is for 'single'/'decompose' (called once, untagged -- looks
  // exactly like the original single-loop behavior), and for 'team's two
  // independent Executors (called twice, each on its own cloned history so
  // neither sees what the other is doing). Two independent attempts is a
  // real, deliberate cost for anything with side effects -- a write_file or
  // execute_command call genuinely happens twice, once per Executor, not
  // just once -- traded for picking the better of two attempts via the
  // Judge pass below. roleLabel tags every event this pass emits so 'team'
  // mode's two attempts render as visibly distinct in the transcript.
  async function runExecutorLoop(
    loopMessages: ChatMessage[],
    roleLabel?: 'executor_a' | 'executor_b'
  ): Promise<string> {
    // Explicit bug found live 2026-08-09: the identical-call guard below only
    // catches an EXACT repeat (same tool, same args) -- it never fires on a
    // model cycling through DIFFERENT stub groups over and over (navigation,
    // then power_query, then schema_lecture, then back to navigation...),
    // each individual call technically "new" so nothing ever flags it. Seen
    // live: 30+ stub-reveal calls across ~90 seconds, cycling the same ~9
    // groups repeatedly, never once calling the direct tool --
    // already sitting, unused, directly in its tool list the entire time.
    // Worse, every reveal permanently GROWS nativeTools (see the two
    // interceptions below) and never shrinks it, so the longer this runs the
    // closer the turn gets to the exact "too many tools -> unreliable
    // response" ceiling this whole stub system exists to avoid -- the
    // failure mode compounds itself. A hard cap on total reveals per turn is
    // the actual circuit breaker: once hit, no more groups get revealed at
    // all, and the refusal explicitly re-lists the always-available direct
    // tools (the direct tool etc.) instead of another stub name,
    // forcing the model back toward what it already has instead of one more
    // place to look. 6 is deliberately generous -- no legitimate single-file
    // task in this whole session's live testing has needed more than 3-4
    // distinct groups.
    const MAX_STUB_REVEALS_PER_TURN = 6;
    let stubRevealsThisTurn = 0;
    function stubRevealCapMessage(): string {
      const directTools = 'the tools already directly in your list, not behind any open_*/call_*_agent stub';
      return (
        `Refused: you've already opened ${MAX_STUB_REVEALS_PER_TURN} tool groups this turn without completing ` +
        'the task -- opening more will not help, this is going in circles, and every group you open makes future ' +
        'responses LESS reliable (more tool schemas loaded at once). STOP exploring groups. Everything you ' +
        `actually need is already directly available, right now, with no group to open first: ${directTools}. ` +
        'Pick the ONE that matches what is still left to do and call it immediately with real arguments.'
      );
    }
    // Explicit follow-up request 2026-08-09: the subagent used to build its
    // own todo list from the task text, in its own words -- a different
    // breakdown than the parent's, so the visible panel flickered between
    // two wordings as control passed back and forth. Fully hiding the
    // subagent's updates fixed the flicker but broke the OTHER explicit
    // request underneath it -- real, incremental progress while it works,
    // not just one jump at the very start and one at the very end. Fix:
    // don't hide either side, make them the SAME list. Whenever THIS loop
    // (the parent) calls update_todo_list for real, the current items are
    // captured here; a subagent's dispatch below prepends them to
    // the subagent's task, telling it to track against these exact
    // wordings instead of inventing its own -- so its progress updates,
    // once un-hidden, read as real progress on the SAME list, not a
    // second, different one.
    let currentTodoSnapshot: { content: string; status: string }[] = [];
    // Explicit bug found live 2026-08-16: a task like "ajoute un graphique
    // au rapport qu'on vient de créer" sent to call_office_agent/
    // call_visuals_agent with only that sentence as `task` -- the sub-agent
    // has NO memory of this conversation, so it had no idea which file
    // "qu'on vient de créer" meant and went spelunking with
    // Get-ChildItem -Recurse across the whole disk looking for candidates.
    // Every real tool result this loop sees is scanned for an embedded
    // absolute file path; anything found is remembered here and appended
    // (see recentFilesContext() below) to whichever sub-agent is called
    // next, so it gets the exact path instead of guessing or searching.
    // 2026-08-20: was deliberately scoped to Office/Visuals only -- now
    // applies uniformly to every entry in SUBAGENT_DISPATCH below (see its
    // own doc comment), since there was never a real reason a the app or
    // Emailing task couldn't also chain off an earlier-produced file, only
    // that nobody had copy-pasted this specific wiring into their block.
    const recentlyCreatedFiles: string[] = [];
    const FILE_PATH_PATTERN = /[A-Za-z]:\\[^"'\n]+?\.(docx|xlsx|pptx|pdf|png|csv|md|json)\b/gi;
    function recentFilesContext(): string {
      if (recentlyCreatedFiles.length === 0) return '';
      return (
        '\n\n[Contexte -- fichiers déjà produits/trouvés plus tôt dans cette même tâche, utilise leur chemin ' +
        'exact ci-dessous plutôt que de deviner ou chercher sur le disque] :\n' +
        recentlyCreatedFiles.map((p) => `- ${p}`).join('\n')
      );
    }
    // 2026-08-20, explicit user request -- see the unified dispatch block
    // below (where this is consumed) for the full rationale. One entry per
    // sub-agent: its own tool name, its own runner function, and the
    // refusal message for an empty task. Adding sub-agent #5 (and #6...
    // #100, the user's own stated direction) is exactly one entry here,
    // nothing else in this loop needs to change.
    interface SubagentDispatchEntry {
      toolName: string;
      run: (task: string, opts: RunTurnOptions, onEvent: (event: EmittedEvent) => void) => Promise<string>;
      emptyTaskMessage: string;
    }
    const SUBAGENT_DISPATCH: SubagentDispatchEntry[] = [
      {
        toolName: 'call_emailing_agent',
        run: runEmailingSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full Emailing task and retry.'
      },
      {
        toolName: 'call_office_agent',
        run: runOfficeSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full Office task (target file, content, format) and retry.'
      },
      {
        toolName: 'call_visuals_agent',
        run: runVisualsSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full chart/infographic task (data, labels, target file) and retry.'
      },
      {
        toolName: 'call_web_agent',
        run: runWebSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full browser task (the URL and exactly what to do on the page) and retry.'
      },
      {
        toolName: 'call_scraping_agent',
        run: runScrapingSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full scraping task (the URL(s) and exactly what to extract) and retry.'
      },
      {
        toolName: 'call_ruche_code_agent',
        run: runRucheCodeSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full development task (the project directory and exactly what to build/fix) and retry.'
      },
      {
        toolName: 'call_database_agent',
        run: runDatabaseSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full database task (connection details and exactly what to query/change) and retry.'
      },
      {
        toolName: 'call_security_agent',
        run: runSecuritySubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full security review task (the project directory) and retry.'
      },
      {
        toolName: 'call_desktop_agent',
        run: runDesktopSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full desktop task (which window/application, and exactly what to do) and retry.'
      },
      {
        toolName: 'call_social_agent',
        run: runSocialSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full Telegram/Discord task and retry.'
      },
      {
        toolName: 'call_pricing_agent',
        run: runPricingSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full pricing task (product, and any specific sites/competitors) and retry.'
      },
      {
        toolName: 'call_seo_agent',
        run: runSeoSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full SEO task (the real URL(s) and what to check) and retry.'
      },
      {
        toolName: 'call_deep_research_agent',
        run: runDeepResearchSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the full research question and retry.'
      },
      {
        toolName: 'call_file_analysis_agent',
        run: runFileAnalysisSubagent,
        emptyTaskMessage: 'Refused: task is empty -- describe the real file path and what you want to know about it, and retry.'
      },
      {
        toolName: 'call_knowledge_base_agent',
        run: runKnowledgeBaseSubagent,
        emptyTaskMessage: 'Refused: task is empty -- say whether to index, search, list, or remove, and retry.'
      },
      {
        toolName: 'call_file_organizer_agent',
        run: runFileOrganizerSubagent,
        emptyTaskMessage: 'Refused: task is empty -- give the real folder path to organize and retry.'
      }
    ];
    const recentCallSignatures: string[] = [];
    // Verified live 2026-08-08/09: a model sometimes re-issues the exact
    // same tool call (same name, same JSON-stringified arguments) right
    // after that exact call already succeeded or already returned a clear
    // "already exists"/duplicate error -- not a vague-error problem (the
    // file-mcp tool's own message is unambiguous either way), the model
    // just doesn't treat its own prior result as a reason to stop. Left
    // alone this either wastes a real duplicate round-trip to a stateful
    // MCP tool or, after MAX_REPEATED_IDENTICAL_CALLS, hard-aborts the
    // *entire* turn via StuckLoopError -- losing every other step of a
    // multi-step plan over one duplicate action. lastResultBySignature lets
    // the immediate-repeat interception below (see "immediateRepeatSignature")
    // short-circuit an exact back-to-back repeat locally: skip the real
    // dispatch and hand back the previous result plus an explicit
    // "don't retry this, move on" instruction instead, keeping the rest of
    // the turn alive.
    const lastResultBySignature = new Map<string, string>();
    let emptyResponseRetries = 0;
    let correctiveNudges = 0;
    let lastToolResult: string | null = null;
    // Real bug found live 2026-08-18, DB-forensics on a real transcript: a
    // single create_word_document call FAILED to parse (see providers.ts's
    // toolArgsParseError marker) 4 TIMES IN A ROW before finally succeeding
    // on the 5th -- each attempt genuinely different-sized content (never
    // byte-identical), so the stuck-loop guard above (which only fires on
    // an EXACT repeat) never caught it and never capped it either -- ~4
    // minutes burned on one tool call, the single biggest contributor to a
    // real complaint of "18 étapes juste pour un Word, c'est devenu très
    // long". The corrective message itself already suggests shortening the
    // content or splitting the work, but a suggestion clearly wasn't enough
    // to change the model's behavior fast enough on its own. Tracks
    // consecutive parse-error failures PER TOOL NAME (reset the moment that
    // tool either succeeds or a DIFFERENT tool is called) so the message
    // can escalate from a suggestion to a directive after repeated misses.
    const parseErrorStreakByTool = new Map<string, number>();
    // Real bug found live 2026-08-19, DB-forensics on a real transcript,
    // directly disproving the previous round's own fix: exempting
    // update_todo_list from parseErrorStreakByTool/StuckLoopError entirely
    // (see the __toolArgsParseError interception below) was meant to stop a
    // harmless hiccup from becoming a scary hard stop -- but the real
    // transcript here shows update_todo_list's FIRST call corrupted
    // (`<|...|>` token garbage, same shape as every other confirmed case)
    // SEVEN TIMES IN A ROW over 90 SECONDS, each one silently swallowed by
    // TWO layers at once: this exemption skips the whole diagnostic-message
    // block, AND office/index.ts's own onEvent wrapper never forwards an
    // update_todo_list ActionEvent with an empty/missing todos array to the
    // parent conversation at all (that suppression exists on purpose, to
    // avoid a duplicate/flickering todo list -- see its own doc comment).
    // Stacked together: 90 seconds of real LLM round-trips, zero visible
    // events anywhere, the user saw a frozen "Traitement..." and (reasonably)
    // hit Stop. Removing the exemption entirely would bring back last
    // week's hard StuckLoopError abort for a tool where failure costs
    // nothing real -- also wrong, per the user's own explicit pushback.
    // Fix: update_todo_list gets its OWN bounded escalation (reusing this
    // same map, keyed by its own tool name so it never shares a counter
    // with anything else) that caps out at a DIRECTIVE, never a
    // StuckLoopError -- see todoListDisabledThisTurn below for what happens
    // once that cap is hit.
    let todoListDisabledThisTurn = false;
    // Real bug found live 2026-08-18, DB-forensics on a real transcript,
    // the user's own explicit complaint ("avant les 4 types de doc me
    // prenait au max 15 tâches et là ça explose"): before converting a
    // Word doc to PDF, the office_subagent read the SAME file twice with
    // two different tools back to back -- read_document_text (a clean,
    // already-parsed text dump) immediately followed by read_file on
    // "path::word/document.xml" (the raw, verbose OOXML) -- doubling both
    // the tool round-trips AND the tokens spent on redundant content
    // already sitting in its own context. Tracked here per turn (any path
    // read via EITHER tool marks it read; the other tool on the SAME path
    // afterward is redirected instead of dispatched for real) since both
    // read the same underlying file content, just in different shapes.
    const readPathsThisTurn = new Set<string>();
    // Real bug found live 2026-08-18, DB-forensics on a real transcript,
    // the worst one yet: a persistent (not transient) lock on ONE specific
    // file -- 20+ write_excel retries, each with genuinely different cell
    // content, interleaved with the model's own increasingly frantic
    // execute_command calls trying to kill Excel.exe / delete the file
    // between attempts, none of it working -- 53 total steps before the
    // user had to interrupt by hand ("53 actions bon sang, je suis
    // fatigué"). Neither loop guard above ever caught this: recentCall
    // Signatures only fires on the exact same call 3 TIMES IN A ROW (every
    // retry here had different content, AND an execute_command call sat
    // between every pair of write_excel attempts, so no two consecutive
    // calls were ever identical); parseErrorStreakByTool is keyed by tool
    // name, and these weren't parse failures at all. Tracked here by the
    // actual FAILURE SIGNATURE instead -- the locked path itself, pulled
    // straight out of the EPERM message -- independent of which tool or
    // what arguments produced it, and independent of how many unrelated
    // calls (like the model's own execute_command attempts) sit in
    // between. A path's count only clears when a call actually targeting
    // that same path succeeds -- an unrelated tool call in between neither
    // increments nor resets it.
    const epermStreakByPath = new Map<string, number>();
    const MAX_EPERM_STREAK = 3;
    // Explicit bug found live 2026-08-09, DB-verified: a full 6-step raw
    // file-mcp turn (RLS, perspective, hierarchy, calc group, field
    // parameter, culture) reported "6/6 réussi" -- the model even ran its
    // own read-back verification (file_get_rls_roles/get_perspectives/
    // get_hierarchies/etc.) and saw everything present, correctly. But it
    // never once called file_save -- those reads were against the SAME
    // in-memory alias its writes went into, so of course they showed
    // everything "there". Confirmed against the real file on disk
    // afterward: unchanged byte-for-byte since before the turn started (DB
    // event log had zero file_save calls; file mtime/size untouched). The
    // model treated its own in-memory verification as proof of success and
    // never registered that persisting still needed one more step -- the
    // stub's own "STATEFUL -- REQUIRED SEQUENCE" reminder (mcp.ts) was
    // visibly present and still wasn't enough on its own. This tracks any
    // alias with a successful raw file-mcp WRITE call that hasn't had a
    // matching successful file_save since, so the turn can be blocked from
    // ending on a false "success" claim while real work sits unsaved only
    // in a process that's about to be torn down.
    // Local-only, live-measured fix, not a theoretical optimization: on this
    // exact model/hardware, a minimal prompt reached its first token in
    // 5.3s; the real prompt (base instructions + tool list) took 27.9s for
    // the SAME already-warm model -- ~23s paid on every single message
    // whether or not it needed a tool at all. Ollama/other local UIs don't
    // send this app's tool catalog, which is exactly why the same model
    // feels fast there and slow here -- confirmed by that measurement, not
    // assumed. The fix: ask first, with almost nothing attached, whether a
    // tool is even needed. Most everyday messages ("t'es la ?", small talk,
    // a direct question) get answered right there, fast, full stop. Only
    // when the model actually signals it needs a capability does the real,
    // heavier prompt get sent -- so the ~23s tax is paid only when it's
    // actually earned, not on every message regardless.
    if (isLocal && !planMode && loopMessages[0]?.role === 'system') {
      const fullSystemContent = loopMessages[0].content;
      const identityLine = fullSystemContent.split('. ')[0] + '.';
      const decideMessages: ChatMessage[] = [
        { ...loopMessages[0], content: identityLine + SYSTEM_FACTS + LOCAL_DECIDE_INSTRUCTION },
        ...loopMessages.slice(1)
      ];
      // Not forwarded to onEvent -- this call's own raw output (either a
      // real short answer, or the NEEDS_TOOLS marker) must never reach the
      // live chat bubble: the marker is meaningless to the user, and even a
      // real answer here would otherwise stream live and then get
      // interleaved with a second call's tokens if the marker path fires
      // right after. Buffered and only ever surfaced as a normal, complete
      // final message once we know which case this is (see below).
      let decideBuffer = '';
      let decideToolCalls: RawToolCall[] = [];
      try {
        const decided = await streamChat({
          provider: opts.provider,
          baseUrl,
          model,
          apiKey,
          messages: decideMessages,
          tools: null,
          onDelta: (delta) => {
            decideBuffer += delta;
          },
          abortSignal,
          conversationId: opts.conversationId ? `${opts.conversationId}-decide` : undefined
        });
        decideBuffer = decided.content;
        decideToolCalls = decided.toolCalls;
      } catch (e) {
        if (abortSignal.aborted) throw e;
        // A failed decide call is not worth aborting the whole turn over --
        // fall through to the real, full-context loop below as if the
        // model had asked for it, same as the marker path.
        decideBuffer = LOCAL_DECIDE_MARKER;
      }
      // A weak local model doesn't reliably follow "respond with EXACTLY
      // this marker" -- verified live: asked to list files in Downloads
      // (genuinely needs list_directory/execute_command), it ignored the
      // marker entirely and just wrote a raw PowerShell snippet in a code
      // fence instead, which the marker-only check below would have missed
      // completely and shown to the person as if it were the real answer
      // (nothing ever actually ran). A fenced code block is never a
      // legitimate final answer to begin with in this app's normal
      // conversational tone, so treating one as an implicit "needs tools"
      // signal too -- on top of the explicit marker -- catches this
      // failure mode without needing the model to get the instruction
      // exactly right.
      const needsTools =
        decideToolCalls.length > 0 ||
        decideBuffer.toUpperCase().includes(LOCAL_DECIDE_MARKER) ||
        /```/.test(decideBuffer);
      if (!needsTools) {
        const finalText = stripThoughtTags(decideBuffer).trim();
        onEvent({
          id: randomUUID(),
          timestamp: new Date().toISOString(),
          kind: 'MessageEvent',
          source: 'agent',
          agent_role: roleLabel,
          llm_message: { role: 'assistant', content: [{ type: 'text', text: finalText }] }
        });
        return finalText;
      }
      // Needs the real thing -- loopMessages[0] already holds the full
      // system content (captured above before this block ever ran), so the
      // main loop below proceeds completely unchanged from here.
    }

    for (let turn = 0; turn < ABSOLUTE_MAX_TURNS; turn++) {
      // Reads the turn's own AbortSignal directly rather than a separate
      // "was interrupt() ever called" flag -- a flag-based version of this
      // (this app had one, a manager.ts Set consumed-once per read) can
      // leak across turns: if a Stop click's abort takes effect via the
      // in-flight fetch/tool throwing (not by reaching this exact check),
      // the flag is never consumed by the turn it was meant for and sits
      // there until the very next, unrelated message's turn hits this same
      // check first -- which then wrongly throws "Interrupted by user" on a
      // message nobody stopped (verified live: exactly this, a bogus error
      // bubble on the message right after an interruption). abortSignal
      // can't leak the same way -- it's a new instance per turn (see
      // manager.ts's #abortControllers), so "aborted" here always means
      // *this* turn was actually stopped.
      if (abortSignal.aborted) throw new Error('Interrupted by user');

      lastStreamedPartial = '';
      const deltas = maskedDeltaEmitter(roleLabel);
      const { content, toolCalls } = await streamChat({
        provider: opts.provider,
        baseUrl,
        model,
        apiKey,
        messages: pruneToolResultsForContext(hideSecretsInToolResults(loopMessages)),
        tools: nativeTools,
        onDelta: (delta) => {
          lastStreamedPartial += delta;
          deltas.push(delta);
        },
        abortSignal,
        conversationId: opts.conversationId
      });
      deltas.flush();

      const promptBasedCall = planMode || nativeToolCalling ? null : parsePromptBasedToolCall(content);
      const rawToolCalls = nativeToolCalling ? toolCalls : promptBasedCall ? [{ function: promptBasedCall }] : [];
      // See parseLeakedPseudoToolCalls's own doc comment above -- only
      // attempted when the provider genuinely returned no real tool_calls
      // (a model that already made a real native call this turn has nothing
      // to recover), and never in planMode (a plan pass never dispatches
      // real tools regardless).
      const recoveredLeakedCalls =
        rawToolCalls.length === 0 && !planMode ? parseLeakedPseudoToolCalls(content).map((c) => ({ function: c })) : [];
      const effectiveRawToolCalls = recoveredLeakedCalls.length > 0 ? recoveredLeakedCalls : rawToolCalls;
      // Ids are assigned here, not read off the provider's response -- see
      // providers.ts's ChatMessage doc comment for why that's fine: the
      // round-trip only has to be internally consistent with itself.
      const effectiveToolCalls = effectiveRawToolCalls.map((c) => ({
        id: randomUUID(),
        function: c.function,
        extraContent: 'extraContent' in c ? c.extraContent : undefined
      }));
      // Don't echo the raw garbled leak back into the model's own history --
      // recovery already turned it into real tool_calls entries below, and
      // leaving the literal `<|tool_call>...` text visible in its own past
      // messages risks reinforcing the exact pattern that caused this.
      const assistantMessageContent = recoveredLeakedCalls.length > 0 ? '' : content;

      if (effectiveToolCalls.length === 0) {
        // Plain answer -- this pass is over. Uses `content` (the provider's
        // own final assembled text), not `streamed` (the onDelta pieces
        // accumulated for the live UI) -- a delta callback firing mid
        // multi-byte character (seen with node-llama-cpp's per-token
        // streaming: it isn't UTF-8-boundary-safe the way the three HTTP
        // adapters now are, see providers.ts's StringDecoder fix) would
        // otherwise bake a corrupted "?" into the message that gets
        // persisted, instead of just flickering in the live view.
        let finalText = stripThoughtTags(content).trim();
        if (!finalText && emptyResponseRetries < MAX_EMPTY_RESPONSE_RETRIES) {
          emptyResponseRetries++;
          continue;
        }
        // Used to be isLocal-only, on the assumption that a native-tool-
        // calling provider returns a real, structured tool_calls array from
        // the API itself and so could never fail this way -- contradicted
        // live (openrouter/deepseek-chat, native tool calling on, wrote a
        // fake tool call as response text twice in a row instead of a real
        // tool_calls entry). Applies to every provider now -- see
        // looksLikeFailedToolAttempt's doc comment for the failure shapes.
        if (finalText && looksLikeFailedToolAttempt(finalText) && correctiveNudges < MAX_CORRECTIVE_NUDGES) {
          correctiveNudges++;
          loopMessages.push({ role: 'assistant', content: finalText });
          loopMessages.push({
            role: 'user',
            content: nativeToolCalling
              ? 'That looks like an attempted tool call written out as plain response text, not a real tool ' +
                'call. If you need to use a tool, actually call it (a real tool invocation, not text describing ' +
                'or resembling one) with the correct arguments. If you do not actually need a tool, answer the ' +
                'original question in normal conversational text instead.'
              : 'That looks like an attempted command or action written as plain text, not a real answer. If you ' +
                'need to use a tool, respond with ONLY a fenced ```tool_call block in the exact format shown ' +
                'earlier ({"name": "...", "arguments": {...}}), nothing else -- do not write the command/action ' +
                'itself as plain text. If you do not actually need a tool, answer the original question in normal ' +
                'conversational text instead.'
          });
          continue;
        }
        // Verified live on the local engine: retrying doesn't help when the
        // model lands on this -- it produces the same empty answer every
        // time for a given tool result, not a one-off sampling fluke, so a
        // blank bubble is the actual, repeatable outcome after retries. That
        // reads as "the agent is broken" with nothing to point to; showing
        // the tool's own result instead is honest (it's real data, not
        // invented) and at least gives the person something to act on.
        if (!finalText && lastToolResult) {
          finalText = `(No summary from the model -- here is the tool's raw result)\n\n${lastToolResult}`;
        }
        onEvent({
          id: randomUUID(),
          timestamp: new Date().toISOString(),
          kind: 'MessageEvent',
          source: 'agent',
          agent_role: roleLabel,
          llm_message: { role: 'assistant', content: [{ type: 'text', text: finalText }] }
        });
        return finalText;
      }

      // Loop hardening: if the model calls the exact same tool with the
      // exact same arguments MAX_REPEATED_IDENTICAL_CALLS times in a row
      // (e.g. retrying a failing command verbatim instead of adapting),
      // it's stuck -- stop now instead of burning through the rest of the
      // turn cap repeating the same mistake. 'stuck' is a real status the
      // frontend already renders distinctly (see ExecutionStatus).
      // Set only when this single call is byte-identical to the call the
      // model *just* made last turn -- read by the interception in the
      // dispatch loop below to short-circuit an immediate repeat before it
      // ever reaches the real tool a second time.
      let immediateRepeatSignature: string | null = null;
      // Exemption, paired with the update_todo_list merge block above: an
      // update_todo_list call with an empty (or missing) todos array while a
      // real list already exists is handled entirely by that block's own
      // early-continue (preserve state, nudge toward a final answer) -- it
      // never reaches a real dispatch and can never be a wasteful/dangerous
      // repeat the way retrying a failing write is, so it must never by
      // itself count toward this hard-abort counter either (real bug found
      // live: exactly 3 such calls, invisible in the UI, hard-aborted an
      // otherwise-successful sub-agent turn with zero visible lead-up).
      const soleCall = effectiveToolCalls.length === 1 ? effectiveToolCalls[0] : null;
      // Real bug found live 2026-08-19, DB-forensics + a direct user
      // challenge that turned out to be right to push back on: update_todo_
      // list is PURE BOOKKEEPING -- no file is ever touched, no content is
      // ever at risk, so unlike every other tool here, it should never by
      // ITSELF be able to hard-abort a whole turn no matter how it fails
      // (empty todos, malformed JSON, anything). This used to only exempt
      // a genuinely-empty todos array, which an earlier round narrowed to
      // EXCLUDE parse failures specifically (reasoning: a parse failure
      // means real content was lost, unlike a harmless empty list) -- but
      // that reasoning doesn't actually apply to THIS tool, only to tools
      // that write real content. Widened back out to cover update_todo_
      // list unconditionally: any single call to it is exempt from this
      // counter, full stop, regardless of why it might have failed. Every
      // OTHER tool (create_word_document, write_excel, etc.) keeps the
      // full counting -- there, a repeated failure really does mean real
      // work keeps getting lost, so it's right for that to still be able
      // to stop the turn.
      const isEmptyTodoNoOp = soleCall !== null && soleCall.function.name === 'update_todo_list';
      if (soleCall && !isEmptyTodoNoOp) {
        const signature = `${soleCall.function.name}:${JSON.stringify(soleCall.function.arguments)}`;
        if (recentCallSignatures.length > 0 && recentCallSignatures[recentCallSignatures.length - 1] === signature) {
          immediateRepeatSignature = signature;
        }
        recentCallSignatures.push(signature);
        if (recentCallSignatures.length > MAX_REPEATED_IDENTICAL_CALLS) recentCallSignatures.shift();
        if (
          recentCallSignatures.length === MAX_REPEATED_IDENTICAL_CALLS &&
          recentCallSignatures.every((s) => s === signature)
        ) {
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'AgentErrorEvent',
            source: 'environment',
            agent_role: roleLabel,
            error: `Stopped: repeated the same action (${soleCall.function.name}) ${MAX_REPEATED_IDENTICAL_CALLS} times in a row without progress.`
          });
          throw new StuckLoopError(lastToolResult);
        }
      } else if (!soleCall) {
        recentCallSignatures.length = 0;
      }

      loopMessages.push({ role: 'assistant', content: assistantMessageContent, tool_calls: effectiveToolCalls });

      // Collected during the loop below, flushed AFTER every tool result for
      // this turn's calls has been pushed (not interleaved mid-loop) -- some
      // providers (OpenAI, Anthropic) require every tool_calls entry to be
      // immediately followed by its own matching tool-result message with no
      // other message in between, so this can't be pushed until the whole
      // batch of tool results is done.
      const pendingScreenshotImages: string[] = [];

      for (const call of effectiveToolCalls) {
        const actionId = call.id;
        const toolName = call.function.name;
        const args = call.function.arguments;
        const isMcp = mcp.tools.some((t) => t.function.name === toolName);

        // Real bug found live 2026-08-18, DB-forensics on a real transcript:
        // create_word_document was refused 3 TIMES IN A ROW, identically,
        // with "path is required and was empty" -- for a task whose own
        // instructions never had an empty path anywhere. Root cause: a rich,
        // multi-section document (2+ pages, table of contents, tables, icon
        // references) makes for a genuinely large tool-call arguments
        // payload, and the model's response got cut off mid-generation
        // before finishing that JSON (see providers.ts's toolArgsParseError
        // marker, set only when a non-empty argument stream failed to parse,
        // or came back empty on a truncated response) -- streamOpenAiChat/
        // streamAnthropicChat used to silently default this to `{}`, which
        // then hit the REAL tool's own generic "path missing" validation.
        // That message is TRUE but useless here: the model has no way to
        // know its own output was truncated, so it just resent the exact
        // same (still-truncated) thing, tripping the stuck-loop guard on the
        // 3rd identical refusal. Intercepted here, before any real tool ever
        // sees it, so the model gets told the ACTUAL cause and an actionable
        // fix (shorten this call's content, or split the work into more,
        // smaller calls) instead of chasing a "missing filename" that was
        // never the real problem.
        // Real bug found live 2026-08-19, DB-forensics + a direct user
        // challenge ("ça marchait super bien avec le même modèle depuis
        // une semaine"): re-examined with that pushback taken seriously,
        // found a real, separate problem THIS SIDE -- before this week, a
        // malformed update_todo_list call silently became `{}` and reached
        // the plain generic dispatch's harmless "Empty todo list -- nothing
        // to show.", the model just moved on invisibly. A first fix
        // exempted update_todo_list from this whole block entirely -- but a
        // SECOND real transcript (same day, DB-forensics again) proved that
        // was wrong too: its first call corrupted (`<|...|>` token garbage)
        // SEVEN TIMES IN A ROW over 90 seconds, each one silently swallowed
        // by both this exemption AND office/index.ts's own suppression of
        // empty-todos ActionEvents -- 90 seconds of real LLM round-trips
        // with zero visible events anywhere, reading as a dead "Traitement…"
        // freeze (the user hit Stop). Hiding the diagnostic text from the
        // model also removed its only signal that the problem was malformed
        // JSON at all -- it just saw "nothing to show" and blindly resent
        // the same shape. Fix: update_todo_list goes back through this same
        // diagnostic/escalation logic as every other tool (own counter, same
        // Map, keyed by its own name) -- but the ceiling below branches: for
        // update_todo_list the consequence is a firm directive to stop
        // trying and move on (never a StuckLoopError, see
        // todoListDisabledThisTurn above), for every OTHER tool it's still
        // the real StuckLoopError abort, because there a repeated failure
        // really does mean lost content.
        if (typeof args.__toolArgsParseError === 'string' && toolName === 'update_todo_list' && todoListDisabledThisTurn) {
          // Already gave up on tracking todos this turn (see the ceiling
          // branch below) -- no need to re-run the diagnostic/escalation
          // dance on every subsequent attempt, just repeat the same short,
          // cheap refusal so the turn keeps moving.
          const text =
            "Todo list toujours désactivée pour cette tâche -- n'essaie plus de la mettre à jour, continue " +
            'directement le travail réel demandé.';
          onEvent({
            id: actionId,
            timestamp: new Date().toISOString(),
            kind: 'ActionEvent',
            source: 'agent',
            agent_role: roleLabel,
            tool_name: toolName,
            thought: [],
            summary: toolName,
            action: currentTodoSnapshot.length > 0 ? { kind: 'FileEditorAction', todos: currentTodoSnapshot } : { kind: 'FileEditorAction' }
          });
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'ObservationEvent',
            source: 'environment',
            agent_role: roleLabel,
            action_id: actionId,
            observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text }] }
          });
          loopMessages.push({ role: 'tool', content: text, tool_call_id: actionId });
          lastToolResult = text;
          continue;
        }
        if (typeof args.__toolArgsParseError === 'string') {
          // See parseErrorStreakByTool's own doc comment above -- escalate
          // from a suggestion to a directive once the same tool has missed
          // repeatedly, instead of letting it re-roll the same oversized
          // content indefinitely.
          const streak = (parseErrorStreakByTool.get(toolName) ?? 0) + 1;
          parseErrorStreakByTool.set(toolName, streak);
          // Real bug found live 2026-08-19, DB-forensics on a real
          // transcript: update_todo_list failed to parse NINE TIMES IN A
          // ROW with no hard stop at all -- the escalating message below
          // (a suggestion, then a directive) was never enough on its own,
          // proven the same way prose-only fixes have proven unreliable
          // everywhere else in this file; the model just kept re-rolling
          // instead of actually shortening anything, and nothing capped
          // it since these calls were ALSO (wrongly, now fixed) exempted
          // from the general stuck-loop counter as if they were harmless
          // empty-todos no-ops. A real hard ceiling here, independent of
          // that counter: past MAX_PARSE_ERROR_STREAK consecutive parse
          // failures on the SAME tool, stop the turn outright instead of
          // trusting one more nudge to work where the last several didn't.
          // Lowered from 6 to 3 (matching MAX_REPEATED_IDENTICAL_CALLS/
          // MAX_EPERM_STREAK's own "3 strikes" convention elsewhere in this
          // file) after a real live run: 6 attempts against a model whose
          // output is corrupted at the token level took ~70 SECONDS of
          // dead time before finally giving up, with nothing visible to
          // the user in the meantime (real complaint: "c'est trop long").
          // The corruption has shown no sign of being a "try one more
          // time and it clears up" problem in any real transcript so far
          // -- failing faster costs nothing real and feels far less stuck.
          // Real transcript, same 2026-08-19 round: inside call_office_agent
          // specifically, office/index.ts's own onEvent wrapper never
          // forwards an update_todo_list ActionEvent with an empty/missing
          // todos array to the parent conversation at all (anti-flicker
          // suppression, see its own doc comment) -- so every attempt here,
          // ceiling included, is completely invisible to the user for as
          // long as it takes. There's zero cost to giving up early (pure
          // bookkeeping, see todoListDisabledThisTurn), so update_todo_list
          // gets a lower ceiling than other tools specifically to shrink
          // that invisible window as much as possible.
          const MAX_PARSE_ERROR_STREAK = toolName === 'update_todo_list' ? 1 : 3;
          if (streak > MAX_PARSE_ERROR_STREAK) {
            // update_todo_list is pure bookkeeping -- a repeated failure
            // here never loses real content, so unlike every other tool it
            // gets a firm "stop trying, move on" directive instead of a
            // StuckLoopError that would end the whole turn. todoListDisabled
            // ThisTurn short-circuits every later attempt on it (see above)
            // so this same dance doesn't repeat on attempt 5, 6, 7...
            if (toolName === 'update_todo_list') {
              todoListDisabledThisTurn = true;
              // Real user report 2026-08-19 ("où est la putain de todo
              // liste"): tried injecting a single generic placeholder item
              // here ("Traitement en cours") when no real list ever
              // succeeded, reasoning that SOMETHING beats a blank widget.
              // Live user feedback on the very next test: worse, not
              // better -- the widget renders todos as real checklist STEPS,
              // so a fake status-message item disguised as a step just
              // reads as nonsense ("c'est quoi cette merde"), actively
              // more confusing than an honestly empty widget. Reverted --
              // when there's genuinely no real plan to show, showing
              // nothing is the honest option; inventing fake content to
              // fill the space was the wrong instinct.
              const text =
                `La todo list a échoué à se mettre à jour ${streak} fois d'affilée -- n'essaie plus, ce n'est ` +
                "qu'un outil de suivi, pas obligatoire. Continue directement avec le travail réel demandé.";
              onEvent({
                id: actionId,
                timestamp: new Date().toISOString(),
                kind: 'ActionEvent',
                source: 'agent',
                agent_role: roleLabel,
                tool_name: toolName,
                thought: [],
                summary: toolName,
                action:
                  currentTodoSnapshot.length > 0 ? { kind: 'FileEditorAction', todos: currentTodoSnapshot } : { kind: 'FileEditorAction' }
              });
              onEvent({
                id: randomUUID(),
                timestamp: new Date().toISOString(),
                kind: 'ObservationEvent',
                source: 'environment',
                agent_role: roleLabel,
                action_id: actionId,
                observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text }] }
              });
              loopMessages.push({ role: 'tool', content: text, tool_call_id: actionId });
              lastToolResult = text;
              continue;
            }
            throw new StuckLoopError(
              `${toolName} a échoué à générer un JSON valide ${streak} fois d'affilée pour la même raison -- ` +
                "ce n'est pas quelque chose qu'une nouvelle tentative va résoudre. " +
                (lastToolResult ?? '')
            );
          }
          // Unreachable for update_todo_list (its lower ceiling above always
          // fires first, at streak=2) -- this escalation only ever applies
          // to the other, real content-writing tools now.
          const ESCALATE_AFTER = 2;
          const parseErrorText =
            streak > ESCALATE_AFTER
              ? `${args.__toolArgsParseError}\n\nCeci est le ${streak}e échec d'affilée sur ${toolName} pour la ` +
                "même raison. N'essaie plus de renvoyer le contenu complet d'un coup : fais un appel MINIMAL " +
                "maintenant (juste le strict nécessaire -- par exemple un titre et une seule section pour un " +
                'document), puis ajoute le reste du contenu via un ou plusieurs appels séparés supplémentaires.'
              : args.__toolArgsParseError;
          // Real UI regression found live 2026-08-18, same transcript: this
          // branch used to emit an ActionEvent with no `todos` field at all
          // even when toolName is update_todo_list -- the frontend's todo
          // widget has nothing left to render off of the most recent
          // update_todo_list ActionEvent in that case, and the visible
          // checklist disappeared entirely (real user report: "la todo
          // liste est partie"), even though the actual tracked state
          // (currentTodoSnapshot) was still correct server-side the whole
          // time. Carrying the last known-good snapshot through here keeps
          // the UI showing what it already correctly knew, instead of
          // losing it over an unrelated parsing failure.
          onEvent({
            id: actionId,
            timestamp: new Date().toISOString(),
            kind: 'ActionEvent',
            source: 'agent',
            agent_role: roleLabel,
            tool_name: toolName,
            thought: [],
            summary: toolName,
            action:
              toolName === 'update_todo_list' && currentTodoSnapshot.length > 0
                ? { kind: 'FileEditorAction', todos: currentTodoSnapshot }
                : { kind: 'FileEditorAction' }
          });
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'ObservationEvent',
            source: 'environment',
            agent_role: roleLabel,
            action_id: actionId,
            observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: parseErrorText }] }
          });
          loopMessages.push({ role: 'tool', content: parseErrorText, tool_call_id: actionId });
          lastToolResult = parseErrorText;
          continue;
        }
        // Reaching here means this call for this tool name was NOT a parse
        // failure -- clear any streak so a later, unrelated failure on the
        // same tool starts counting from zero again instead of inheriting
        // an old count.
        parseErrorStreakByTool.delete(toolName);

        // See successfulCreationsByConv's own doc comment above for the
        // real transcript this catches -- a "_v2"-style duplicate file
        // created after a lock stopped the original from finishing.
        if (CREATE_DOC_TOOL_NAMES.has(toolName) && typeof args.path === 'string' && args.path && opts.conversationId) {
          const key = duplicateCheckKey(args.path);
          const thisBasename = (args.path.split(/[\\/]/).pop() ?? args.path).toLowerCase();
          const convMap = successfulCreationsByConv.get(opts.conversationId);
          const existingBasename = convMap?.get(key);
          if (existingBasename && existingBasename !== thisBasename) {
            const hint =
              `Un fichier nommé "${existingBasename}" existe déjà dans cette conversation pour ce même document -- ` +
              `n'en crée PAS un second sous un nom différent ("${thisBasename}"). Utilise le chemin EXACT "` +
              `${existingBasename}" pour continuer ce même fichier. S'il est verrouillé, réessaie CE MÊME nom après ` +
              'un court instant plutôt que de le renommer.';
            onEvent({
              id: actionId,
              timestamp: new Date().toISOString(),
              kind: 'ActionEvent',
              source: 'agent',
              agent_role: roleLabel,
              tool_name: toolName,
              thought: [],
              summary: toolName,
              action: { kind: 'FileEditorAction', path: args.path }
            });
            onEvent({
              id: randomUUID(),
              timestamp: new Date().toISOString(),
              kind: 'ObservationEvent',
              source: 'environment',
              agent_role: roleLabel,
              action_id: actionId,
              observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
            });
            loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
            lastToolResult = hint;
            continue;
          }
        }

        // See readPathsThisTurn's own doc comment above for the real
        // transcript this catches. `path::part/inside/an/archive.xml`
        // (read_file's own compound-path convention for reading one entry
        // out of a zip-based Office file) is normalized to the base file
        // path before comparing, since both tools ultimately read the SAME
        // underlying document either way.
        if ((toolName === 'read_document_text' || toolName === 'read_file') && typeof args.path === 'string') {
          const basePath = args.path.split('::')[0];
          if (readPathsThisTurn.has(basePath)) {
            const hint =
              `Ce fichier ("${basePath}") a déjà été lu plus tôt dans ce même tour, avec ${toolName === 'read_file' ? 'read_document_text' : 'read_file'}. ` +
              "Son contenu est déjà dans ton contexte -- ne le relis pas une seconde fois, utilise ce que tu as déjà.";
            onEvent({
              id: actionId,
              timestamp: new Date().toISOString(),
              kind: 'ActionEvent',
              source: 'agent',
              agent_role: roleLabel,
              tool_name: toolName,
              thought: [],
              summary: toolName,
              action: { kind: 'FileEditorAction', path: args.path }
            });
            onEvent({
              id: randomUUID(),
              timestamp: new Date().toISOString(),
              kind: 'ObservationEvent',
              source: 'environment',
              agent_role: roleLabel,
              action_id: actionId,
              observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
            });
            loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
            lastToolResult = hint;
            continue;
          }
          readPathsThisTurn.add(basePath);
        }

        if (toolName === 'update_todo_list' && !Array.isArray(args.todos) && currentTodoSnapshot.length > 0) {
          // Real bug found live 2026-08-19: an update_todo_list call that
          // falls through here with no real `todos` array (a parse
          // failure -- see the __toolArgsParseError exemption above for
          // why this tool deliberately reaches this generic path instead
          // of being intercepted -- or any other shape with no todos key)
          // used to reach the generic ActionEvent emission below with
          // whatever `args` it actually had, no `todos` field at all. The
          // frontend's todo widget renders off the most recent
          // update_todo_list ActionEvent's `action.todos` specifically
          // (see ConversationScreen.svelte) -- with nothing there, the
          // whole visible checklist disappeared, same class of bug (and
          // same fix) as the __toolArgsParseError interception's own doc
          // comment below. Carries the last known-good snapshot through so
          // the UI keeps showing what it already correctly knew.
          args.todos = currentTodoSnapshot;
        } else if (toolName === 'update_todo_list' && Array.isArray(args.todos)) {
          // A real, successfully-parsed call proves the corruption that
          // triggered todoListDisabledThisTurn (see the MAX_PARSE_ERROR_
          // STREAK ceiling above) has cleared -- trust the tool again
          // instead of leaving it permanently disabled for the rest of the
          // turn over a streak that's no longer happening.
          todoListDisabledThisTurn = false;
          const incoming = args.todos
            .filter((t): t is { content: unknown; status: unknown } => Boolean(t) && typeof t === 'object')
            .map((t) => ({ content: String(t.content ?? ''), status: String(t.status ?? '') }));
          const convId = opts.conversationId;
          const previous = convId ? conversationTodoState.get(convId) : undefined;
          // Real bug found live 2026-08-18, DB-forensics on a real stuck-loop
          // report: the office sub-agent's actual task was already fully done
          // (a Word doc AND a PowerPoint had genuinely been created, confirmed
          // via each tool's own success text) -- but instead of answering with
          // a final text message, it called update_todo_list with an EMPTY
          // todos array 3 times in a row, identically. The stuck-loop guard
          // below (correctly, by its own rule) hard-aborted the whole turn on
          // the 3rd one -- but these empty-array calls are already invisible
          // in the UI (see suppressNextTodoObservation in office/index.ts, an
          // earlier anti-flicker fix), so the user saw no lead-up before the
          // abrupt stop, and without this guard the wipe would have also
          // silently discarded the real (correct) progress record. Treating
          // an empty incoming list, while a real non-empty list already
          // exists, as "the model thinks it's done" rather than as a real
          // update: the previous list is preserved untouched (nothing lost),
          // and the model gets an explicit nudge toward its actual next step
          // (answer with final text) instead of a silent no-op it can retry
          // forever. Paired with a matching exemption in the stuck-loop
          // repeat counter itself, just below -- this exact pattern must
          // never by itself trigger a hard StuckLoopError abort, since unlike
          // retrying a failing write, it can never be a wasteful/dangerous
          // repeat in the first place.
          if (incoming.length === 0 && previous && previous.length > 0) {
            currentTodoSnapshot = previous;
            const nudge =
              "La todo list contient déjà des éléments -- envoyer une liste vide ne les efface pas, rien n'a changé. " +
              'Si tu penses avoir terminé la tâche, réponds directement avec un message final (texte), ne rappelle ' +
              "pas update_todo_list. Si un élément doit être marqué comme terminé, renvoie la liste COMPLÈTE " +
              'avec ce statut mis à jour.';
            onEvent({
              id: actionId,
              timestamp: new Date().toISOString(),
              kind: 'ActionEvent',
              source: 'agent',
              agent_role: roleLabel,
              tool_name: toolName,
              thought: [],
              summary: toolName,
              action: { kind: 'FileEditorAction', ...args }
            });
            onEvent({
              id: randomUUID(),
              timestamp: new Date().toISOString(),
              kind: 'ObservationEvent',
              source: 'environment',
              agent_role: roleLabel,
              action_id: actionId,
              observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: nudge }] }
            });
            loopMessages.push({ role: 'tool', content: nudge, tool_call_id: actionId });
            lastToolResult = nudge;
            continue;
          }
          // See conversationTodoState's doc comment above -- never let a
          // content string that was already 'completed' regress, no matter
          // what this new call says. Merged, not replaced.
          const merged = previous
            ? incoming.map((item) => {
                const prev = previous.find((p) => p.content === item.content);
                return prev?.status === 'completed' ? { ...item, status: 'completed' } : item;
              })
            : incoming;
          currentTodoSnapshot = merged;
          if (convId) conversationTodoState.set(convId, merged);
          // Rewrite in place so the corrected statuses are what actually
          // gets dispatched/stored/shown below, not the model's regressed
          // original array.
          args.todos = merged;
        }

        // 2026-08-20, explicit user report: asked for an infographic, got a
        // clarifying question whose OWN options list included an "Autre"
        // choice -- right next to the UI's OWN always-added "Autre" button
        // (ConversationScreen.svelte, same "Autre" free-text affordance
        // this app's own AskUserQuestion tool provides itself) -- two
        // "Autre"s, one a real option card, one free text. The tool's own
        // schema already says this explicitly ("Never include a manual
        // 'other/something else' option -- the UI adds one automatically"),
        // same wording this coding session's own AskUserQuestion tool
        // uses -- a weak model not reliably following an already-explicit
        // instruction is the same class of gap this whole session's other
        // fixes moved from prose to code. Stripped here, in code, right
        // before the option list is ever shown, rather than trusted to the
        // model's own compliance.
        if (toolName === 'ask_clarifying_question' && Array.isArray(args.options)) {
          const OTHER_LABEL_PATTERN = /^(autres?|autre chose|quelque chose d'?autre|other[s]?|something else)\s*[.:!]?$/i;
          const filtered = (args.options as Array<{ label?: unknown }>).filter(
            (o) => !(typeof o?.label === 'string' && OTHER_LABEL_PATTERN.test(o.label.trim()))
          );
          if (filtered.length >= 2) args.options = filtered;
        }

        const injectionGuardActive = turnTaintState.suspected && isHighImpactTool(toolName, isMcp);

        onEvent({
          id: actionId,
          timestamp: new Date().toISOString(),
          kind: 'ActionEvent',
          source: 'agent',
          agent_role: roleLabel,
          tool_name: toolName,
          ...(injectionGuardActive ? { security_risk: 'HIGH' } : {}),
          thought: injectionGuardActive
            ? [{ type: 'text', text: buildSecurityConfirmationReason(toolName, turnTaintState) }]
            : [],
          summary:
            toolName === 'authenticate_provider'
              ? (args.provider === 'microsoft' ? 'Connexion Microsoft (Outlook)' : 'Connexion Google (Gmail)')
              : typeof args.command === 'string'
                ? args.command
                : typeof args.path === 'string'
                  ? args.path
                  : typeof args.query === 'string'
                    ? args.query
                    : typeof args.url === 'string'
                      ? args.url
                      : typeof args.target === 'string'
                        ? args.target
                        : toolName,
          action: {
            kind: isMcp ? 'McpAction' : (TOOL_ACTION_KINDS[toolName]?.action ?? 'FileEditorAction'),
            ...args
          }
        });

        // Unconditional -- not gated by confirmationMode, since this isn't a
        // sensitive-action permission gate, it's the model genuinely
        // needing an answer before it can continue. Intercepted here,
        // before the normal tool dispatch further down, since there is no
        // real "execute ask_clarifying_question" step -- the whole point is
        // the pause-for-a-human-answer itself.
        if (toolName === 'ask_clarifying_question') {
          onEvent({
            kind: 'ConversationStateUpdateEvent',
            source: 'environment',
            key: 'execution_status',
            value: 'waiting_for_answer'
          });
          const answer = await opts.waitForQuestionAnswer(actionId);
          onEvent({
            kind: 'ConversationStateUpdateEvent',
            source: 'environment',
            key: 'execution_status',
            value: 'running'
          });
          const answerText = `The user answered: ${answer.join(', ')}`;
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'ObservationEvent',
            source: 'environment',
            agent_role: roleLabel,
            action_id: actionId,
            observation: { kind: 'AnswerObservation', content: [{ type: 'text', text: answerText }] }
          });
          loopMessages.push({ role: 'tool', content: answerText, tool_call_id: actionId });
          lastToolResult = answerText;
          continue;
        }

        // 2026-08-20, explicit user request ("la sychro en global pour ne
        // rien repeter si on a 100 agent d'ici demain"): these 4 dispatch
        // blocks (Emailing/Office/Visuals) used to be near-
        // identical hand-copies -- ~25 lines each, differing only in which
        // runner function to call and (only for Office/Visuals) whether
        // recentFilesContext() was wired in at all. That last part was a
        // real, confirmed gap: Emailing could never see OR
        // contribute to files another sub-agent had just produced, purely
        // because nobody had copy-pasted that specific 2-line addition
        // into their own block yet. Collapsed into ONE mechanism, driven
        // by this list, so every sub-agent gets file-sharing uniformly and
        // adding sub-agent #5 (the user's own stated direction -- "au
        // moins 30 agents de plus", see [[project_coding_agent_planned]])
        // means adding one entry here, not copy-pasting a whole block and
        // hoping nothing is forgotten. This is still the ONLY door to
                        // the model here (see the allTools split in runAgentTurn), so
        // there is nothing left to wander into by mistake -- unchanged by
        // this refactor, just no longer hand-duplicated.
        const subagentEntry = SUBAGENT_DISPATCH.find((entry) => entry.toolName === toolName);
        if (subagentEntry) {
          const task = typeof args.task === 'string' ? args.task : '';
          // See currentTodoSnapshot's doc comment above -- hands the subagent
          // the parent's OWN current todo wording so its progress updates
          // (now shown again, not hidden) track the SAME list instead of a
          // second, differently-worded one.
          const todoContext =
            currentTodoSnapshot.length > 0
              ? '\n\n[Contexte -- todo list actuelle de la tâche globale, à suivre EXACTEMENT avec ces mêmes ' +
                "intitulés via update_todo_list au fur et à mesure -- n'en invente pas une autre] :\n" +
                currentTodoSnapshot.map((t) => `- [${t.status}] ${t.content}`).join('\n')
              : '';
          const resultText = task.trim()
            ? await subagentEntry.run(task + todoContext + recentFilesContext(), { ...opts, taintState: turnTaintState }, onEvent)
            : subagentEntry.emptyTaskMessage;
          const wrapSubagent = Boolean(task.trim()) && (isExternalContentSubagent(toolName) || detectPromptInjection(resultText).detected);
          const wrappedSub = wrapSubagent ? wrapUntrustedDataForModel(toolName, resultText, false) : null;
          if (wrappedSub?.detected) recordTurnTaint(turnTaintState, wrappedSub.signals);
          const subObservationText = wrappedSub?.detected ? resultText + buildSecurityNoticeText(wrappedSub.signals) : resultText;
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'ObservationEvent',
            source: 'environment',
            agent_role: roleLabel,
            action_id: actionId,
            observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: subObservationText }] }
          });
          loopMessages.push({ role: 'tool', content: wrappedSub ? wrappedSub.textForModel : resultText, tool_call_id: actionId });
          lastToolResult = resultText;
          for (const match of resultText.matchAll(FILE_PATH_PATTERN)) {
            if (!recentlyCreatedFiles.includes(match[0])) recentlyCreatedFiles.push(match[0]);
          }
          continue;
        }

        // Explicit follow-up request: a tool shown only by bare name this
        // turn (promptBasedTools.nameOnly, see promptBasedToolInstructions)
        // must never be silently unusable OR run with guessed arguments --
        // both real risks of a small local model matching a name it saw but
        // never got the real parameters for. Intercepted the same way as
        // ask_clarifying_question above: hand back the tool's actual
        // signature instead of dispatching it, so the next turn can call it
        // correctly. Only reachable in the prompt-based path (nativeToolCalling
        // false) -- a native tool-calling provider only ever offers tools it
        // was given the real schema for in the first place.
        if (promptBasedTools?.nameOnly.has(toolName)) {
          const fullDef = allTools.find((t) => t.function.name === toolName);
          const hint = fullDef
            ? `"${toolName}" exists. Its exact parameters: ${toolName}(${paramSignature(fullDef.function.parameters)}). ` +
              `${fullDef.function.description} Call it again now with the correct arguments.`
            : `No tool named "${toolName}" exists. Check the tool list and use one of those instead, or answer without a tool.`;
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'ObservationEvent',
            source: 'environment',
            agent_role: roleLabel,
            action_id: actionId,
            observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
          });
          loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
          lastToolResult = hint;
          continue;
        }

        // TOOL_CATEGORIES stub call: doesn't execute anything, just reveals
        // this domain's real tools' exact signatures and (native tool
        // calling only) splices their real ToolDefs into nativeTools so the
        // very next turn can call them for real -- see TOOL_CATEGORIES's
        // doc comment above CORE_TOOL_NAMES for why this exists.
        if (CATEGORY_STUB_NAMES.has(toolName)) {
          if (stubRevealsThisTurn >= MAX_STUB_REVEALS_PER_TURN) {
            const hint = stubRevealCapMessage();
            onEvent({
              id: randomUUID(),
              timestamp: new Date().toISOString(),
              kind: 'ObservationEvent',
              source: 'environment',
              agent_role: roleLabel,
              action_id: actionId,
              observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
            });
            loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
            lastToolResult = hint;
            continue;
          }
          stubRevealsThisTurn++;
          const category = TOOL_CATEGORIES.find((c) => c.stubName === toolName)!;
          const realDefs = category.toolNames
            .map((name) => allTools.find((t) => t.function.name === name))
            .filter((t): t is ToolDef => Boolean(t));
          if (nativeTools) {
            for (const def of realDefs) {
              if (!nativeTools.some((t) => t.function.name === def.function.name)) nativeTools.push(def);
            }
          }
          const hint =
            `Outils "${category.label}" disponibles :\n` +
            realDefs
              .map((t) => `- ${t.function.name}(${paramSignature(t.function.parameters)}): ${firstSentence(t.function.description)}`)
              .join('\n') +
            "\nAppelle directement celui qu'il te faut avec les bons arguments.";
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'ObservationEvent',
            source: 'environment',
            agent_role: roleLabel,
            action_id: actionId,
            observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
          });
          loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
          // Explicit bug found live 2026-08-09: this stub-reveal branch used
          // to leave lastToolResult untouched (only the real dispatch path
          // below updated it), so when the model went silent (empty-response
          // fallback) right after opening a catalog/category stub, the
          // fallback surfaced a STALE, unrelated earlier tool result instead
          // of this stub's own reveal -- or worse, instead of a real refusal
          // that happened right before it (see the create_chart/
          // search_chart_templates precondition below, same fix applied
          // there). Concretely: the model tried a custom visual, got
          // refused, opened this stub looking for another way, went silent,
          // and the fallback text showed an old "Todo list updated" echo
          // with zero indication anything had failed -- which is exactly
          // why the NEXT turn confidently marked the still-unfinished visual
          // as done. Every hard-precondition/stub-reveal branch in this loop
          // now sets lastToolResult so the fallback always reflects whatever
          // ACTUALLY happened last, not just the last real tool dispatch.
          lastToolResult = hint;
          continue;
        }

        // Same stub-reveal mechanism as TOOL_CATEGORIES just above, for MCP
        // catalog servers instead of this app's own tools -- see
        // connectMcpServers's doc comment (mcp.ts) for the bug this closes
        // (105 raw file-mcp tools dumped into context unconditionally).
        if (mcp.toolsByStub.has(toolName)) {
          if (stubRevealsThisTurn >= MAX_STUB_REVEALS_PER_TURN) {
            const hint = stubRevealCapMessage();
            onEvent({
              id: randomUUID(),
              timestamp: new Date().toISOString(),
              kind: 'ObservationEvent',
              source: 'environment',
              agent_role: roleLabel,
              action_id: actionId,
              observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
            });
            loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
            lastToolResult = hint;
            continue;
          }
          stubRevealsThisTurn++;
          const realDefs = mcp.toolsByStub.get(toolName)!;
          if (nativeTools) {
            for (const def of realDefs) {
              if (!nativeTools.some((t) => t.function.name === def.function.name)) nativeTools.push(def);
            }
          }
          const hint =
            `Outils disponibles (${realDefs.length}) :\n` +
            realDefs
              .map((t) => `- ${t.function.name}(${paramSignature(t.function.parameters)}): ${firstSentence(t.function.description)}`)
              .join('\n') +
            "\nAppelle directement celui qu'il te faut avec les bons arguments.";
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'ObservationEvent',
            source: 'environment',
            agent_role: roleLabel,
            action_id: actionId,
            observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
          });
          loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
          lastToolResult = hint; // see the CATEGORY_STUB_NAMES branch above for why
          continue;
        }

        // Office/Visuals tool names never appear in allTools for the main
        // loop anymore (see TOOL_CATEGORIES's doc comment) -- but a native
        // tool-calling model can still occasionally echo a name it
        // remembers from earlier context (condenser summary, a past turn)
        // even though it's no longer in its current schema. Refuse with a
        // redirect to the real door instead of letting dispatch fall
        // through to runTool with no real argument-checking backing it.
        {
          const owner = getSubagentOnlyToolOwners()[toolName];
          if (owner && !opts[owner.flag]) {
            const hint =
              `"${toolName}" is not directly callable here -- it now lives behind the ${owner.label} sub-agent, ` +
              `reached only through ${owner.callTool}. Call ${owner.callTool} with a complete, self-contained task ` +
              `description instead of calling "${toolName}" directly -- it has no real arguments here to guess at.`;
            onEvent({
              id: randomUUID(),
              timestamp: new Date().toISOString(),
              kind: 'ObservationEvent',
              source: 'environment',
              agent_role: roleLabel,
              action_id: actionId,
              observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
            });
            loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
            lastToolResult = hint;
            continue;
          }
        }

        // The model only ever saw a placeholder for stored secrets (see
        // hideSecretsInToolResults). Rewriting a file it has just read would
        // replace the real key with that placeholder, so stop the call here.
        if (isHighImpactTool(toolName, isMcp) && containsHiddenSecret(args)) {
          const hint =
            `Refused: the arguments contain ${HIDDEN_SECRET}, a placeholder for a secret the user has stored. ` +
            'Using it would overwrite or replace the real value. Edit only the other parts of the file, reference ' +
            'the secret by name in commands ($env:NAME), or leave it out.';
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'ObservationEvent',
            source: 'environment',
            agent_role: roleLabel,
            action_id: actionId,
            observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
          });
          loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
          lastToolResult = hint;
          continue;
        }

        if (opts.confirmationMode || toolName === 'authenticate_provider' || injectionGuardActive) {
          onEvent({
            kind: 'ConversationStateUpdateEvent',
            source: 'environment',
            key: 'execution_status',
            value: 'waiting_for_confirmation'
          });
          const accepted = await opts.waitForConfirmation(actionId);
          onEvent({
            kind: 'ConversationStateUpdateEvent',
            source: 'environment',
            key: 'execution_status',
            value: 'running'
          });
          if (!accepted) {
            const rejectedResult = 'The user rejected this action. Do not retry it; ask what they would like instead.';
            onEvent({
              id: randomUUID(),
              timestamp: new Date().toISOString(),
              kind: 'ObservationEvent',
              source: 'environment',
              agent_role: roleLabel,
              action_id: actionId,
              observation: { kind: 'RejectedObservation', content: [{ type: 'text', text: rejectedResult }] }
            });
            loopMessages.push({ role: 'tool', content: rejectedResult, tool_call_id: actionId });
            lastToolResult = rejectedResult; // see the CATEGORY_STUB_NAMES branch above for why
            continue;
          }
        }

        // Immediate identical repeat of the call the model just made last
        // turn -- see immediateRepeatSignature's doc comment above. Placed
        // last, right before the real dispatch, so it never overrides a
        // more specific interception above (e.g. search_chart_templates's
        // own precondition) -- it only catches exact repeats nothing else
        // already redirected. Short-circuits here: no second round-trip to
        // a stateful tool, and a directive nudge instead of just the bare
        // result, so the model has a concrete reason to stop instead of
        // drifting into a 3rd identical attempt and losing the rest of the
        // turn to StuckLoopError.
        if (immediateRepeatSignature && `${toolName}:${JSON.stringify(args)}` === immediateRepeatSignature) {
          const previous = lastResultBySignature.get(immediateRepeatSignature);
          const hint = previous
            ? `Cet appel (${toolName}) est identique, arguments compris, à celui que tu viens de faire à l'instant. ` +
              `Résultat obtenu alors : ${previous}\n\nNe le rappelle pas à l'identique : si c'était un succès ou une ` +
              `erreur "déjà existant" / doublon, c'est déjà fait -- passe à la tâche suivante. Si c'était une autre ` +
              `erreur, change quelque chose (arguments différents, ou une autre approche) avant de retenter.`
            : "Cet appel est identique, arguments compris, à celui que tu viens de faire à l'instant. Ne le rappelle " +
              "pas à l'identique -- passe à la tâche suivante ou change les arguments.";
          onEvent({
            id: randomUUID(),
            timestamp: new Date().toISOString(),
            kind: 'ObservationEvent',
            source: 'environment',
            agent_role: roleLabel,
            action_id: actionId,
            observation: { kind: 'FileEditorObservation', content: [{ type: 'text', text: hint }] }
          });
          loopMessages.push({ role: 'tool', content: hint, tool_call_id: actionId });
          lastToolResult = hint; // see the CATEGORY_STUB_NAMES branch above for why
          continue;
        }

        // See confirmedLockedPathsByConv's own doc comment above: a path
        // already confirmed locked (3 strikes) by an EARLIER call_office_
        // agent invocation in THIS SAME conversation fails fast here,
        // before even attempting the call, instead of burning another full
        // 3-strikes cycle rediscovering the exact same fact.
        const convLockedPaths = opts.conversationId ? confirmedLockedPathsByConv.get(opts.conversationId) : undefined;
        const alreadyConfirmedLocked =
          convLockedPaths && typeof args.path === 'string' && args.path
            ? [...convLockedPaths].find((p) => p.endsWith(args.path as string) || (args.path as string).endsWith(p))
            : undefined;
        if (alreadyConfirmedLocked) {
          throw new StuckLoopError(
            `Le fichier "${alreadyConfirmedLocked}" a déjà été confirmé verrouillé par un autre programme plus tôt ` +
              "dans cette même tâche -- réessayer ne changera rien depuis ce côté. Vérifiez qu'il n'est pas ouvert " +
              'dans Excel/une autre application, attendez qu’une éventuelle synchronisation (OneDrive, antivirus) ' +
              'se termine, puis réessayez.'
          );
        }

        const result = isMcp
          ? await mcp.callTool(toolName, args, abortSignal)
          : await runTool(toolName, args, workspaceDir, abortSignal, opts.conversationId, {
              provider: opts.provider,
              model: opts.model,
              baseUrl: opts.baseUrl,
              apiKey: opts.apiKey
            });
        lastToolResult = result;
        // See epermStreakByPath's own doc comment above for the real
        // incident this catches.
        const epermMatch = result.match(/EPERM:.*copyfile '([^']+)'/);
        if (epermMatch) {
          const lockedPath = epermMatch[1];
          const streak = (epermStreakByPath.get(lockedPath) ?? 0) + 1;
          epermStreakByPath.set(lockedPath, streak);
          if (streak >= MAX_EPERM_STREAK) {
            if (opts.conversationId) {
              if (!confirmedLockedPathsByConv.has(opts.conversationId)) confirmedLockedPathsByConv.set(opts.conversationId, new Set());
              confirmedLockedPathsByConv.get(opts.conversationId)!.add(lockedPath);
            }
            throw new StuckLoopError(
              `Le fichier "${lockedPath}" reste verrouillé par un autre programme après ${streak} tentatives -- ` +
                "ce n'est pas quelque chose qu'une nouvelle tentative ou une commande PowerShell peut résoudre " +
                "depuis ce côté. Vérifiez que le fichier n'est pas ouvert dans Excel/une autre application, " +
                'attendez qu’une éventuelle synchronisation (OneDrive, antivirus) se termine, puis réessayez.'
            );
          }
        } else if (typeof args.path === 'string' && args.path) {
          // args.path is often relative (as the model wrote it) while the
          // EPERM message captured the fully-resolved absolute path -- an
          // exact-match lookup would almost never clear anything, so this
          // checks suffix containment instead (good enough: a match this
          // specific is never going to be a coincidence in practice).
          for (const trackedPath of epermStreakByPath.keys()) {
            if (trackedPath.endsWith(args.path)) epermStreakByPath.delete(trackedPath);
          }
          if (convLockedPaths) {
            for (const trackedPath of [...convLockedPaths]) {
              if (trackedPath.endsWith(args.path)) convLockedPaths.delete(trackedPath);
            }
          }
        }
        // See successfulCreationsByConv's own doc comment above. Recorded
        // on the FIRST success only (never overwritten) -- if a duplicate
        // ever does slip through despite the interception above, later
        // calls should still redirect back to the ORIGINAL file, not the
        // duplicate.
        if (CREATE_DOC_TOOL_NAMES.has(toolName) && typeof args.path === 'string' && args.path && opts.conversationId) {
          const looksLikeFailure = /^Error|n'a pas pu être traité|EPERM|verrouillé|^Cannot /i.test(result);
          if (!looksLikeFailure) {
            const key = duplicateCheckKey(args.path);
            const basename = (args.path.split(/[\\/]/).pop() ?? args.path).toLowerCase();
            let convMap = successfulCreationsByConv.get(opts.conversationId);
            if (!convMap) {
              convMap = new Map();
              successfulCreationsByConv.set(opts.conversationId, convMap);
            }
            if (!convMap.has(key)) convMap.set(key, basename);
          }
        }
        for (const match of result.matchAll(FILE_PATH_PATTERN)) {
          if (!recentlyCreatedFiles.includes(match[0])) recentlyCreatedFiles.push(match[0]);
        }
        const wrappedToolResult = isUntrustedContentTool(toolName, isMcp)
          ? wrapUntrustedDataForModel(toolName, result, isMcp)
          : null;
        if (wrappedToolResult?.detected) {
          recordTurnTaint(turnTaintState, wrappedToolResult.signals);
        }
        const resultForModel = wrappedToolResult ? wrappedToolResult.textForModel : result;
        const observationText = wrappedToolResult?.detected ? result + buildSecurityNoticeText(wrappedToolResult.signals) : result;
        lastResultBySignature.set(`${toolName}:${JSON.stringify(args)}`, resultForModel);
        onEvent({
          id: randomUUID(),
          timestamp: new Date().toISOString(),
          kind: 'ObservationEvent',
          source: 'environment',
          agent_role: roleLabel,
          action_id: actionId,
          observation: {
            kind: isMcp ? 'McpObservation' : (TOOL_ACTION_KINDS[toolName]?.observation ?? 'FileEditorObservation'),
            content: [{ type: 'text', text: observationText }]
          }
        });

        loopMessages.push({ role: 'tool', content: resultForModel, tool_call_id: actionId });

        if (toolName === 'take_screenshot' && result.startsWith('Screenshot saved to ')) {
          try {
            const filePath = result.slice('Screenshot saved to '.length).trim();
            pendingScreenshotImages.push(await imageFileToDataUrl(filePath));
          } catch {
            // Vision is a bonus on top of the text result already pushed
            // above -- if the file can't be read back as an image for some
            // reason, the model still has the saved path, just not sight.
          }
        }
      }

      if (pendingScreenshotImages.length > 0) {
        loopMessages.push({
          role: 'user',
          content:
            'Here is the screenshot just taken (shown above) -- look at it to verify what is actually on screen ' +
            'before continuing, instead of assuming an action worked.',
          images: pendingScreenshotImages
        });
      }

      // Explicit request 2026-08-09: disabled -- the periodic every-
      // CHECK_INTERVAL-turns judge call (checkProgress) burned a whole
      // extra tool-less model call every 25 turns on top of an already
      // API-cost-sensitive session, and by this point in the session there
      // are far more numerous, cheaper, targeted hard guards doing the
      // actual stuck/looping detection this was meant to catch (the
      // identical-call guard/StuckLoopError, the file save/close/mixing
      // guards, etc.) -- this generic periodic judge became redundant
      // overhead rather than the main safety net it originally was.
      // ABSOLUTE_MAX_TURNS below remains as the hard backstop. checkProgress
      // itself is left defined, unused, in case this needs reinstating.
    }
    // ABSOLUTE_MAX_TURNS exhausted without ever reaching a plain-text answer
    // -- see MAX_TURNS_EXHAUSTED's doc comment above for why this used to be
    // silent. The periodic checkProgress calls above are what actually catch
    // a stuck/looping run in practice; reaching this specific point means
    // either genuinely 150 turns of real work, or that check kept failing
    // open -- either way, stop and say so rather than going further.
    const lang = currentAppLanguage();
    const exhaustedText = lastToolResult
      ? `*(${MAX_TURNS_EXHAUSTED[lang]})*\n\n${lastToolResult}`
      : `*(${MAX_TURNS_EXHAUSTED[lang]})*`;
    onEvent({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: 'MessageEvent',
      source: 'agent',
      agent_role: roleLabel,
      llm_message: { role: 'assistant', content: [{ type: 'text', text: exhaustedText }] }
    });
    onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'stuck' });
    return exhaustedText;
  }

  if (orchestration === 'team' && !planMode) {
      // Two independent attempts, each from its own cloned history so
      // neither sees the other's actions -- see runExecutorLoop's doc
      // comment for the real cost this carries on tasks with side effects.
      const textA = await runExecutorLoop([...messages], 'executor_a');
      const textB = await runExecutorLoop([...messages], 'executor_b');
      await runRolePass(
        'judge',
        'You are the Judge agent in a multi-agent team. Two Executor agents independently attempted the same ' +
          "request. Compare Executor A's and Executor B's final answers below and decide which one better and " +
          "more completely satisfies the plan and the user's original request. Reply with the better answer " +
          'itself (rewritten or merged if that genuinely improves it), not a description of your choice -- your ' +
          'reply is what the user will see as the final answer.' +
          (plan ? `\n\nThe plan:\n${plan}` : '') +
          `\n\nExecutor A's answer:\n${textA || '(no answer)'}` +
          `\n\nExecutor B's answer:\n${textB || '(no answer)'}`
      );
    } else {
      await runExecutorLoop(messages);
    }

    onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'finished' });
  } catch (e) {
    if (e instanceof StuckLoopError) {
      const lang = currentAppLanguage();
      // Real bug found live 2026-08-18, DB-forensics on a real report: a
      // sub-agent turn hit this exact path right after BOTH a Word doc and a
      // PowerPoint had genuinely, successfully been created (confirmed via
      // each tool's own "Success" result) -- the model just got stuck
      // afterward on an empty update_todo_list loop (see that block's own
      // fix, above) instead of answering. The generic STUCK_LOOP_MESSAGE
      // alone discarded that real result entirely: runOfficeSubagent
      // (subagents/office/index.ts) takes whatever text lands in this
      // MessageEvent as the sub-agent's "final answer" and hands it straight
      // to the parent agent -- which then had zero indication either file
      // actually existed, and the whole turn ended on a content-free "there
      // was a problem, try again later" with real work sitting done on disk.
      // Same fix as MAX_TURNS_EXHAUSTED's own text a few lines up: append the
      // last real tool result when there is one, so whoever reads this
      // (person or parent agent) sees what actually happened, not just that
      // something didn't.
      const stuckText = e.lastResult
        ? `${STUCK_LOOP_MESSAGE[lang] || STUCK_LOOP_MESSAGE.en}\n\n${e.lastResult}`
        : STUCK_LOOP_MESSAGE[lang] || STUCK_LOOP_MESSAGE.en;
      onEvent({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        kind: 'MessageEvent',
        source: 'agent',
        llm_message: {
          role: 'assistant',
          content: [{ type: 'text', text: stuckText }]
        }
      });
      onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'idle' });
      return;
    }
    // A deliberate Stop click aborts whatever HTTP call/tool was in flight,
    // which throws here like any other failure -- but it isn't one: check
    // our own signal (not the error's type/name, which differs across
    // axios/execFile/the MCP SDK) and end the turn cleanly instead of
    // surfacing a scary error bubble for something the user asked for.
    if (abortSignal.aborted) {
      // Clicking Stop used to leave NOTHING behind -- no message, no
      // confirmation, the spinner just silently disappeared, which reads as
      // "the Stop button doesn't do anything" even though the turn genuinely
      // did stop (verified live). A short, explicit confirmation message
      // fixes that -- always shown, so clicking Stop always visibly does
      // something.
      //
      // Deliberately NOT echoing back lastStreamedPartial here anymore
      // (it used to be, when a Stop landed mid-reply): now that the live
      // preview bubble is gone (see the ConversationScreen.svelte comment on
      // why), the person never sees intermediate text WHILE it streams --
      // only the true final answer, once complete. Showing that same
      // in-progress fragment here, but only on interrupt, would be the one
      // remaining way stray lead-in text ("Je vais chercher...") could still
      // surface as if it were a real answer -- exactly the inconsistency
      // reported live. A plain interrupted-confirmation is honest about what
      // actually happened instead.
      const lang = currentAppLanguage();
      onEvent({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        kind: 'MessageEvent',
        source: 'agent',
        llm_message: {
          role: 'assistant',
          content: [{ type: 'text', text: `*(${INTERRUPTED_SUFFIX[lang]})*` }]
        }
      });
      onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'idle' });
      return;
    }
    const message = e instanceof Error ? e.message : String(e);
    onEvent({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: 'AgentErrorEvent',
      source: 'environment',
      error: message
    });
    // Explicit bug report, root-caused live from real persisted events: a
    // 429 (or any other turn-ending error) used to leave the user's message
    // with NO paired MessageEvent at all -- AgentErrorEvent is a different
    // `kind` and manager.ts's history builder only ever reads MessageEvents,
    // so from the model's own point of view on the NEXT turn, that request
    // was never actually answered. Verified live: asked "ouvre the app"
    // (429'd, no response), then a completely unrelated "t'es la ?" on the
    // next message -- the model read the still-dangling, unanswered
    // "ouvre the app" in its own history and went and opened the app
    // THEN, in response to the unrelated message, reading as "the wrong
    // message triggered the wrong action" from the person's side. A short,
    // clearly-marked placeholder reply closes out the exchange the same
    // way the Stop/interrupt case above already does, so a later turn never
    // finds an unanswered request sitting in its own history to act on.
    onEvent({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      kind: 'MessageEvent',
      source: 'agent',
      llm_message: {
        role: 'assistant',
        content: [{ type: 'text', text: `*(${GENERIC_TURN_FAILURE[currentAppLanguage()]})*` }]
      }
    });
    onEvent({ kind: 'ConversationStateUpdateEvent', source: 'environment', key: 'execution_status', value: 'error' });
  } finally {
    // A no-op for a real conversation now -- MCP connections stay warm
    // across turns (see mcp.ts) and are only actually torn down when the
    // conversation itself is deleted. Still meaningful for the planMode
    // stub and the no-conversationId ephemeral fallback in mcp.ts, so this
    // stays here rather than being removed.
    await mcp.closeAll();
    
  }
}
