import { runEmailingSubagent } from './subagents/emailing';
import { runOfficeSubagent } from './subagents/office';
import { runVisualsSubagent } from './subagents/visuals';
import { runWebSubagent } from './subagents/web';
import { runScrapingSubagent } from './subagents/scraping';
import { runRucheCodeSubagent } from './subagents/ruche-code';
import { runDatabaseSubagent } from './subagents/database';
import { runSecuritySubagent } from './subagents/security';
import { runDesktopSubagent } from './subagents/desktop';
import { runSocialSubagent } from './subagents/social';
import { runPricingSubagent } from './subagents/pricing';
import { runSeoSubagent } from './subagents/seo';
import { runDeepResearchSubagent } from './subagents/deep-research';
import { runFileAnalysisSubagent } from './subagents/file-analysis';
import { runKnowledgeBaseSubagent } from './subagents/knowledge-base';
import { runFileOrganizerSubagent } from './subagents/file-organizer';
import type { EmittedEvent, RunTurnOptions } from './turn-types';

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
export const SUBAGENT_DISPATCH: SubagentDispatchEntry[] = [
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
