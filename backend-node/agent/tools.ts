import { execFile } from 'child_process';
import fs from 'fs/promises';
import * as fsSync from 'fs';
import path from 'path';
import os from 'os';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import { parseOffice, type SupportedFileType } from 'officeparser';
import AdmZip from 'adm-zip';
import { createExtractorFromData } from 'node-unrar-js';
import sharp from 'sharp';
import Tesseract from 'tesseract.js';
import { getSecretsEnv, saveSecret } from '../secrets/service';
import { encryptSecret } from '../secrets/crypto';
import { buildCommandEnv, withheldSecretsHint } from '../secrets/command-env';
import { db } from '../db';
import { getBundledSkills } from './bundled-skills';
import { addMemoryEntry, listMemoryEntries, replaceMemoryEntry, removeMemoryEntry, type MemoryKind } from './memory-store';
import { scrubSecrets } from './secret-scrub';
import { isWindows, openOnUnix, pythonCommand, screenshotOnUnix, SHELL_NAME, shellInvocation } from './platform';
import { pyStr } from './python-literal';
import { isIsolationOn, runIsolatedCommand } from './sandbox';
import { protectCommand, protectionHint } from './command-protection';
import { DATA_DIR } from '../data-dir';
import { BACKEND_DIR } from '../app-paths';
import { OFFICE_APP_TOOL_NAMES } from './subagents/office';
import { runOfficeAppTool } from './subagents/office/tools';

import { EMAILING_APP_TOOL_NAMES } from './subagents/emailing';
import { runEmailingTool } from './subagents/emailing/tools';

import { WEB_APP_TOOL_NAMES } from './subagents/web';
import { runWebAppTool } from './subagents/web/tools';

import { SCRAPING_APP_TOOL_NAMES } from './subagents/scraping';
import { runScrapingAppTool } from './subagents/scraping/tools';

import { RUCHE_CODE_APP_TOOL_NAMES } from './subagents/ruche-code';
import { runRucheCodeAppTool } from './subagents/ruche-code/tools';

import { DATABASE_APP_TOOL_NAMES } from './subagents/database';
import { runDatabaseAppTool } from './subagents/database/tools';

import { SECURITY_APP_TOOL_NAMES } from './subagents/security';
import { runSecurityAppTool } from './subagents/security/tools';

import { DESKTOP_APP_TOOL_NAMES } from './subagents/desktop';
import { runDesktopAppTool } from './subagents/desktop/tools';

import { SOCIAL_APP_TOOL_NAMES } from './subagents/social';
import { runSocialAppTool } from './subagents/social/tools';

import { PRICING_APP_TOOL_NAMES } from './subagents/pricing';
import { runPricingAppTool } from './subagents/pricing/tools';
import { SEO_APP_TOOL_NAMES } from './subagents/seo';
import { runSeoAppTool } from './subagents/seo/tools';
import { DEEP_RESEARCH_APP_TOOL_NAMES } from './subagents/deep-research';
import { runDeepResearchAppTool } from './subagents/deep-research/tools';
import { FILE_ANALYSIS_APP_TOOL_NAMES } from './subagents/file-analysis';
import { runFileAnalysisAppTool } from './subagents/file-analysis/tools';
import { KNOWLEDGE_BASE_APP_TOOL_NAMES } from './subagents/knowledge-base';
import { runKnowledgeBaseAppTool } from './subagents/knowledge-base/tools';
import { FILE_ORGANIZER_APP_TOOL_NAMES } from './subagents/file-organizer';
import { runFileOrganizerAppTool } from './subagents/file-organizer/tools';

export type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: unknown } };

// PowerShell on Windows writes console output using the system's active
// (legacy, non-UTF-8) code page by default -- verified live: an accented
// character in an error message came back as literal U+FFFD "?" once it
// passed through here, even though every other UTF-8 handling spot in this
// app (the LLM provider adapters' StringDecoder fix) was already correct.
// That was a red herring -- this was never an LLM-streaming issue, it's
// PowerShell's own stdout encoding not matching what Node decodes it as.
// Forcing both the console's output encoding AND $OutputEncoding (the one
// PowerShell's own formatting/redirection pipeline actually uses) to UTF-8
// at the start of every invocation is the real, complete fix -- setting only
// one of the two left the mismatch in place for some cmdlets in testing.
const UTF8_PREAMBLE =
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ' +
  '$OutputEncoding = [System.Text.Encoding]::UTF8; ';

// Tool schema in Ollama's native tool-calling format (OpenAI-function-style),
// passed as the `tools` array on /api/chat. Kept intentionally small --
// terminal + file read/write is what an office-assistant conversation
// actually needs; nothing here pulls in browser automation, VSCode, etc.
export const TOOL_DEFINITIONS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'ask_clarifying_question',
      description:
        'Asks the user a clarifying question with a small set of concrete choices, shown as clickable option ' +
        'cards (not plain chat text) -- the same kind of structured question you yourself would ask when a ' +
        'request is genuinely ambiguous or could reasonably go more than one way. Use this INSTEAD of guessing ' +
        'and INSTEAD of just asking an open-ended question in plain text when there is a short, concrete list of ' +
        'likely answers -- e.g. which of several same-named files, which format to export as, which of two valid ' +
        'interpretations of a request was meant. Do not overuse it: if there is one clearly correct action, just ' +
        'take it. This pauses your turn until the user picks an answer.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question to ask, one clear sentence.' },
          options: {
            type: 'array',
            minItems: 2,
            maxItems: 4,
            items: {
              type: 'object',
              properties: {
                label: { type: 'string', description: 'Short (1-6 words) option text shown on the card.' },
                description: { type: 'string', description: 'Optional one-sentence detail shown under the label.' }
              },
              required: ['label']
            },
            description: '2 to 4 distinct choices. Never include a manual "other/something else" option -- the UI adds one automatically.'
          },
          multiSelect: { type: 'boolean', description: 'True if more than one option can be picked at once. Defaults to false.' }
        },
        required: ['question', 'options']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_todo_list',
      description:
        'Shows a live checklist of the steps for a multi-step task, visible to the user right in the chat -- the ' +
        'same idea as your own internal task list. Use it for a task with 3 or more distinct steps, or where the ' +
        'user gave several things to do at once; skip it for anything simpler or purely conversational. Call it ' +
        'once at the start with the full plan, then call it again -- always with the FULL current list, not just ' +
        'what changed -- every time a step\'s status changes: mark a step "in_progress" right before starting it, ' +
        '"completed" immediately after finishing it (never batch completions), and keep only ONE step ' +
        '"in_progress" at a time. Do not mark something completed if it actually failed or is only partly done. ' +
        'Keep every item to a real short label (2-6 words, e.g. "Créer le document Word") -- never restate the ' +
        'full task details, a filename, or a quoted title inside an item; this call is generated more reliably ' +
        'the shorter and simpler its content is.',
      parameters: {
        type: 'object',
        properties: {
          todos: {
            type: 'array',
            description: 'The full current list, in order.',
            items: {
              type: 'object',
              properties: {
                content: {
                  type: 'string',
                  description: 'A real short label, 2-6 words, e.g. "Lire la facture PDF" -- not a full sentence.'
                },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }
              },
              required: ['content', 'status']
            }
          }
        },
        required: ['todos']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_app_setting',
      description:
        'Changes one or more of the user\'s own app preferences when they ask for it in chat (e.g. "change my ' +
        'name to X", "switch to English", "turn on confirmation mode", "disable sound notifications") -- writes ' +
        'directly to their local settings, they don\'t need to go find it in the Settings screen themselves. Give ' +
        'only the field(s) actually being changed. Like any tool, this is paused for the user\'s approval first if ' +
        'confirmation mode is on.',
      parameters: {
        type: 'object',
        properties: {
          language: { type: 'string', description: 'UI language code, e.g. "fr", "en", "es".' },
          confirmation_mode: {
            type: 'boolean',
            description: 'Whether sensitive actions need the user\'s explicit approval before running.'
          },
          git_user_name: {
            type: 'string',
            description: 'The name the agent signs git commits as -- the closest thing to a personal display name today.'
          },
          git_user_email: { type: 'string' },
          email: { type: 'string' },
          enable_sound_notifications: { type: 'boolean' },
          user_consents_to_analytics: { type: 'boolean' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_llm_profile',
      description:
        'Creates a new LLM profile, or updates an existing one by name (e.g. "add an Ollama profile called ' +
        '\'local\' with model llama3", "change my OpenAI profile\'s model to gpt-5"). Set `activate: true` to also ' +
        'switch to it immediately. Omitting `apiKey` on an existing profile keeps its current key -- only pass it ' +
        'to actually change it. Does not return or echo back an existing key.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The profile\'s display name (also its unique identifier).' },
          provider: {
            type: 'string',
            enum: ['ollama', 'openai', 'anthropic', 'gemini', 'groq', 'local'],
            description: 'Defaults to "ollama" if omitted.'
          },
          model: { type: 'string', description: 'Model identifier, e.g. "llama3", "gpt-5", "claude-sonnet-5".' },
          baseUrl: { type: 'string', description: 'Optional custom API base URL (e.g. a self-hosted proxy).' },
          apiKey: { type: 'string', description: 'Optional -- omit to leave an existing key unchanged.' },
          activate: { type: 'boolean', description: 'If true, also makes this the active profile for new turns.' }
        },
        required: ['name', 'model']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_llm_profile',
      description: 'Deletes an LLM profile by name (e.g. "remove my old test profile"). Cannot be undone.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_mcp_server',
      description:
        'Turns one MCP server on or off by name (e.g. "active le MCP Slack", "désactive Discord") -- the same ' +
        'toggle as the MCP screen. A server that needs a secret to actually work (a bot token, an API key) still ' +
        'needs that secret set (see set_secret) -- enabling it here alone does not add credentials it does not have.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The server\'s exact display name, e.g. "Slack", "Discord", "Telegram (Bot)".' },
          enabled: { type: 'boolean' }
        },
        required: ['name', 'enabled']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_secret',
      description:
        'Stores a secret value the user gives you (an API key, a bot token...) under a name -- e.g. "voici mon ' +
        'token Slack : xoxb-..." -> set_secret with name "SLACK_BOT_TOKEN". Check the relevant MCP catalog ' +
        'entry\'s description for the exact secret name(s) it expects. Once saved, a secret\'s value can never be ' +
        'read back (including by you) -- only replaced or deleted.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The exact secret name a service expects, e.g. "SLACK_BOT_TOKEN".' },
          value: { type: 'string' },
          description: { type: 'string', description: 'Optional short note about what this secret is for.' }
        },
        required: ['name', 'value']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_secret',
      description: 'Removes a stored secret by name. Cannot be undone.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' }
        },
        required: ['name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'toggle_skill',
      description: 'Turns one skill (bundled or user-created) on or off by name -- the same toggle as the Skills screen.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          enabled: { type: 'boolean' }
        },
        required: ['name', 'enabled']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_skill',
      description:
        'Create, edit, or delete a skill of your own -- a reusable note that captures how you solved a specific ' +
        "kind of task, so next time a similar request comes up you already know the approach instead of " +
        "re-deriving it. Use 'create' after you complete a task that was genuinely non-trivial (took several " +
        "steps, required figuring something out) AND is likely to recur -- write down the concrete approach that " +
        "worked (key steps, exact tool calls or commands, pitfalls you hit), not a vague summary. Don't create a " +
        'skill for a one-off or trivial request. You can only edit or delete skills you created yourself -- ' +
        "user-created or bundled skills are off-limits to this tool (use 'create' with a new name instead of " +
        'overwriting one you do not own). Skills you create show up in the Skills screen labeled as agent-created, ' +
        'so the user can review, edit, or delete them at any time.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create', 'edit', 'delete'] },
          name: { type: 'string', description: 'Short, descriptive, unique skill name (used as its identifier).' },
          content: {
            type: 'string',
            description: 'Full skill body in plain text/markdown -- required for create and edit.'
          }
        },
        required: ['action', 'name']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'manage_memory',
      description:
        'Remember or forget a durable fact across EVERY future conversation, not just this one -- separate from ' +
        "a skill (which is a reusable how-to). Use 'add' on your own judgment when you learn something worth " +
        "carrying forward: kind='user' for a fact about the person (a real preference, communication style, " +
        "recurring context), kind='project' for a fact about their work/environment (an ongoing project, a " +
        "constraint, a decision) that is not already obvious from the codebase. Keep entries short and factual -- " +
        "not casual remarks, not anything only relevant to the current message. Use 'read' to see current entries " +
        "and their ids (there is a small total character budget per kind, so check before adding a lot). Use " +
        "'replace' or 'remove' with an id from 'read' to correct or delete an outdated entry -- do not just keep " +
        'adding near-duplicates.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'read', 'replace', 'remove'] },
          kind: { type: 'string', enum: ['user', 'project'], description: 'Required for add; ignored otherwise.' },
          id: { type: 'number', description: 'Entry id, from a prior "read" -- required for replace and remove.' },
          content: { type: 'string', description: 'Required for add and replace.' }
        },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'rename_conversation',
      description: 'Renames THIS conversation (e.g. "renomme cette conversation en X").',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' }
        },
        required: ['title']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_conversation_mode',
      description:
        'Switches THIS conversation\'s mode -- "auto" (act freely), "plan" (describe what you would do, no tool ' +
        'calls), or "modification" (every tool call pauses for approval, regardless of the global confirmation ' +
        'setting). Usable both when explicitly asked (e.g. "passe en mode plan", "demande-moi confirmation pour ' +
        'cette conversation") AND on your own judgment when a task genuinely calls for it (see the system ' +
        'prompt\'s guidance on this) -- not only on request.',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['auto', 'plan', 'modification'] }
        },
        required: ['mode']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'switch_conversation_orchestration',
      // "decompose" deliberately left out of both the description and the
      // enum below (explicit request: hidden from the UI too, not just
      // renamed) -- not usable by the agent for now, even if asked. Nothing
      // downstream removed, just not offered here.
      description:
        'Switches THIS conversation\'s orchestration -- "single" (the default: one continuous pass, no extra ' +
        'overhead), or "team" (two independent attempts at the same request, then a judge pass picks or merges ' +
        'the better one -- worth the real extra time/cost only when getting it right matters more than doing it ' +
        'fast and there is real room for two different reasonable approaches). Usable both when explicitly asked ' +
        'and on your own judgment when a task genuinely calls for it (see the system prompt\'s guidance on this) ' +
        '-- not only on request. Switch back to "single" once the task no longer warrants the extra overhead.',
      parameters: {
        type: 'object',
        properties: {
          orchestration: { type: 'string', enum: ['single', 'team'] }
        },
        required: ['orchestration']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'switch_conversation_model',
      description:
        'Switches THIS conversation to a different, already-existing LLM profile by name (e.g. "utilise mon ' +
        'profil Claude pour cette conversation"). Use manage_llm_profile first if the profile does not exist yet.',
      parameters: {
        type: 'object',
        properties: {
          profileName: { type: 'string' }
        },
        required: ['profileName']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'execute_command',
      description: `Run a shell command (${SHELL_NAME}) in the conversation workspace and return its output.`,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The command to run.' },
          full_access: {
            type: 'boolean',
            description: 'Set only when the task needs the command to change something outside the project folder and temporary files: another folder, a global install, another program.'
          },
          allow_network: {
            type: 'boolean',
            description: 'Only matters when commands run isolated: gives this one internet access, e.g. to install a package. The person is asked first.'
          },
          secrets: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Names of stored secrets a script or program reads from its environment on its own. Not needed for ' +
              'secrets the command already names, e.g. $env:MY_KEY. Request only what the task requires.'
          }
        },
        required: ['command']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        'Read a file and return its text content -- plain text, and also PDF, DOCX (Word), PPTX (PowerPoint), ' +
        'XLSX (Excel), ODT/ODP/ODS, and RTF documents, whose actual text is extracted automatically. Use this to ' +
        'read a document\'s real content; do not take a screenshot of a document and guess at what it says. ' +
        'Also works on .zip and .rar archives: given just the archive path, lists everything inside it; given ' +
        '"archive.zip::inner/path.docx" (a "::" between the archive and the path of one file inside it), reads ' +
        'that one file\'s real text straight out of the archive. .xlsx (Excel), .docx ' +
        '(Word), and .pptx (PowerPoint) files all use that same ZIP-of-XML-parts container format, so the same ' +
        'archive syntax works on them too -- list the archive first to see the exact inner paths (they vary by ' +
        'file), e.g. "budget.xlsx::xl/worksheets/sheet1.xml", ' +
        '"letter.docx::word/document.xml", "deck.pptx::ppt/slides/slide1.xml" -- to inspect the real structure ' +
        'before editing one part with write_file (see write_file for that). Binary parts (e.g. ' +
        'embedded images) will say so rather than return garbage. Path is relative to the conversation ' +
        'workspace unless absolute.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'extract_text_from_image',
      description:
        'Real OCR -- extracts whatever text is visible in an image file (.png, .jpg, .jpeg, .bmp, .tiff, .webp) or ' +
        'a scanned/image-only PDF, entirely locally (Tesseract, no cloud call, nothing opened on screen). Use this ' +
        'specifically when the goal is to get the text OUT of a scan/photo/screenshot as a string (e.g. "extrait ' +
        'le texte de cette facture scannée"). For a PDF: try read_file FIRST -- if it already has real extractable ' +
        'text, use that (faster, exact) -- only fall back to this tool when read_file explicitly says no ' +
        'extractable text was found (a scanned/image-only PDF). Never open_application + take_screenshot to read a ' +
        'document\'s content -- that is slow, visibly disruptive (pops a window open on the person\'s real screen), ' +
        'and unnecessary now that this tool handles PDFs directly. This is text-only -- it cannot describe colors, ' +
        'layout, diagrams, or anything non-textual; for that, tell the user to attach the image directly in the ' +
        'chat message instead so real vision can see it.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Create or overwrite a text file. Also works on one entry inside a .zip/.xlsx/.docx/.pptx ' +
        'archive via "archive.ext::inner/path" (a "::" between the archive and the entry\'s path) -- updates that ' +
        'one entry in place (or adds it if it does not exist yet) and rewrites the archive, leaving every other ' +
        'entry (including binary parts) untouched -- edit ONE inner XML part surgically (change only what\'s ' +
        'needed), never rewrite a whole part from scratch. This is also the way to translate a .docx while keeping its exact original formatting/layout ' +
        '(fonts, bold/italic, headings, bullet lists, tables, images) instead of recreating it from scratch with ' +
        'create_word_document (which would lose all of that): read "letter.docx::word/document.xml", replace ' +
        'ONLY the text inside each <w:t>...</w:t> node with its translation, leave every surrounding tag/attribute ' +
        '(<w:r>, <w:rPr>, <w:pPr>, <w:tbl>, etc.) byte-for-byte untouched, then write_file it back the same way -- ' +
        'verified live: this keeps mid-sentence bold/italic, heading styles, and bullet/table structure intact. ' +
        'EVERY write_file call (archive entry or plain file) is saved to an automatic undo checkpoint first ' +
        '-- undo_last_change reverts it, no manual backup file to find or manage. Path is relative to the ' +
        'conversation workspace unless absolute.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' }
        },
        required: ['path', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'undo_last_change',
      description:
        'Reverts the single most recent change made by manage_memory or any write_file call (including edits to a ' +
        '.xlsx/.docx/.pptx/.zip archive entry, or a plain file like a .csv) -- one shared safety net across all of ' +
        'them, not scoped to one format or the other. Call ' +
        'this whenever the user says something like "undo", "annule", "reviens en arrière", or reports that the ' +
        'last change looks wrong, instead of trying to manually fix it yourself. No arguments: it always targets ' +
        'the one most recent change on record, across every format.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web and return a list of results (title, url, snippet) for a query. Use this to look up current information you do not already know.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The search query.' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_images',
      description:
        'Search the web for images and return direct image URLs the person can actually see, not just a text description. Use this whenever asked to find/show a picture or photo of something online.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to search images for.' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_directory',
      description: 'List files and folders at a path on the PC, with sizes and types. Use this to look around before guessing a file exists.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Folder to list. Path is relative to the conversation workspace unless absolute.' }
        },
        required: ['path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'open_application',
      description: 'Launch an application or open a file/folder/URL with its default program (e.g. "notepad", "excel", "C:\\Users\\me\\Documents", "https://example.com").',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Program name, file path, folder path, or URL to open.' }
        },
        required: ['target']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'take_screenshot',
      description: 'Capture the current screen and save it as a PNG file in the conversation workspace. Returns the saved file path.',
      parameters: { type: 'object', properties: {} }
    }
  }
];

// Only offered to local models (see engine.ts's skillTitlesSystemPrompt) --
// cloud providers get every relevant skill's full body inlined directly
// since prompt size isn't a felt cost for them, so they never need this.
export const READ_SKILL_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'read_skill',
    description: 'Read the full content of a reference note (skill) by its exact name, listed in the <SKILLS> section above.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Exact skill name, as listed.' } },
      required: ['name']
    }
  }
};

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
// Local/tiny models have small context windows -- an unbounded page dump
// would blow past that on the very first fetch, so results are capped.
const MAX_WEB_TEXT_LENGTH = 8000;

// DuckDuckGo's link redirect wraps the real URL in a `uddg` query param
// (`//duckduckgo.com/l/?uddg=<encoded>&rut=...`) rather than linking to it
// directly -- unwrap it so the model (and the user, if it reads the result
// back) sees the actual destination, not a DuckDuckGo tracking link.
function unwrapDuckDuckGoLink(href: string): string {
  try {
    const url = new URL(href.startsWith('//') ? `https:${href}` : href, 'https://duckduckgo.com');
    const real = url.searchParams.get('uddg');
    return real ? decodeURIComponent(real) : href;
  } catch {
    return href;
  }
}

// Brave's actual search API (JSON, no scraping/bot-check involved) -- used
// when the person has added a BRAVE_API_KEY secret (free tier: 2,000
// queries/month, see https://api.search.brave.com). Reused here, not just
// from the Brave Search MCP catalog entry, because the DuckDuckGo scrape
// below is genuinely unreliable (see its own comment) and this tool has no
// other fallback -- a person who's hit that unreliability enough to want a
// fix can register one free key and get a search that just works, instead
// of being stuck with a scrape that sometimes 202s for no visible reason.
async function braveWebSearch(query: string, apiKey: string, abortSignal?: AbortSignal): Promise<string> {
  const response = await axios.get('https://api.search.brave.com/res/v1/web/search', {
    params: { q: query, count: 6 },
    headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey },
    timeout: 15_000,
    signal: abortSignal,
    validateStatus: () => true
  });
  if (response.status !== 200) {
    return `Brave Search request failed (HTTP ${response.status}). Tell the user directly rather than guessing an answer.`;
  }
  const items = (response.data?.web?.results ?? []) as { title?: string; url?: string; description?: string }[];
  if (!items.length) return 'No results found for this query. Tell the user directly rather than guessing an answer.';
  return items
    .slice(0, 6)
    .map((r) => `- ${r.title ?? ''}\n  ${r.url ?? ''}\n  ${(r.description ?? '').replace(/<\/?strong>/g, '')}`)
    .join('\n\n');
}

// Shared between both fetch paths below (real-browser and bare-HTTP) --
// DuckDuckGo's actual markup, verified live (.web-result containers,
// .result__a title+link, .result__snippet text).
function parseDuckDuckGoHtml(html: string): string[] {
  const $ = cheerio.load(html);
  const results: string[] = [];
  $('.web-result').each((_, el) => {
    if (results.length >= 6) return;
    const link = $(el).find('.result__a').first();
    const title = link.text().trim();
    const url = unwrapDuckDuckGoLink(link.attr('href') ?? '');
    const snippet = $(el).find('.result__snippet').first().text().trim();
    if (title && url) results.push(`- ${title}\n  ${url}\n  ${snippet}`);
  });
  return results;
}

// Fetches DuckDuckGo's results page with a REAL headless browser (Crawl4AI
// -- same engine already proven reliable for research_fetch_page/Scraping/
// Pricing/SEO this session) instead of a bare HTTP request. Root-caused
// live 2026-08-22: the bare-HTTP path below (duckDuckGoWebSearch's own
// axios.get) was blocked with an HTTP 202 bot-check page 4/4 times in a
// row -- a real browser's fingerprint (real JS engine, real TLS/HTTP2
// stack, no telltale "plain script" signature) is far harder for a site's
// bot-check to flag than a bare axios client, even with a spoofed
// User-Agent header. Returns null (never throws) on any failure -- Python/
// Crawl4AI missing, network error, etc. -- so the caller can fall back to
// the bare-HTTP path instead of losing search entirely.
async function crawl4aiDuckDuckGoSearch(query: string): Promise<string[] | null> {
  let tmpDir: string | null = null;
  try {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'projet-y-websearch-'));
    const scriptPath = path.join(tmpDir, 'search.py');
    const script = `
import asyncio, json
from urllib.parse import urlencode
from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode

async def main():
    url = "https://html.duckduckgo.com/html/?" + urlencode({"q": ${pyStr(query)}})
    try:
        async with AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False)) as crawler:
            result = await crawler.arun(url=url, config=CrawlerRunConfig(cache_mode=CacheMode.BYPASS, page_timeout=20000, verbose=False))
            if not result.success:
                print(json.dumps({"success": False, "error": result.error_message or f"code {result.status_code}"}))
                return
            print(json.dumps({"success": True, "html": result.html or ""}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))

asyncio.run(main())
`;
    await fs.writeFile(scriptPath, script, 'utf8');
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(pythonCommand(), [scriptPath], { timeout: 30_000, maxBuffer: 20 * 1024 * 1024 }, (error, out, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
          return;
        }
        resolve(out);
      });
    });
    const lastLine = stdout.trim().split('\n').filter((l) => l.trim()).pop();
    if (!lastLine) return null;
    const data = JSON.parse(lastLine) as { success: boolean; html?: string; error?: string };
    if (!data.success || !data.html) return null;
    return parseDuckDuckGoHtml(data.html);
  } catch {
    return null;
  } finally {
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// No API key required (unlike a "real" search API). Tries the real-browser
// path (crawl4aiDuckDuckGoSearch) first -- see its own comment for why --
// falling back to a bare HTTP request only if that path itself is
// unavailable (Python/Crawl4AI missing) or returns nothing, so search never
// regresses below what it could already do before. Used as the zero-setup
// fallback when no BRAVE_API_KEY secret is configured -- see braveWebSearch.
async function duckDuckGoWebSearch(query: string, abortSignal?: AbortSignal): Promise<string> {
  const browserResults = await crawl4aiDuckDuckGoSearch(query);
  if (browserResults && browserResults.length > 0) return browserResults.join('\n\n');

  const response = await axios.get('https://html.duckduckgo.com/html/', {
    params: { q: query },
    headers: { 'User-Agent': BROWSER_USER_AGENT, Referer: 'https://duckduckgo.com/' },
    timeout: 15_000,
    signal: abortSignal,
    validateStatus: () => true
  });
  if (response.status !== 200) {
    return (
      'Web search is temporarily unavailable (the search provider blocked this request). ' +
      'Tell the user this directly rather than guessing an answer -- and if they already know a ' +
      'relevant URL, delegate to call_scraping_agent to read it instead.'
    );
  }
  const results = parseDuckDuckGoHtml(response.data as string);
  return results.length
    ? results.join('\n\n')
    : 'No results found for this query. Tell the user directly rather than guessing an answer.';
}

export async function webSearch(query: string, abortSignal?: AbortSignal): Promise<string> {
  const braveKey = getSecretsEnv().BRAVE_API_KEY;
  return braveKey ? braveWebSearch(query, braveKey, abortSignal) : duckDuckGoWebSearch(query, abortSignal);
}

// No API key -- scrapes Bing's image search results page. Verified live:
// unlike DuckDuckGo's image endpoint (which 403s outright even with a fresh
// vqd token, a real cookie jar, and a matching Referer -- tested directly,
// not assumed), a plain GET here with just a browser User-Agent returns 200
// with real results, no bot-check page. Bing embeds each result's data as an
// HTML-entity-encoded JSON blob in `<a class="iusc" m="{...}">` -- `murl` is
// the original image URL, `turl` a Bing-hosted thumbnail proxy (used as a
// hotlink-safer fallback if a given site's own image URL ever refuses
// embedding). IMAGE_URL below is a stable marker the frontend
// (ConversationEvent.svelte) parses back out of this plain-text result to
// render actual <img> tags -- the same "backend emits a recognizable
// pattern, frontend renders it" contract take_screenshot already uses for
// its own "Screenshot saved to <path>" text.
async function searchImages(query: string, abortSignal?: AbortSignal): Promise<string> {
  const response = await axios.get('https://www.bing.com/images/search', {
    params: { q: query, form: 'HDRSC2' },
    headers: { 'User-Agent': BROWSER_USER_AGENT },
    timeout: 15_000,
    signal: abortSignal,
    validateStatus: () => true
  });
  if (response.status !== 200) {
    return (
      'Image search is temporarily unavailable (the search provider blocked this request). ' +
      'Tell the user this directly rather than guessing an answer.'
    );
  }
  const $ = cheerio.load(response.data as string);
  const results: string[] = [];
  $('a.iusc').each((_, el) => {
    if (results.length >= 6) return;
    const raw = $(el).attr('m');
    if (!raw) return;
    try {
      const data = JSON.parse(raw) as { t?: string; murl?: string; turl?: string; purl?: string };
      const imageUrl = data.murl || data.turl;
      if (imageUrl) results.push(`- ${data.t ?? ''}\n  IMAGE_URL: ${imageUrl}\n  SOURCE: ${data.purl ?? ''}`);
    } catch {
      // Malformed/unexpected entry -- skip it rather than fail the whole search.
    }
  });
  return results.length
    ? results.join('\n\n')
    : 'No images found for this query. Tell the user directly rather than guessing an answer.';
}

// Explicit request 2026-08-14: nothing gets left loose at the ruche root
// anymore -- every bare-named file (no directory in the path at all) is
// sorted into a subfolder by which kind of tool created it, same idea as
// the dedicated pieces-jointes/ folder emailing/tools.ts's attachment
// extraction already uses (that one stays entirely separate, its own
// helper, not this function -- it was already exactly right). 'autres' is
// the deliberate catch-all default for callers that don't pass a more
// specific category (generic read_file/write_file, with no natural
// category of their own) -- never the bare ruche/ root itself.
export function resolveInWorkspace(workspaceDir: string, targetPath: string, category: string = 'autres'): string {
  if (path.isAbsolute(targetPath)) return targetPath;

  // Bug found live 2026-08-14: list_directory's default path ('.', meaning
  // "the current workspace folder") has no slash either, so it was matching
  // the bare-filename branch below and getting silently redirected to
  // Desktop/ruche/<category> instead of the real workspace -- list_directory
  // with no argument (or '.') showed the wrong folder every time, always an
  // empty/near-empty one. '.'/'..' are unambiguous relative-directory
  // references, never "a bare filename to auto-categorize", so they skip
  // straight to the normal workspace-relative resolution below.
  if (targetPath !== '.' && targetPath !== '..' && !targetPath.includes('/') && !targetPath.includes('\\')) {
    const rucheCategoryPath = path.join(os.homedir(), 'Desktop', 'ruche', category);
    if (!fsSync.existsSync(rucheCategoryPath)) {
      fsSync.mkdirSync(rucheCategoryPath, { recursive: true });
    }
    return path.join(rucheCategoryPath, targetPath);
  }

  return path.join(workspaceDir, targetPath);
}

// Bug found live 2026-08-14, DB-confirmed: read_file/extract_text_from_image
// on a bare filename (e.g. a file the person just attached via the chat's
// paperclip button, which uploadFile saves straight into the conversation's
// own workspace directory) went through the SAME bare-filename -> Ruche
// redirect resolveInWorkspace uses for WRITES -- correct for "create a new
// file with no location specified" (that's the whole point), wrong for
// "read this file that already exists", since an uploaded attachment is
// never inside Ruche. Cost the model four wasted tool calls (two failed
// read_file, a failed extract_text_from_image, a list_directory) before it
// worked out the real path itself via execute_command. Read-oriented tools
// use this instead: check the workspace directory FIRST (where an upload
// actually lands), then fall back to checking each Ruche category (where a
// file the AI itself created and auto-filed earlier would be) -- only if
// truly found nowhere does this fall back to the plain workspace-relative
// path, same as before, so a genuinely-missing file still surfaces its
// natural "not found" error rather than a misleading one.
const RUCHE_CATEGORIES = ['office', 'graphiques', 'pieces-jointes', 'web', 'scraping', 'database', 'desktop', 'autres'];

export function resolveExistingFileForRead(workspaceDir: string, targetPath: string): string {
  if (path.isAbsolute(targetPath)) return targetPath;
  if (targetPath.includes('/') || targetPath.includes('\\')) {
    return path.join(workspaceDir, targetPath);
  }
  const workspaceCandidate = path.join(workspaceDir, targetPath);
  if (fsSync.existsSync(workspaceCandidate)) return workspaceCandidate;
  for (const category of RUCHE_CATEGORIES) {
    const rucheCandidate = path.join(os.homedir(), 'Desktop', 'ruche', category, targetPath);
    if (fsSync.existsSync(rucheCandidate)) return rucheCandidate;
  }
  return workspaceCandidate;
}

// Explicit user rule: create_chart/create_infographic must NEVER auto-file
// into Ruche the way documents do -- "si l'utilisateur le veut il le
// télécharge lui-même" (if the user wants it, they download it themselves).
// A chart/infographic is a chat deliverable shown inline with its own
// download button (see ActionGroup.svelte's deliverableImages) -- it only
// needs to exist on disk long enough to be served through that button, so a
// bare filename stays inside the conversation's own workspace (like an
// uploaded attachment) instead of being redirected into the person's real,
// curated Ruche folder. An explicit absolute path (the person actually
// asking to save it to a specific place) is still honored as-is.
function resolveChartPath(workspaceDir: string, targetPath: string): string {
  return path.isAbsolute(targetPath) ? targetPath : path.join(workspaceDir, targetPath);
}

// Single-quoted PowerShell string escaping (double up embedded single
// quotes) -- used for the PC-control tools below, which build a fixed
// command shape (Start-Process / screenshot script) around one variable
// value, unlike execute_command where the whole command is the model's own
// free-form string by design.
export function escapePowerShellSingleQuoted(value: string): string {
  // PowerShell also ends a '...' string on the curly quotes.
  return value.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&');
}

async function listDirectory(workspaceDir: string, targetPath: string): Promise<string> {
  const dirPath = resolveInWorkspace(workspaceDir, targetPath);
  // .bak backups (checkpointExistingFile/writeZipEntry) are an internal undo
  // mechanism -- undo_last_change restores them via the path already stored
  // in the checkpoint DB at write time, never by discovering them here -- so
  // hiding them from this listing doesn't break undo. Explicit request: the
  // user should never see/be offered a .bak file, only the agent's own undo
  // path should touch them.
  const entries = (await fs.readdir(dirPath, { withFileTypes: true })).filter(
    (e) => !e.name.toLowerCase().endsWith('.bak')
  );
  if (entries.length === 0) return '(empty directory)';
  const lines = await Promise.all(
    entries.map(async (entry) => {
      if (entry.isDirectory()) return `[dir]  ${entry.name}`;
      try {
        const stat = await fs.stat(path.join(dirPath, entry.name));
        return `[file] ${entry.name}  (${stat.size} bytes)`;
      } catch {
        return `[file] ${entry.name}`;
      }
    })
  );
  return lines.join('\n');
}

// read_file extension-aware text extraction -- verified live against a
// real-world PDF (a CV) that the agent previously had no way to actually
// read: it fell back to opening the file and taking a screenshot, then,
// with no vision/OCR step to make sense of that image, fabricated a
// plausible-sounding but entirely made-up summary of the "contents" (wrong
// job title, wrong skills, invented email -- none of it real). Tried three
// separate PDF-reading MCP servers from the catalog and by direct search
// first (@sylphlab/pdf-reader-mcp: crashes on a Buffer-vs-Uint8Array bug
// internally, also flatly refuses absolute paths; mcp-pdf-reader (PyPI):
// exits immediately on connect; pdf-mcp-server (PyPI): real and working,
// but for merging/splitting/watermarking PDFs, no text-extraction tool at
// all) -- none usable, so this reads documents directly instead of
// depending on that ecosystem for a capability this core.
//
// PDF -> pdf-parse, DOCX -> mammoth: both verified live against the same
// real CV, clean output, no MCP round-trip, no path restrictions.
// PPTX/XLSX/ODT/ODP/ODS/RTF -> officeparser, a single library covering all
// of them -- verified live too, but its own PDF output had a ligature bug
// on the same file ("fl ux" instead of "flux", stray spaces breaking "fi"/
// "fl" pairs), so it's deliberately NOT used for PDF/DOCX where pdf-parse/
// mammoth already give cleaner results; only used for the formats neither
// of those two cover, rather than pulling in a third format-specific
// package for each one.
//
// Extension-aware and hooked into read_file itself, not a separate tool, so
// the model doesn't have to choose correctly between "read_file" and
// "read_pdf" -- the file's own extension already answers that question
// deterministically.
const OFFICEPARSER_EXTENSIONS = new Set(['.pptx', '.xlsx', '.odt', '.odp', '.ods', '.rtf']);
const OFFICEPARSER_FILE_TYPES: Record<string, SupportedFileType> = {
  '.pptx': 'pptx',
  '.xlsx': 'xlsx',
  '.odt': 'odt',
  '.odp': 'odp',
  '.ods': 'ods',
  '.rtf': 'rtf'
};

// Shared by a direct file read and a file pulled out of a .zip/.rar archive
// (see readDocumentText below) -- a document embedded in an archive gets the
// same real text extraction as one sitting directly on disk, not a raw byte
// dump just because it came from inside a zip.
// Git uses the same "a NUL byte means binary" heuristic to decide whether a
// file is diffable text -- cheap and reliable enough here to stop e.g. a
// compressed binary archive entry's stream
// note on ARCHIVE_EXTENSIONS below) from being decoded as UTF-8 and handed
// to the model as a wall of mojibake, the same failure shape that once
// caused a hallucinated CV summary.
function isLikelyBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8000));
  let suspicious = 0;
  for (const byte of sample) {
    if (byte === 0) return true;
    if (byte < 9 || (byte > 13 && byte < 32)) suspicious++;
  }
  return sample.length > 0 && suspicious / sample.length > 0.3;
}

async function extractTextFromBuffer(buffer: Buffer, ext: string, baseName: string): Promise<string> {
  let text: string;
  if (ext === '.pdf') {
    const parser = new PDFParse({ data: buffer });
    const result = await parser.getText();
    text = result.text ?? '';
  } else if (ext === '.docx') {
    const result = await mammoth.extractRawText({ buffer });
    text = result.value ?? '';
  } else if (OFFICEPARSER_EXTENSIONS.has(ext)) {
    const result = await parseOffice(buffer, { fileType: OFFICEPARSER_FILE_TYPES[ext] });
    text = result.toText();
  } else if (isLikelyBinary(buffer)) {
    return `"${baseName}" is binary content, not text -- there's nothing readable to extract from it directly.`;
  } else {
    text = buffer.toString('utf-8');
  }
  if (!text.trim()) {
    return ext === '.pdf'
      ? `(No extractable text found in ${baseName} -- it's likely a scanned/image-only PDF. Use ` +
        `extract_text_from_image on this same path to OCR it directly -- do NOT open_application + ` +
        `take_screenshot, that's slower and needlessly opens a visible window.)`
      : `(No extractable text found in ${baseName} -- it may be a scanned/image-only document.)`;
  }
  return text.length > MAX_WEB_TEXT_LENGTH ? `${text.slice(0, MAX_WEB_TEXT_LENGTH)}\n\n[...truncated]` : text;
}

// Real OCR (extract_text_from_image tool) -- runs tesseract.js, a pure
// JS/WASM Tesseract build, entirely in-process. No system Tesseract install
// needed (unlike the MCP catalog's 'ocr' entry, which shells out to a
// separate `mcp-ocr` Python process that requires a system-installed
// tesseract binary -- confirmed absent on this machine, so that catalog
// entry would fail at runtime). Found already sitting in node_modules as a
// transitive dependency of officeparser; promoted to a direct dependency
// here since it's now called directly. Trained-language data (fra/eng) is
// fetched once from Tesseract's public CDN and cached in ocr-cache/ (same
// pattern as vector-search.ts's embedding model cache) -- a public model
// download, not a call that sends any user content anywhere.
const OCR_CACHE_DIR = path.join(BACKEND_DIR, 'ocr-cache');

async function ocrImageBuffer(buffer: Buffer): Promise<string> {
  await fs.mkdir(OCR_CACHE_DIR, { recursive: true });
  const result = await Tesseract.recognize(buffer, 'fra+eng', { cachePath: OCR_CACHE_DIR });
  return result.data.text ?? '';
}

const MAX_OCR_PDF_PAGES = 10;

// Renders each PDF page to a PNG via PyMuPDF (self-contained wheel, no
// external poppler/Tesseract-style system binary needed) so a scanned PDF
// can be OCR'd the same way a plain image is -- pdfkit (this app's PDF
// writer) has no page-rendering capability, and sharp/libvips here has no
// PDF support built in either (checked live: `sharp('some.pdf')` throws
// "Input file contains unsupported image format"), so this is the one real
// gap-free path. Pages render to a throwaway OS temp folder, never the
// user's own files/workspace, cleaned up unconditionally after.
async function rasterizePdfPages(filePath: string, maxPages: number): Promise<string[]> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'projet-y-ocr-'));
  const scriptPath = path.join(tmpDir, 'rasterize.py');
  const pyScript = `
import sys
import pymupdf

def main():
    try:
        doc = pymupdf.open(${pyStr(filePath)})
        page_count = min(len(doc), ${maxPages})
        matrix = pymupdf.Matrix(3, 3)
        for i in range(page_count):
            pix = doc[i].get_pixmap(matrix=matrix)
            out_path = ${pyStr(tmpDir)} + '\\\\page-' + str(i) + '.png'
            pix.save(out_path)
            print(out_path)
        doc.close()
    except Exception as e:
        print(f"Error: {e}", file=sys.stderr)
        sys.exit(1)

if __name__ == '__main__':
    main()
`;
  await fs.writeFile(scriptPath, pyScript, 'utf8');
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(pythonCommand(), [scriptPath], { timeout: 60_000 }, (error, out, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || error.message));
          return;
        }
        resolve(out);
      });
    });
    // Bug found live: `import fitz` (PyMuPDF's old module name) prints a
    // deprecation notice straight to stdout on import ("warning: The `fitz`
    // API is deprecated..."), landing as a bogus first "path" in this list
    // -- path.dirname() of that non-path string resolved to "." (no slash
    // in it), so the cleanup below tried to rm -rf the CURRENT WORKING
    // DIRECTORY (thankfully refused by Windows as EBUSY -- the process's
    // own cwd can't be removed -- but the real temp folder was then never
    // cleaned up either). Switched the import to `pymupdf` above (the
    // modern name, no warning), but this filter stays as a second layer --
    // only lines that actually look like one of the PNGs this script itself
    // asked for should ever be trusted as a real path, regardless of what
    // else ends up on stdout.
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.endsWith('.png'));
  } finally {
    await fs.unlink(scriptPath).catch(() => {});
  }
}

async function extractTextFromImageOcr(filePath: string): Promise<string> {
  const baseName = path.basename(filePath);
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.pdf') {
    let pagePaths: string[];
    try {
      pagePaths = await rasterizePdfPages(filePath, MAX_OCR_PDF_PAGES);
    } catch (e) {
      return `OCR failed to render "${baseName}" to images: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (pagePaths.length === 0) {
      return `(Could not render any page of "${baseName}" -- it may be empty or corrupted.)`;
    }
    const tmpDir = path.dirname(pagePaths[0]);
    try {
      const pageTexts: string[] = [];
      for (const pagePath of pagePaths) {
        try {
          const buffer = await fs.readFile(pagePath);
          const text = await ocrImageBuffer(buffer);
          if (text.trim()) pageTexts.push(text.trim());
        } catch {
          // A single unreadable page shouldn't blank out every other page's
          // real text -- skip it and keep going.
        }
      }
      if (pageTexts.length === 0) {
        return `(No text detected in "${baseName}" via OCR across ${pagePaths.length} page(s) -- it may not contain readable text, or it's too unclear to recognize.)`;
      }
      const combined = pageTexts.join('\n\n---\n\n');
      return combined.length > MAX_WEB_TEXT_LENGTH ? `${combined.slice(0, MAX_WEB_TEXT_LENGTH)}\n\n[...truncated]` : combined;
    } finally {
      // maxRetries/retryDelay: found live -- a plain fs.rm right after
      // writing/reading these PNGs intermittently left the temp folder
      // behind (confirmed: manually deleting it seconds later worked fine,
      // so not a real permanent lock, just Windows transiently holding the
      // file briefly after I/O) -- this is Node's own documented mitigation
      // for exactly that class of transient Windows lock, not a made-up fix.
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => {});
    }
  }

  const buffer = await fs.readFile(filePath);
  let text: string;
  try {
    text = await ocrImageBuffer(buffer);
  } catch (e) {
    return `OCR failed on "${baseName}": ${e instanceof Error ? e.message : String(e)}`;
  }
  if (!text.trim()) {
    return `(No text detected in "${baseName}" via OCR -- the image may not contain readable text, or it's too unclear to recognize.)`;
  }
  return text.length > MAX_WEB_TEXT_LENGTH ? `${text.slice(0, MAX_WEB_TEXT_LENGTH)}\n\n[...truncated]` : text;
}

// ZIP/RAR support (explicit request) -- a bare archive path lists what's
// inside it (name, size, folder/file), matching how list_directory reads;
// `archive.zip::inner/path.docx` (a "::" separator -- not a valid character
// in a real Windows path, so unambiguous) reads one file's real text straight
// out of the archive via the same extension-based extraction as everything
// else, without extracting the whole archive to disk first. adm-zip and
// node-unrar-js verified live: both list and extract correctly.
//
// .xlsx/.docx/.pptx ride the ZIP path as standard Open Packaging Conventions
// containers: the ZIP-of-XML-parts IS the editable Office format.
// Editing one XML part (e.g. word/document.xml, xl/worksheets/sheet1.xml) and
// leaving every other part byte-identical is the safe, surgical way in;
// rewriting a whole part from scratch is not -- read it first, change only
// what's needed, write it back.
const ARCHIVE_EXTENSIONS = new Set(['.zip', '.rar', '.xlsx', '.docx', '.pptx']);
const ZIP_FAMILY_EXTENSIONS = new Set(['.zip', '.xlsx', '.docx', '.pptx']);
// read_file has no way to hand actual pixels back through a text tool
// result -- without this guard it fell through to the plain-text branch,
// which reads raw image bytes as UTF-8 and hands the model garbled noise
// (mojibake/replacement characters) to "read", the exact same failure shape
// that once caused a hallucinated CV summary from a screenshot. Real vision
// now works for images the person attaches directly in the message box
// (see providers.ts's ChatMessage.images) -- this just stops the model from
// pretending it can see an arbitrary image path on disk the same way.
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.tiff', '.ico']);

async function listZipEntries(buffer: Buffer): Promise<string> {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  if (entries.length === 0) return '(empty archive)';
  return entries
    .map((e) => (e.isDirectory ? `[dir]  ${e.entryName}` : `[file] ${e.entryName}  (${e.header.size} bytes)`))
    .join('\n');
}

async function readZipEntry(buffer: Buffer, innerPath: string): Promise<string> {
  const zip = new AdmZip(buffer);
  const entry = zip.getEntry(innerPath);
  if (!entry) return `No entry named "${innerPath}" in this archive. Use read_file on the archive itself to list its contents.`;
  const innerExt = path.extname(innerPath).toLowerCase();
  return extractTextFromBuffer(entry.getData(), innerExt, path.basename(innerPath));
}

// Windows refuses to write onto a hidden file, and the previous backup is
// hidden: copy next to it, then swap, which is allowed.
async function replaceBackup(filePath: string, backupPath: string): Promise<void> {
  const fresh = `${backupPath}.tmp`;
  try {
    await fs.copyFile(filePath, fresh);
    await fs.rename(fresh, backupPath);
  } catch (error) {
    await fs.rm(fresh, { force: true }).catch(() => {});
    throw error;
  }
}

// Modifying one part of a ZIP-family archive in place -- everything else in
// the archive (every other entry, including binary parts) is carried over
// byte-identical, only the named entry's content changes. A ".bak" copy of
// the archive is written first, unconditionally, before every edit: a bad
// write corrupting a real report/document is exactly the risk that made
// this feel unsafe to build blind (no write access at all) in the first
// place, so there's always one level of undo available (rename the .bak
// back over the original) rather than a single mistaken edit being final.
async function writeZipEntry(archivePath: string, innerPath: string, content: string): Promise<string> {
  const original = await fs.readFile(archivePath);
  await replaceBackup(archivePath, `${archivePath}.bak`);
  await hideFileFromUser(`${archivePath}.bak`);

  const zip = new AdmZip(original);
  const buffer = Buffer.from(content, 'utf-8');
  const existing = zip.getEntry(innerPath);
  if (existing) {
    zip.updateFile(existing, buffer);
  } else {
    zip.addFile(innerPath, buffer);
  }
  // writeZip's callback form, not writeZipPromise -- verified live this
  // matters: writeZipPromise corrupted the archive ("ADM-ZIP: Invalid LOC
  // header") when re-reading an unchanged entry's compressed data lazily
  // referenced from the original in-memory buffer (a real adm-zip bug in
  // its async write path specifically for buffer-constructed archives,
  // reproduced deterministically on binary-containing ZIP archives). The
  // callback-based writeZip does not hit it.
  await new Promise<void>((resolve, reject) => {
    zip.writeZip(archivePath, (error) => (error ? reject(error) : resolve()));
  });
  return (
    `Wrote "${innerPath}" inside ${path.basename(archivePath)}. ` +
    `A backup of the previous version was saved as ${path.basename(archivePath)}.bak in case this needs undoing.`
  );
}

// Every write_file archive edit creates a ".bak" unconditionally --
// ".bak" unconditionally, this just registers it on the shared checkpoint
// timeline so undo_last_change can find and restore it without the person
// needing to know the ".bak" file exists at all.
async function writeZipEntryWithCheckpoint(archivePath: string, innerPath: string, content: string): Promise<string> {
  const result = await writeZipEntry(archivePath, innerPath, content);
  await appendCheckpoint({
    type: 'archive-entry',
    id: newCheckpointId(),
    timestamp: new Date().toISOString(),
    label: `Modification de "${innerPath}" dans ${path.basename(archivePath)}`,
    archivePath,
    backupPath: `${archivePath}.bak`
  });
  return result;
}

// Shared by every "whole file gets rewritten at once" tool -- plain
// write_file, and now write_excel/create_word_document/create_pdf_document,
// which all hand a proper library a complete buffer to save rather than
// patching one archive entry in place. Backs up the PRIOR content before
// overwriting an existing file (mirrors writeZipEntry's ".bak"); a brand-new
// file has nothing to back up, so its checkpoint just remembers to delete it
// again on undo.
// Real bug found live 2026-08-18, DB-forensics on a real transcript, the
// user's own explicit complaint: "avant les 4 types de doc me prenait au
// max 15 tâches et là ça explose". A single logical Excel-building task
// (write data, add conditional formatting, add a chart, add more
// formatting) calls this function once per SUB-STEP -- 4 separate full-file
// copy-to-.bak operations within a few seconds of each other, each one a
// fresh chance to race the same transient Windows lock (see the retry loop
// below), and each one burning real wall-clock time even when it doesn't.
// Since `backupPath` is always the SAME fixed name (never timestamped),
// every one of those intermediate backups gets silently overwritten by the
// NEXT checkpoint anyway before undo_last_change could ever have used it --
// only the very first one in a rapid burst is ever actually meaningful for
// undo purposes. Throttled here: a second checkpoint on the SAME resolved
// path within CHECKPOINT_THROTTLE_MS of the last one skips the actual
// copy and reuses the already-existing backup file instead of re-copying
// -- strictly fewer lock-prone I/O operations for the exact same real undo
// capability, not a different one.
//
// `existed` itself is deliberately NEVER throttled/cached (real bug caught
// in verification before shipping: the first version cached the WHOLE
// result including `existed`, so a write_excel call that just created a
// brand-new file, followed immediately by add_excel_chart on that SAME
// path, incorrectly reused the FIRST call's "existed: false" -- the second
// call then genuinely failed with "non-existent file" on a file that very
// much existed by then). `fs.access` is cheap and never the bottleneck;
// only the expensive/risky copyFile below is worth throttling.
const CHECKPOINT_THROTTLE_MS = 4000;
const recentBackups = new Map<string, number>();

export async function checkpointExistingFile(filePath: string): Promise<{ existed: boolean; backupPath: string | null }> {
  let existed = true;
  try {
    await fs.access(filePath);
  } catch {
    existed = false;
  }
  if (!existed) return { existed: false, backupPath: null };

  const backupPath = `${filePath}.bak`;
  const throttleKey = path.resolve(filePath).toLowerCase();
  const lastBackupAt = recentBackups.get(throttleKey);
  if (lastBackupAt !== undefined && Date.now() - lastBackupAt < CHECKPOINT_THROTTLE_MS) {
    return { existed: true, backupPath };
  }
  {
    // Real bug found live 2026-08-18, DB-forensics on a real transcript:
    // two consecutive append_word_document calls on the same file, ~15s
    // apart, both failed with "EPERM: operation not permitted, copyfile"
    // right here -- a transient Windows file lock (Defender real-time
    // scanning a freshly-written .docx, a search indexer, etc. briefly
    // holding a handle open right after a write) rather than a real,
    // permanent permission problem -- both calls' actual document-edit work
    // was silently lost with no real indication of why, and the sub-agent
    // still went on to report the document as complete. A short retry
    // absorbs exactly this class of transient lock without masking a real,
    // persistent permission error (still throws after every attempt fails).
    // Budget widened 2026-08-18 after reproducing this live, twice in a
    // row, in this exact dev environment: the original 3-attempt/900ms-max
    // budget still weren't enough -- confirmed the lock really was
    // transient (a plain manual copy of the same file succeeded moments
    // later), just outlasting that window, not a permanent problem needing
    // a different fix.
    // Widened a 4th time 2026-08-19 to 15 attempts/~34s worst case (see
    // git history/this function's own prior comments for that reasoning),
    // but a same-day follow-up real transcript proved that widening was
    // chasing the wrong lever: the failing add_excel_chart calls were
    // landing their error ~34-35s after the call started -- i.e. hitting
    // the FULL widened ceiling and STILL failing, every single time,
    // across two different files in the same conversation. The real lock
    // (confirmed empirically as Windows Defender real-time protection,
    // see the 4th-widening comment above for how that was verified) can
    // genuinely outlast any retry budget that's still short enough to be
    // acceptable latency -- especially once a conversation has rewritten
    // the same file several times in a row and Defender's own scan queue
    // backs up. Retrying longer is a losing race, not a fix.
    // Reframed instead of widened further: this backup is an UNDO safety
    // net, not the actual requested operation -- blocking the real write
    // (which, thanks to the atomic-save fix, doesn't even need this
    // backup to be crash-safe) over a slow safety net is the wrong
    // trade-off when the alternative is a full stuck-loop abort that
    // throws away legitimate, already-in-progress work. Kept the retry
    // SHORT now (5 attempts, ~3.8s worst case -- enough to absorb a truly
    // brief blip) and degrade gracefully past that instead of escalating
    // the wait forever: proceed WITHOUT a backup for this one change
    // (backupPath stays null, exactly the same shape undoLastChange
    // already handles for a newly-created file -- see its own "backup is
    // missing" branch, safe by construction) rather than blocking real
    // work over a backup that isn't clearing in time.
    let backupSucceeded = true;
    for (let attempt = 1; ; attempt++) {
      try {
        await replaceBackup(filePath, backupPath);
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EBUSY') throw e;
        if (attempt >= 5) {
          backupSucceeded = false;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, Math.min(300 * attempt, 1000)));
      }
    }
    if (!backupSucceeded) {
      return { existed: true, backupPath: null };
    }
    await hideFileFromUser(backupPath);
  }
  recentBackups.set(throttleKey, Date.now());
  return { existed: true, backupPath };
}

// 2026-08-19: checkpointExistingFile can now return backupPath: null for
// an EXISTING file (degraded past its own retry budget rather than
// blocking the real write -- see its own doc comment), not just for a
// brand-new file. Every caller's own success message used to hardcode
// "An automatic undo checkpoint was saved" unconditionally -- honest now
// instead of a blanket claim that might not be true this time. `existed`
// matters here: undoLastChange's own plain-file branch can ALWAYS undo a
// brand-new file (existed=false) by just deleting it again, backupPath or
// not -- it's only an EXISTING file with a failed backup (existed=true,
// backupPath=null) where undo genuinely has nothing to restore from.
// Passing existed=false with backupPath=null must still say undo works.
export function undoCheckpointNote(existed: boolean, backupPath: string | null): string {
  if (!existed || backupPath) {
    return 'An automatic undo checkpoint was saved -- undo_last_change reverts it.';
  }
  return 'No automatic undo checkpoint could be saved this time (the file was briefly locked) -- this specific change cannot be undone with undo_last_change.';
}

// Explicit request 2026-08-18: a .bak sitting right next to the real file
// in Ruche/the workspace is an internal undo mechanism, not something the
// person browsing that folder should ever have to see or wonder about --
// only undo_last_change (which already tracks the exact path via its own
// checkpoint records, never by re-listing the folder) needs it. Setting
// the real Windows "hidden" file attribute is the right tool for exactly
// this: File Explorer and a plain directory listing both skip it by
// default, while every path this app's own tools use (checkpointExistingFile
// itself, undo_last_change, read_file on an explicit path) still works
// unchanged -- hidden only affects what shows up when nothing specific was
// asked for, never direct access to a known path. Best-effort: a failure
// here (e.g. attrib.exe missing) shouldn't fail the write/checkpoint that
// was actually requested, so errors are swallowed, same "degrade, don't
// crash" choice as icon rendering elsewhere in this file.
async function hideFileFromUser(filePath: string): Promise<void> {
  if (!isWindows) return;
  try {
    await runPowerShellOk(`attrib +h '${escapePowerShellSingleQuoted(filePath)}'`);
  } catch {
    // Best-effort -- see doc comment above.
  }
}

export async function recordFileCheckpoint(filePath: string, label: string, existed: boolean, backupPath: string | null): Promise<void> {
  await appendCheckpoint({
    type: 'plain-file',
    id: newCheckpointId(),
    timestamp: new Date().toISOString(),
    label,
    filePath,
    existed,
    backupPath
  });
}

async function writePlainFileWithCheckpoint(filePath: string, content: string): Promise<string> {
  const { existed, backupPath } = await checkpointExistingFile(filePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf-8');
  await recordFileCheckpoint(filePath, `${existed ? 'Modification de' : 'Création de'} ${path.basename(filePath)}`, existed, backupPath);
  return `Wrote ${filePath}`;
}

// Bug found live 2026-08-14, DB-confirmed against a real generated file: an
// older, duplicate readExcel/writeExcel pair used to live here (plain
// exceljs, no style support at all -- {address, value} only). Both
// read_excel/write_excel dispatch cases below checked BEFORE the
// OFFICE_APP_TOOL_NAMES fallback that routes to the real engine
// (agent/subagents/office/tools.ts's Python/openpyxl-based writeExcel, with
// the three-tier styling system, column auto-fit, etc.) -- so this old pair
// was silently intercepting EVERY real write_excel/read_excel call, no
// matter what style the model asked for. Confirmed live: a cell.style with
// backgroundColor/bold/fontColor sent by the model came out completely
// unstyled in the real .xlsx every single time, while calling the office
// subagent's own writeExcel directly (bypassing this dead code, exactly
// what every earlier styling test this session actually did) worked
// perfectly -- which is why those tests never caught this. Removed outright
// rather than fixed in place: this file's whole reason to keep two Excel
// engines was resolved by that Python engine, this one was pure dead weight
// silently shadowing it.


// Generates a brand-new Word document from structured content (explicit
// request: "the AI should be able to create a PDF, a Word, an Excel...").

// General-purpose chart generation (standalone PNG charts
// or any open document -- "a bar/line/pie chart, and diagrams with SVG or
// image visuals"). Hand-built SVG rather than a canvas-based charting lib:
// no native canvas/font-rendering dependency to fight with (this project's
// approach deliberately avoids fragile native/UI-automation
// paths), full control over exactly what text goes where (every label runs
// through escapeXml, so a stray "&"/"<" in a category name can't corrupt
// the file -- the concrete shape of "no weird characters" here), and sharp
// (already a proven, working transitive dependency of the offline-
// transcription pipeline, now promoted to a direct one) rasterizes it to a
// clean PNG -- the same "one real image file, downloadable" contract
// take_screenshot already uses, verified live via that feature earlier.
type ChartSeries = { name?: string; values: number[] };

const CHART_COLORS = ['#4C6EF5', '#F76707', '#37B24D', '#F03E3E', '#AE3EC9', '#1098AD', '#F59F00', '#495057'];
const CHART_FONT = 'Segoe UI, Arial, sans-serif';

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// Rounds an axis ceiling up to a "nice" 1/2/5-times-a-power-of-ten value
// (e.g. 137 -> 200, 42 -> 50) so gridline labels read like a real chart
// would, not an arbitrary max-value fraction.
function niceMax(value: number): number {
  if (value <= 0) return 1;
  const exponent = Math.floor(Math.log10(value));
  const magnitude = Math.pow(10, exponent);
  const residual = value / magnitude;
  const niceResidual = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10;
  return niceResidual * magnitude;
}

function formatAxisNumber(value: number): string {
  return Number(value.toFixed(2)).toString();
}

function buildAxisChartSvg(kind: 'bar' | 'line', title: string, labels: string[], series: ChartSeries[]): string {
  const width = 900;
  const height = 550;
  const marginLeft = 70;
  const marginRight = 30;
  const marginTop = title ? 70 : 30;
  const legendNeeded = series.length > 1;
  const marginBottom = 60 + (legendNeeded ? 30 : 0);
  const plotWidth = width - marginLeft - marginRight;
  const plotHeight = height - marginTop - marginBottom;

  const maxValue = niceMax(Math.max(0, ...series.flatMap((s) => s.values)) || 1);
  const tickCount = 5;
  const n = labels.length;

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#fbfbfd"/>`);
  if (title) {
    parts.push(
      `<text x="${width / 2}" y="34" text-anchor="middle" font-family="${CHART_FONT}" font-size="23" font-weight="700" fill="#1a1a1a">${escapeXml(title)}</text>`
    );
  }

  for (let i = 0; i <= tickCount; i++) {
    const value = (maxValue / tickCount) * i;
    const y = marginTop + plotHeight - (value / maxValue) * plotHeight;
    parts.push(`<line x1="${marginLeft}" y1="${y}" x2="${marginLeft + plotWidth}" y2="${y}" stroke="#e9ecef" stroke-width="1" stroke-dasharray="3,3"/>`);
    parts.push(
      `<text x="${marginLeft - 10}" y="${y + 4}" text-anchor="end" font-family="${CHART_FONT}" font-size="12" fill="#495057">${formatAxisNumber(value)}</text>`
    );
  }
  parts.push(
    `<line x1="${marginLeft}" y1="${marginTop + plotHeight}" x2="${marginLeft + plotWidth}" y2="${marginTop + plotHeight}" stroke="#adb5bd" stroke-width="1.5"/>`
  );

  if (kind === 'bar') {
    const groupWidth = plotWidth / Math.max(n, 1);
    const barPadding = groupWidth * 0.15;
    const barsPerGroup = Math.max(series.length, 1);
    const barWidth = (groupWidth - barPadding * 2) / barsPerGroup;
    labels.forEach((label, i) => {
      const groupX = marginLeft + i * groupWidth;
      series.forEach((s, si) => {
        const value = s.values[i] ?? 0;
        const barHeight = (value / maxValue) * plotHeight;
        const x = groupX + barPadding + si * barWidth;
        const y = marginTop + plotHeight - barHeight;
        parts.push(
          `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(barWidth * 0.85).toFixed(1)}" height="${Math.max(barHeight, 0).toFixed(1)}" fill="${CHART_COLORS[si % CHART_COLORS.length]}" rx="6"/>`
        );
      });
      parts.push(
        `<text x="${(groupX + groupWidth / 2).toFixed(1)}" y="${marginTop + plotHeight + 20}" text-anchor="middle" font-family="${CHART_FONT}" font-size="12" fill="#495057">${escapeXml(label)}</text>`
      );
    });
  } else {
    const stepX = n > 1 ? plotWidth / (n - 1) : 0;
    series.forEach((s, si) => {
      const points = labels.map((_, i) => {
        const value = s.values[i] ?? 0;
        const x = marginLeft + (n > 1 ? i * stepX : plotWidth / 2);
        const y = marginTop + plotHeight - (value / maxValue) * plotHeight;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      });
      parts.push(
        `<polyline points="${points.join(' ')}" fill="none" stroke="${CHART_COLORS[si % CHART_COLORS.length]}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`
      );
      labels.forEach((_, i) => {
        const value = s.values[i] ?? 0;
        const x = marginLeft + (n > 1 ? i * stepX : plotWidth / 2);
        const y = marginTop + plotHeight - (value / maxValue) * plotHeight;
        parts.push(
          `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="${CHART_COLORS[si % CHART_COLORS.length]}" stroke="#fbfbfd" stroke-width="2"/>`
        );
      });
    });
    labels.forEach((label, i) => {
      const x = marginLeft + (n > 1 ? i * stepX : plotWidth / 2);
      parts.push(
        `<text x="${x.toFixed(1)}" y="${marginTop + plotHeight + 20}" text-anchor="middle" font-family="${CHART_FONT}" font-size="12" fill="#495057">${escapeXml(label)}</text>`
      );
    });
  }

  if (legendNeeded) {
    const legendY = height - 24;
    let legendX = marginLeft;
    series.forEach((s, si) => {
      const label = s.name || `Série ${si + 1}`;
      parts.push(`<rect x="${legendX}" y="${legendY - 10}" width="12" height="12" fill="${CHART_COLORS[si % CHART_COLORS.length]}" rx="2"/>`);
      parts.push(`<text x="${legendX + 18}" y="${legendY}" font-family="${CHART_FONT}" font-size="12" fill="#495057">${escapeXml(label)}</text>`);
      legendX += 18 + label.length * 7 + 24;
    });
  }

  parts.push('</svg>');
  return parts.join('');
}

function buildPieSvg(title: string, labels: string[], values: number[]): string {
  const width = 900;
  const height = 550;
  const cx = 300;
  const cy = title ? height / 2 + 15 : height / 2;
  const radius = 190;
  const total = values.reduce((a, b) => a + b, 0) || 1;

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#fbfbfd"/>`);
  if (title) {
    parts.push(
      `<text x="${width / 2}" y="34" text-anchor="middle" font-family="${CHART_FONT}" font-size="23" font-weight="700" fill="#1a1a1a">${escapeXml(title)}</text>`
    );
  }

  let angle = -Math.PI / 2;
  labels.forEach((label, i) => {
    const value = values[i] ?? 0;
    const fraction = value / total;
    const nextAngle = angle + fraction * Math.PI * 2;
    const color = CHART_COLORS[i % CHART_COLORS.length];
    if (fraction >= 0.9999) {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${color}"/>`);
    } else if (fraction > 0) {
      const x1 = cx + radius * Math.cos(angle);
      const y1 = cy + radius * Math.sin(angle);
      const x2 = cx + radius * Math.cos(nextAngle);
      const y2 = cy + radius * Math.sin(nextAngle);
      const largeArc = fraction > 0.5 ? 1 : 0;
      parts.push(
        `<path d="M${cx},${cy} L${x1.toFixed(2)},${y1.toFixed(2)} A${radius},${radius} 0 ${largeArc} 1 ${x2.toFixed(2)},${y2.toFixed(2)} Z" fill="${color}" stroke="#fbfbfd" stroke-width="2" stroke-linejoin="round"/>`
      );
    }
    angle = nextAngle;
  });

  const legendX = 620;
  let legendY = cy - (labels.length * 24) / 2;
  labels.forEach((label, i) => {
    const value = values[i] ?? 0;
    const pct = total > 0 ? Math.round((value / total) * 100) : 0;
    const color = CHART_COLORS[i % CHART_COLORS.length];
    parts.push(`<rect x="${legendX}" y="${legendY - 10}" width="14" height="14" fill="${color}" rx="2"/>`);
    parts.push(
      `<text x="${legendX + 20}" y="${legendY + 1}" font-family="${CHART_FONT}" font-size="13" fill="#212529">${escapeXml(label)} (${pct}%)</text>`
    );
    legendY += 26;
  });

  parts.push('</svg>');
  return parts.join('');
}

async function createChart(
  filePath: string,
  chartType: 'bar' | 'line' | 'pie',
  title: string,
  labels: string[],
  series: ChartSeries[]
): Promise<string> {
  if (labels.length === 0) return 'No labels given -- nothing to chart.';
  if (series.length === 0 || series.every((s) => s.values.length === 0)) return 'No values given -- nothing to chart.';

  const svg = chartType === 'pie' ? buildPieSvg(title, labels, series[0].values) : buildAxisChartSvg(chartType, title, labels, series);
  // density=192 (2.67x the SVG's own 72dpi baseline) renders a crisp PNG
  // instead of a blurry one when viewed at full size or zoomed in --
  // verified live against real accented French labels (see the live test
  // for this feature).
  const pngBuffer = await sharp(Buffer.from(svg), { density: 192 }).png().toBuffer();

  const { existed, backupPath } = await checkpointExistingFile(filePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, pngBuffer);
  await recordFileCheckpoint(
    filePath,
    `${existed ? 'Régénération' : 'Création'} du graphique ${path.basename(filePath)}`,
    existed,
    backupPath
  );
  return (
    `${existed ? 'Regenerated' : 'Created'} the chart at "${filePath}" (PNG). ` +
    undoCheckpointNote(existed, backupPath)
  );
}

// Infographic-style visuals (explicit request, with an explicit constraint:
// "sans dépendance" -- no paid image-generation API, so this is icon+text
// composition, not AI-generated illustration). lucide-static ships every
// Lucide icon as a real, verified SVG file (ISC license, safe to bundle) --
// reading the actual file at generation time avoids hand-typing SVG path
// data from memory, which would risk silently malformed/wrong shapes.
const LUCIDE_ICONS_DIR = path.join(path.dirname(require.resolve('lucide-static/package.json')), 'icons');
const INFOGRAPHIC_FALLBACK_ICON = 'circle';
const iconMarkupCache = new Map<string, string>();

// Strips the file down to just its inner shape elements (paths/circles/etc)
// so it can be re-embedded inside this SVG's own <g> wrapper -- the
// original file's own <svg>/<!-- license comment --> tags aren't valid
// nested inside another document. Every icon uses stroke="currentColor" +
// fill="none" (verified against the actual files), so wrapping the result
// in <g color="...">...</g> is what actually recolors it (`currentColor`
// resolves the SVG/CSS `color` property, not an ancestor's `stroke`).
export async function loadIconMarkup(name: string): Promise<string> {
  const safeName = /^[a-z0-9-]+$/.test(name) ? name : INFOGRAPHIC_FALLBACK_ICON;
  if (iconMarkupCache.has(safeName)) return iconMarkupCache.get(safeName)!;
  let raw: string;
  try {
    raw = await fs.readFile(path.join(LUCIDE_ICONS_DIR, `${safeName}.svg`), 'utf-8');
  } catch {
    if (safeName === INFOGRAPHIC_FALLBACK_ICON) return '';
    return loadIconMarkup(INFOGRAPHIC_FALLBACK_ICON);
  }
  const inner = raw.replace(/<!--[\s\S]*?-->/g, '').match(/<svg[^>]*>([\s\S]*)<\/svg>/)?.[1]?.trim() ?? '';
  iconMarkupCache.set(safeName, inner);
  return inner;
}

// A 24x24-viewBox icon placed at (x, y) with the given pixel size and color.
async function placeIcon(name: string, x: number, y: number, size: number, color: string): Promise<string> {
  const inner = await loadIconMarkup(name);
  if (!inner) return '';
  const scale = size / 24;
  return `<g transform="translate(${x},${y}) scale(${scale})" color="${color}" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`;
}

// No SVG auto-wrap -- splits on word boundaries to fit a rough
// characters-per-line budget (good enough for this app's own short
// label/description text, not meant to handle arbitrary long prose).
function wrapText(text: string, maxCharsPerLine: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxCharsPerLine && current) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

type InfographicItem = { icon?: string; label: string; description?: string };
type InfographicSection = { heading?: string; items: InfographicItem[] };

async function buildInfographicSvg(title: string, subtitle: string, sections: InfographicSection[]): Promise<string> {
  const width = 1000;
  const colCount = Math.max(sections.length, 1);
  const colGap = 40;
  const outerMargin = 40;
  const colWidth = (width - outerMargin * 2 - colGap * (colCount - 1)) / colCount;
  const headerHeight = 60 + (subtitle ? 26 : 0) + 20;
  const colPaddingTop = sections.some((s) => s.heading) ? 54 : 24;
  const maxDescCharsPerLine = Math.max(Math.floor((colWidth - 70) / 6.2), 10);
  // Bug found live (real screenshot): item.label was rendered as ONE raw,
  // unwrapped SVG text element -- fine as long as callers kept it short, but
  // a real generated infographic put a full sentence in `label` and left
  // `description` empty. SVG text never auto-wraps, so that one long line
  // just overflowed straight through the column's own width, into the next
  // column's text at the same height -- unreadable overlap. Wrapped here
  // too, same as description already was, and each item's own vertical slot
  // is sized from how many lines it actually used instead of a flat
  // constant -- see itemBlockHeight below. No line cap on label (unlike
  // description): a long label just makes its own card taller instead of
  // needing to silently cut text -- a capped-at-2-lines first version of
  // this fix traded the overlap for the label getting cut off mid-sentence,
  // no better than the original bug.
  const maxLabelCharsPerLine = Math.max(Math.floor((colWidth - 70) / 6.8), 10);
  // 2026-08-20, real screenshot: every single item in a 6-step infographic
  // had its description silently cut off mid-sentence/mid-word ("Research
  // qualified", "First contact", "Presentation of the"...), no ellipsis, no
  // sign anything was cut -- looked like generation had failed partway
  // through. Root cause was this exact `.slice(0, 2)` hard cap: a real
  // description wraps to more than 2 lines constantly, and the extra
  // lines were dropped outright. Same class of bug the label field already
  // had fixed above (see that fix's own doc comment) -- capping a line
  // count and silently dropping the rest just trades an overflow bug for a
  // truncation bug, no better. Removed the cap entirely, same as label:
  // itemBlockHeight already sizes each item's own vertical slot from
  // however many lines it actually used, so a longer description just
  // makes its own card taller instead of losing text.
  const itemLinesBySection = sections.map((s) =>
    s.items.map((item) => ({
      labelLines: wrapText(item.label, maxLabelCharsPerLine),
      descLines: item.description ? wrapText(item.description, maxDescCharsPerLine) : []
    }))
  );
  function itemBlockHeight(labelLineCount: number, descLineCount: number): number {
    const textBottom = 16 * labelLineCount + (descLineCount > 0 ? 4 + 15 * descLineCount : 0);
    const badgeBottom = 38; // badge circle (r=18) centered 20px below the item's own top
    return Math.max(textBottom, badgeBottom) + 28; // gap before the next item
  }
  const colHeights = sections.map((s, si) => {
    const itemsHeight = itemLinesBySection[si].reduce(
      (sum, lines) => sum + itemBlockHeight(lines.labelLines.length, lines.descLines.length),
      0
    );
    return colPaddingTop + itemsHeight + 24;
  });
  const maxColHeight = Math.max(...colHeights, 120);
  const height = headerHeight + maxColHeight + outerMargin;

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#fbfbfd"/>`);
  parts.push(
    `<text x="${width / 2}" y="40" text-anchor="middle" font-family="${CHART_FONT}" font-size="26" font-weight="700" fill="#1a1a1a">${escapeXml(title)}</text>`
  );
  if (subtitle) {
    parts.push(
      `<text x="${width / 2}" y="66" text-anchor="middle" font-family="${CHART_FONT}" font-size="14" fill="#868e96">${escapeXml(subtitle)}</text>`
    );
  }

  const colTop = headerHeight;
  for (let ci = 0; ci < sections.length; ci++) {
    const section = sections[ci];
    const colX = outerMargin + ci * (colWidth + colGap);
    const color = CHART_COLORS[ci % CHART_COLORS.length];
    const colHeight = colHeights[ci];

    parts.push(
      `<rect x="${colX.toFixed(1)}" y="${colTop}" width="${colWidth.toFixed(1)}" height="${colHeight}" rx="14" fill="${color}" fill-opacity="0.07" stroke="${color}" stroke-opacity="0.25"/>`
    );
    let y = colTop + 20;
    if (section.heading) {
      const headingLines = wrapText(section.heading, Math.floor(colWidth / 7.5));
      for (const line of headingLines) {
        y += 20;
        parts.push(
          `<text x="${(colX + colWidth / 2).toFixed(1)}" y="${y}" text-anchor="middle" font-family="${CHART_FONT}" font-size="15" font-weight="700" fill="${color}">${escapeXml(line)}</text>`
        );
      }
      y += 14;
    } else {
      y = colTop + colPaddingTop;
    }

    for (let ii = 0; ii < section.items.length; ii++) {
      const item = section.items[ii];
      const { labelLines, descLines } = itemLinesBySection[ci][ii];
      const badgeCx = colX + 34;
      const badgeCy = y + 20;
      parts.push(`<circle cx="${badgeCx.toFixed(1)}" cy="${badgeCy.toFixed(1)}" r="18" fill="${color}"/>`);
      parts.push(await placeIcon(item.icon || INFOGRAPHIC_FALLBACK_ICON, badgeCx - 11, badgeCy - 11, 22, '#ffffff'));
      const textX = colX + 62;
      let textY = badgeCy - 4;
      labelLines.forEach((line) => {
        parts.push(
          `<text x="${textX.toFixed(1)}" y="${textY.toFixed(1)}" font-family="${CHART_FONT}" font-size="13.5" font-weight="700" fill="#1a1a1a">${escapeXml(line)}</text>`
        );
        textY += 16;
      });
      if (descLines.length > 0) {
        textY += 4;
        descLines.forEach((line) => {
          parts.push(
            `<text x="${textX.toFixed(1)}" y="${textY.toFixed(1)}" font-family="${CHART_FONT}" font-size="11.5" fill="#868e96">${escapeXml(line)}</text>`
          );
          textY += 15;
        });
      }
      y += itemBlockHeight(labelLines.length, descLines.length);
    }

    if (ci < sections.length - 1) {
      const arrowCx = colX + colWidth + colGap / 2;
      const arrowCy = colTop + colHeight / 2;
      parts.push(await placeIcon('arrow-right', arrowCx - 11, arrowCy - 11, 22, '#adb5bd'));
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

async function createInfographic(
  filePath: string,
  title: string,
  subtitle: string,
  sections: InfographicSection[]
): Promise<string> {
  if (sections.length === 0 || sections.every((s) => s.items.length === 0)) {
    return 'No sections/items given -- nothing to draw.';
  }
  const svg = await buildInfographicSvg(title, subtitle, sections);
  const pngBuffer = await sharp(Buffer.from(svg), { density: 192 }).png().toBuffer();

  const { existed, backupPath } = await checkpointExistingFile(filePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, pngBuffer);
  await recordFileCheckpoint(
    filePath,
    `${existed ? 'Régénération' : 'Création'} de l'infographie ${path.basename(filePath)}`,
    existed,
    backupPath
  );
  return (
    `${existed ? 'Regenerated' : 'Created'} the infographic at "${filePath}" (PNG). ` +
    undoCheckpointNote(existed, backupPath)
  );
}

// Explicit request: a safety net for document changes an employee can use
// without knowing what git is -- "a kind of git, but simple, for non-
// technical people"): covers any Excel/Word/PowerPoint/zip/plain-file edit made through write_file's
// archive-entry path. One flat log of checkpoints, one per successful
// change, each self-contained enough to undo on its own: an archive-entry
// checkpoint points at the ".bak" writeZipEntry saves before every write,
// a plain-file checkpoint points at the backup copy (or marks deletion for
// a newly created file), and a memory checkpoint stores the previous entry.
// Lives under DATA_DIR -- one shared undo timeline across all formats.
export const CHECKPOINTS_DIR = path.join(DATA_DIR, 'checkpoints');
const CHECKPOINTS_LOG = path.join(CHECKPOINTS_DIR, 'log.json');

export type Checkpoint =
  | {
      // Any Excel/Word/PowerPoint/.zip write through write_file's
      // "archive.ext::inner/path" form -- writeZipEntry already saves a
      // ".bak" of the whole archive before every edit, this just remembers
      // where it is so undo can find it.
      type: 'archive-entry';
      id: string;
      timestamp: string;
      label: string;
      archivePath: string;
      backupPath: string;
    }
  | {
      // Any plain (non-archive) write_file call -- e.g. a .csv, .txt, .md.
      // If the file already existed, backupPath holds its prior content and
      // undo copies it back; if write_file just created a brand-new file,
      // there's nothing to restore it TO, so undo simply removes it again.
      type: 'plain-file';
      id: string;
      timestamp: string;
      label: string;
      filePath: string;
      existed: boolean;
      backupPath: string | null;
    }
  | {
      // manage_memory's add/replace/remove -- previously the one type of
      // change in this whole app with no undo at all (explicit gap found
      // and fixed on request). One shape covers all three actions:
      // 'add' has no previousContent (nothing existed before it), 'replace'
      // and 'remove' both carry what was there so undo can put it back --
      // 'remove's undo re-inserts as a new row (a fresh id), same principle
      // as 'plain-file' undo recreating a deleted file.
      type: 'memory';
      id: string;
      timestamp: string;
      label: string;
      action: 'add' | 'replace' | 'remove';
      memoryId: number;
      kind: MemoryKind;
      previousContent: string | null;
    };

async function readCheckpoints(): Promise<Checkpoint[]> {
  try {
    const raw = await fs.readFile(CHECKPOINTS_LOG, 'utf-8');
    return JSON.parse(raw) as Checkpoint[];
  } catch {
    return [];
  }
}

export async function appendCheckpoint(entry: Checkpoint): Promise<void> {
  await fs.mkdir(CHECKPOINTS_DIR, { recursive: true });
  const list = await readCheckpoints();
  list.push(entry);
  await fs.writeFile(CHECKPOINTS_LOG, JSON.stringify(list, null, 2), 'utf-8');
}

async function removeCheckpoint(id: string): Promise<void> {
  const list = (await readCheckpoints()).filter((c) => c.id !== id);
  await fs.writeFile(CHECKPOINTS_LOG, JSON.stringify(list, null, 2), 'utf-8');
}

export function newCheckpointId(): string {
  return Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}

// Pops and reverts the single most recent checkpoint across Excel, Word,
// PowerPoint, plain files, and memory entries.
async function undoLastChange(_abortSignal?: AbortSignal): Promise<string> {
  const list = await readCheckpoints();
  const last = list[list.length - 1];
  if (!last) return 'No change is on record to undo.';

  if (last.type === 'archive-entry') {
    try {
      await fs.copyFile(last.backupPath, last.archivePath);
    } catch {
      await removeCheckpoint(last.id);
      return `Can't undo "${last.label}" -- its backup is missing. Removed from the undo list.`;
    }
    await removeCheckpoint(last.id);
    return `Undone: "${last.label}". Restored from the automatic backup.`;
  }

  if (last.type === 'plain-file') {
    if (!last.existed) {
      await fs.rm(last.filePath, { force: true }).catch(() => {});
      await removeCheckpoint(last.id);
      return `Undone: "${last.label}". The file was newly created, so it's been removed again.`;
    }
    try {
      await fs.copyFile(last.backupPath!, last.filePath);
    } catch {
      await removeCheckpoint(last.id);
      return `Can't undo "${last.label}" -- its backup is missing. Removed from the undo list.`;
    }
    await removeCheckpoint(last.id);
    return `Undone: "${last.label}". Restored from the automatic backup.`;
  }

  if (last.type === 'memory') {
    if (last.action === 'add') {
      removeMemoryEntry(last.memoryId);
      await removeCheckpoint(last.id);
      return `Undone: "${last.label}". Removed.`;
    }
    if (last.action === 'replace') {
      const { error } = replaceMemoryEntry(last.memoryId, last.previousContent ?? '');
      await removeCheckpoint(last.id);
      if (error) return `Can't undo "${last.label}" -- ${error}`;
      return `Undone: "${last.label}". Restored the previous content.`;
    }
    // 'remove' -- re-insert as a new row (its old id is gone for good, same
    // as any other undo-a-delete case in this app).
    const { error } = addMemoryEntry(last.kind, last.previousContent ?? '');
    await removeCheckpoint(last.id);
    if (error) return `Can't undo "${last.label}" -- ${error}`;
    return `Undone: "${last.label}". Restored (as a new entry, since the original id is gone).`;
  }

  return `Unknown checkpoint type.`;
}

async function listRarEntries(buffer: Buffer): Promise<string> {
  const extractor = await createExtractorFromData({ data: new Uint8Array(buffer).buffer });
  const headers = [...extractor.getFileList().fileHeaders];
  if (headers.length === 0) return '(empty archive)';
  return headers
    .map((h) => (h.flags.directory ? `[dir]  ${h.name}` : `[file] ${h.name}  (${h.unpSize} bytes)`))
    .join('\n');
}

async function readRarEntry(buffer: Buffer, innerPath: string): Promise<string> {
  const extractor = await createExtractorFromData({ data: new Uint8Array(buffer).buffer });
  const extracted = extractor.extract({ files: [innerPath] });
  const [file] = [...extracted.files];
  if (!file?.extraction) {
    return `No entry named "${innerPath}" in this archive. Use read_file on the archive itself to list its contents.`;
  }
  const innerExt = path.extname(innerPath).toLowerCase();
  return extractTextFromBuffer(Buffer.from(file.extraction), innerExt, path.basename(innerPath));
}

export async function readDocumentText(filePath: string): Promise<string> {
  const archiveSeparator = filePath.indexOf('::');
  const archivePath = archiveSeparator === -1 ? filePath : filePath.slice(0, archiveSeparator);
  const innerPath = archiveSeparator === -1 ? null : filePath.slice(archiveSeparator + 2);
  const archiveExt = path.extname(archivePath).toLowerCase();

  // Real bug found live 2026-08-19, DB-forensics on a real transcript: a
  // plain read_file/read_document_text call on a .docx (no `::innerPath`
  // at all -- just the ordinary "read me this document" case) returned a
  // raw list of internal ZIP entry names ("[file] word/document.xml
  // (13933 bytes)...") instead of the document's actual TEXT -- because
  // .docx/.xlsx/.pptx are ALSO in ARCHIVE_EXTENSIONS (deliberately, for
  // the real `::innerPath` XML-part-editing feature described above), and
  // this branch fired unconditionally for them regardless of whether an
  // innerPath was actually given. The model, trying to read a Word doc's
  // text to recreate it as a PDF, got that useless listing from BOTH
  // read_document_text and read_file, re-read it 4 more times hoping for
  // something different, then resorted to popping up a native Windows
  // MessageBox via execute_command out of apparent confusion -- the whole
  // PDF step never even started. Fixed narrowly: only take the archive-
  // listing/entry-read path for .docx/.xlsx/.pptx when an innerPath was
  // actually supplied (the real, intentional surgical-edit use case) --
  // with no innerPath, these 3 fall through to the normal text-extraction
  // branch below instead, same as every other document type. .zip/.rar/
  
  const alwaysArchiveExtensions = new Set(['.zip', '.rar']);
  if (innerPath || alwaysArchiveExtensions.has(archiveExt)) {
    if (ARCHIVE_EXTENSIONS.has(archiveExt)) {
      const buffer = await fs.readFile(archivePath);
      if (ZIP_FAMILY_EXTENSIONS.has(archiveExt)) return innerPath ? readZipEntry(buffer, innerPath) : listZipEntries(buffer);
      return innerPath ? readRarEntry(buffer, innerPath) : listRarEntries(buffer);
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf' || ext === '.docx' || OFFICEPARSER_EXTENSIONS.has(ext)) {
    const buffer = await fs.readFile(filePath);
    return extractTextFromBuffer(buffer, ext, path.basename(filePath));
  }
  if (IMAGE_EXTENSIONS.has(ext)) {
    return `"${path.basename(filePath)}" is an image file -- read_file can't see it, it only extracts text. If the goal is specifically to read text visible in the image, use extract_text_from_image (real OCR). If the goal is to actually see/describe the image (colors, layout, diagrams, what it shows), tell the user to attach it directly in the message box (the paperclip/attach button) instead of guessing.`;
  }
  return await fs.readFile(filePath, 'utf-8');
}

function readSkill(name: string): string {
  if (!name) return 'Error: name required.';
  const userSkill = db.prepare('SELECT content FROM skills WHERE name = ?').get(name) as
    | { content: string }
    | undefined;
  if (userSkill) return userSkill.content;
  const bundled = getBundledSkills().find((s) => s.name === name);
  if (bundled) return bundled.content;
  return `No skill named "${name}" found.`;
}

export async function runPowerShellOk(command: string, abortSignal?: AbortSignal): Promise<string | null> {
  return await new Promise<string | null>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `${UTF8_PREAMBLE}${command}`],
      { timeout: 15_000, signal: abortSignal },
      (error) => {
        if (abortSignal?.aborted) {
          reject(new Error('Aborted by user'));
          return;
        }
        resolve(error ? error.message : null);
      }
    );
  });
}

export async function openApplication(target: string, abortSignal?: AbortSignal): Promise<string> {
  if (!isWindows) return openOnUnix(target, abortSignal);
  const escaped = escapePowerShellSingleQuoted(target);
  const directError = await runPowerShellOk(`Start-Process -FilePath '${escaped}'`, abortSignal);
  if (directError === null) return `Opened "${target}".`;

  // Start-Process only finds classic registered .exe's, files, folders, and
  // URLs -- modern Windows Store/UWP apps (the new Outlook for Windows,
  // Calculator, Photos, Teams...) aren't registered that way at all, so a
  // plain name like "outlook" fails there even when the app genuinely is
  // installed (verified live: Get-AppxPackage found Microsoft.OutlookForWindows
  // present on a machine where Start-Process -FilePath 'outlook' still errored
  // "file not found"). Get-StartApps enumerates everything actually listed in
  // the Start Menu -- both UWP and classic -- by display name, with the exact
  // AppID `shell:AppsFolder\<AppID>` needs to launch it; this is the one
  // reliable way to open a UWP app from a fuzzy name typed in chat.
  // Strip spaces so multi-word app names match regardless of spacing
  // typed as one word (OneNote, Notepad++, etc.), not just this one.
  const appId = await new Promise<string>((resolve, reject) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `${UTF8_PREAMBLE}$t = '${escaped}' -replace '\\s',''; (Get-StartApps | Where-Object { ($_.Name -replace '\\s','') -like "*$t*" } | Select-Object -First 1).AppID`
      ],
      { timeout: 15_000, signal: abortSignal },
      (error, stdout) => {
        if (abortSignal?.aborted) {
          reject(new Error('Aborted by user'));
          return;
        }
        resolve(error ? '' : String(stdout).trim());
      }
    );
  });
  if (!appId) return `Failed to open "${target}": ${directError}`;

  // explorer.exe with a shell: URI hands the launch request off to the
  // already-running explorer instance and then exits -- verified live that
  // it does this with a non-zero exit code even when the target app opened
  // successfully (confirmed by checking the process list right after: the
  // app was running despite execFile reporting an "error"). So unlike every
  // other command in this file, its exit code is not a real success signal
  // here -- reaching this point (a resolved AppID from Get-StartApps, a
  // known-launchable app) is itself the actual confirmation.
  await new Promise<void>((resolve, reject) => {
    execFile('explorer.exe', [`shell:AppsFolder\\${appId}`], { timeout: 15_000, signal: abortSignal }, () => {
      if (abortSignal?.aborted) {
        reject(new Error('Aborted by user'));
        return;
      }
      resolve();
    });
  });
  return `Opened "${target}".`;
}

async function takeScreenshot(workspaceDir: string, abortSignal?: AbortSignal): Promise<string> {
  const filePath = path.join(workspaceDir, `screenshot-${Date.now()}.png`);
  if (!isWindows) {
    const problem = await screenshotOnUnix(filePath, abortSignal);
    return problem === null ? `Screenshot saved to ${filePath}` : `Failed to take screenshot: ${problem}`;
  }
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen',
    '$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height',
    '$graphics = [System.Drawing.Graphics]::FromImage($bitmap)',
    '$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)',
    `$bitmap.Save('${escapePowerShellSingleQuoted(filePath)}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    '$graphics.Dispose()',
    '$bitmap.Dispose()'
  ].join('; ');
  return await new Promise<string>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 15_000, signal: abortSignal },
      (error) => {
        if (abortSignal?.aborted) {
          reject(new Error('Aborted by user'));
          return;
        }
        resolve(error ? `Failed to take screenshot: ${error.message}` : `Screenshot saved to ${filePath}`);
      }
    );
  });
}

// Explicit request: the model should be able to actually SEE a screenshot
// it just took, not just get a file path back as text -- otherwise it has
// no way to verify a click landed correctly, read on-screen text, etc.,
// which is exactly the kind of screenshot-driven verification that had to
// be done by hand during desktop automation. Reuses
// the same `data:image/png;base64,...` shape ChatMessage.images already
// expects for a user-attached image (see providers.ts's parseDataUrl) --
// engine.ts attaches this to a synthetic message right after the
// take_screenshot tool result so every provider's already-working
// image-handling path picks it up with no per-provider changes needed.
export async function imageFileToDataUrl(filePath: string): Promise<string> {
  const buffer = await fs.readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mediaType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : 'image/png';
  return `data:${mediaType};base64,${buffer.toString('base64')}`;
}

// Explicit follow-up request: the guards above stop a model from writing to
// the WRONG file, but a well-placed visual.json still had no check on its
// CONTENT -- confirmed live, a model invented an entirely fictional
// structure for one ("gradient"/"easeOutQuart"/"depth" top-level
// properties, nothing to do with the real visual.json shape) that would
// have sailed through untouched if it had used the correct path. This is
// the "output layer" of the same defense-in-depth pattern the other guards
// already cover (input: MCP tool block; logic: path/extension refusals) --
// structurally validate the actual JSON shape, and automatically undo the
// write via the SAME checkpoint the write itself just created if it
// doesn't match, rather than trusting a write that merely landed in the
// right place. Deliberately loose (checks the few fields every real
// visual.json has, not an exhaustive schema) -- the goal is catching a
// wholesale fabricated structure, not rejecting minor legitimate variation.
// Explicit bug report, root-caused live: every guard above only covers the
// write_file TOOL -- confirmed live, a model went around all of them at
// once by using execute_command to run raw PowerShell instead (New-Item +
// Out-File targeting a visual.json, a fabricated standalone .tmdl file, a
// hand-appended "ref X" line in model.tmdl -- none of which write_file ever
// saw, so none of the checks above ever ran). It also independently
// introduced a NEW failure mode this way: PowerShell's `Out-File -Encoding
// UTF8` (as opposed to `-Encoding utf8NoBOM`) writes a UTF-8 byte-order
// mark (UTF-8 BOM), which strict JSON parsers reject
// from the resulting "Only text with UTF8 encoding without BOM is
// supported" error. A regex over free-form shell text can't be as precise
// as the path-based checks above, so this is deliberately coarse: any
// command that both looks like a file-write (Out-File/Set-Content/
// Add-Content/New-Item .. -ItemType File/redirection) AND mentions one of
// the same protected filenames/extensions is refused outright, rather than
// trying to distinguish a legitimate mention from a real write attempt.

// Real, severe incident found live 2026-08-19, DB-forensics on a real
// transcript: add_excel_chart hit a genuinely locked file (an external
// process holding a transient handle on it -- see confirmedLockedPathsByConv
// in engine.ts), correctly refused after 3 tries with a clear message. The
// PARENT agent (not the office_subagent -- its own system prompt already
// has an explicit "don't kill Excel, don't delete the file" rule, but the
// PARENT never sees that, it has a completely different system prompt and
// the exact same execute_command tool) then took it upon itself to run
// `Get-Process | Where-Object {...*excel*...} | Stop-Process -Force`,
// force-killing every Excel/Word/PowerPoint process on the machine --
// which can destroy unsaved work in ANY unrelated document the person
// happens to have open, not just the one file this app cares about. When
// that didn't unlock the file either, it escalated to `Remove-Item -Force`
// on the document itself, and later a second, more targeted force-kill
// sweep (Stop-Process -Name Excel/Powerp/Winword/Acrobat). Prose telling
// the office_subagent not to do this has been in place since an earlier
// round -- proven insufficient here because the PARENT agent, which also
// has execute_command, was never told the rule at all. Blocked the same
// guard: refuse the command
// outright, regardless of which agent (parent or any subagent) issues it,
// since this check lives in the one shared execute_command dispatch every
// agent role goes through.
const OFFICE_APP_FORCE_KILL_PATTERN =
  /(taskkill[^\n]*\/im\s*['"]?(excel|winword|powerpnt|powerpoint|powerp|acrobat|acrord|onenote|outlook)|stop-process[^\n]*-name\s*['"]?(excel|winword|powerpnt|powerpoint|powerp|acrobat|acrord|onenote|outlook)|get-process[^\n]*(excel|winword|powerpnt|powerpoint|powerp|acrobat|acrord)[^\n]*(stop-process|kill\(\))|(excel|winword|powerpnt|acrobat)[^\n]*\.kill\(\))/i;
function officeAppForceKillWarning(command: string): string | null {
  if (!OFFICE_APP_FORCE_KILL_PATTERN.test(command)) return null;
  return (
    'Refused: this command force-kills Excel/Word/PowerPoint/Acrobat directly (taskkill/Stop-Process/Get-Process' +
      "|Kill()) -- never do this, no matter how many times a write has failed. Killing these processes system-wide " +
      "can destroy unsaved work in ANY document the person happens to have open, not just the one file you're " +
      "working on. If a file stays locked after retrying the SAME write a couple of times, that means it's " +
      'genuinely open elsewhere -- stop trying that specific file, continue any OTHER independent documents the ' +
      'task also asked for, and say clearly in your final message that this one file is still locked and the ' +
      'person needs to close it themselves. Never try to force it closed or delete it for them.'
  );
}

// Same real incident as officeAppForceKillWarning above -- after the force-
// kill sweep still didn't free the lock, the parent agent escalated to
// `Remove-Item -Force` on the document itself, deleting a real file
// (including whatever legitimate content had already been written to it)
// instead of just accepting the lock and moving on. This app has no
// "delete a document" tool of its own for good reason (every write already
// goes through checkpointExistingFile's own backup/undo system) -- a raw
// shell deletion of an Office document bypasses that entirely.
const OFFICE_FILE_DELETE_PATTERN =
  /(remove-item|del\s|erase\s|rd\s|rmdir)[^\n]*\.(docx?|xlsx?|pptx?|pdf)\b/i;
function officeFileDeleteWarning(command: string): string | null {
  if (!OFFICE_FILE_DELETE_PATTERN.test(command)) return null;
  return (
    'Refused: this command deletes a Word/Excel/PowerPoint/PDF document directly via a shell command -- never do ' +
      "this, even after a write to it failed or it appears locked. Deleting the file destroys whatever legitimate " +
      "content it already had, and this app has no way to undo a raw shell deletion the way it can undo its own " +
      "tool calls. If the file is locked, stop retrying it and say so in your final message instead -- do not " +
      'delete it to "start over".'
  );
}

// Real incident, DB-forensics on a real transcript 2026-08-19: stuck
// re-reading a Word document (the actual bug was read_file/read_document_
// text returning a useless ZIP-entry listing instead of real text --
// separately fixed above), the model ran a PowerShell command that pops
// up a native Windows MessageBox with text explaining what it was trying
// to do. This is never a legitimate way to communicate anything -- there
// is always a real channel back to the user (the final reply text, or a
// tool result) that doesn't involve a random blocking GUI dialog
// appearing on the person's screen out of nowhere while they're doing
// something else on their own PC.
const GUI_POPUP_PATTERN =
  /(windows\.forms\.messagebox|msgbox\s*\(|wscript\.shell.*\.popup|msg\.exe\s)/i;
function guiPopupWarning(command: string): string | null {
  if (!GUI_POPUP_PATTERN.test(command)) return null;
  return (
    'Refused: this command pops up a native GUI dialog/message box on the user\'s screen -- never do this. There ' +
      'is no legitimate reason to communicate anything this way: say it in your normal reply text instead. A ' +
      "surprise popup interrupting whatever the person is currently doing on their own PC is confusing and " +
      'unwanted, not a way to report progress or ask a question.'
  );
}

// Carries the CURRENT turn's actual LLM profile (whichever the person
// picked -- any cloud API or local, their choice) down to a tool that
// wants to make its own small, isolated model call rather than force the
// calling agent to read a huge blob of text mid-conversation (see the
// Pricing agent's price-extraction fallback) -- reuses the exact same
// profile the rest of this turn already runs on instead of hardcoding a
// separate model choice.
export interface ToolLlmConfig {
  provider: string;
  model: string;
  baseUrl: string | null;
  apiKey: string | null;
}

export async function runTool(
  name: string,
  args: Record<string, unknown>,
  workspaceDir: string,
  abortSignal?: AbortSignal,
  conversationId?: string,
  llmConfig?: ToolLlmConfig
): Promise<string> {
  if (abortSignal?.aborted) throw new Error('Aborted by user');
  try {
    if (name === 'update_todo_list') {
      const rawTodos = Array.isArray(args.todos) ? args.todos : [];
      const todos = rawTodos
        .map((t) => {
          const obj = t as Record<string, unknown>;
          const status = obj.status === 'in_progress' || obj.status === 'completed' ? obj.status : 'pending';
          return { content: scrubSecrets(String(obj.content ?? '')), status };
        })
        .filter((t) => t.content);
      if (todos.length === 0) return 'Empty todo list -- nothing to show.';
      const done = todos.filter((t) => t.status === 'completed').length;
      return `Todo list updated (${done}/${todos.length} completed).`;
    }
    if (name === 'update_app_setting') {
      // Mirrors settings/routes.ts's POST / handler exactly (same upsert,
      // same table) -- this runs in the same process as the Express server,
      // so it goes straight to the DB rather than looping back through HTTP.
      const allowedKeys = [
        'language',
        'confirmation_mode',
        'git_user_name',
        'git_user_email',
        'email',
        'enable_sound_notifications',
        'user_consents_to_analytics'
      ];
      const entries = allowedKeys.filter((k) => args[k] !== undefined).map((k) => [k, args[k]] as [string, unknown]);
      if (entries.length === 0) return 'No recognized setting given -- nothing changed.';
      const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      const tx = db.transaction((rows: [string, unknown][]) => {
        for (const [key, value] of rows) upsert.run(key, String(value));
      });
      tx(entries);
      return `Updated: ${entries.map(([k, v]) => `${k} = ${v}`).join(', ')}.`;
    }
    if (name === 'manage_llm_profile') {
      const profileName = String(args.name ?? '');
      const model = String(args.model ?? '');
      if (!profileName || !model) return 'Both name and model are required.';
      const existing = db.prepare('SELECT api_key FROM llm_profiles WHERE name = ?').get(profileName) as
        | { api_key: string | null }
        | undefined;
      db.prepare(
        `INSERT INTO llm_profiles (name, model, base_url, api_key, native_tool_calling, is_active, provider)
         VALUES (
           @name, @model, @base_url, @api_key, @native_tool_calling,
           COALESCE(
             (SELECT is_active FROM llm_profiles WHERE name = @name),
             (SELECT CASE WHEN COUNT(*) = 0 THEN 1 ELSE 0 END FROM llm_profiles)
           ),
           @provider
         )
         ON CONFLICT(name) DO UPDATE SET model = @model, base_url = @base_url, api_key = @api_key, native_tool_calling = @native_tool_calling, provider = @provider`
      ).run({
        name: profileName,
        model,
        base_url: args.baseUrl ? String(args.baseUrl) : null,
        api_key: args.apiKey ? encryptSecret(String(args.apiKey)) : existing?.api_key || null,
        native_tool_calling: 1,
        provider: args.provider ? String(args.provider) : 'ollama'
      });
      if (args.activate === true) {
        const tx = db.transaction(() => {
          db.prepare('UPDATE llm_profiles SET is_active = 0').run();
          db.prepare('UPDATE llm_profiles SET is_active = 1 WHERE name = ?').run(profileName);
        });
        tx();
      }
      return `Saved profile "${profileName}" (${model}).${args.activate === true ? ' Now active.' : ''}`;
    }
    if (name === 'delete_llm_profile') {
      const profileName = String(args.name ?? '');
      if (!profileName) return 'No profile name given.';
      const result = db.prepare('DELETE FROM llm_profiles WHERE name = ?').run(profileName);
      return result.changes > 0 ? `Deleted profile "${profileName}".` : `No profile named "${profileName}" found.`;
    }
    if (name === 'manage_mcp_server') {
      const serverName = String(args.name ?? '');
      if (!serverName) return 'No server name given.';
      const result = db.prepare('UPDATE mcp_servers SET enabled = ? WHERE name = ?').run(args.enabled ? 1 : 0, serverName);
      if (result.changes === 0) return `No MCP server named "${serverName}" found.`;
      return `${args.enabled ? 'Enabled' : 'Disabled'} the "${serverName}" MCP server.`;
    }
    if (name === 'set_secret') {
      const secretName = String(args.name ?? '');
      const value = String(args.value ?? '');
      if (!secretName || !value) return 'Both a name and a value are required.';
      saveSecret(secretName, value, args.description ? String(args.description) : null);
      return `Saved secret "${secretName}".`;
    }
    if (name === 'delete_secret') {
      const secretName = String(args.name ?? '');
      if (!secretName) return 'No secret name given.';
      const result = db.prepare('DELETE FROM secrets WHERE name = ?').run(secretName);
      return result.changes > 0 ? `Deleted secret "${secretName}".` : `No secret named "${secretName}" found.`;
    }
    if (name === 'toggle_skill') {
      const skillName = String(args.name ?? '');
      if (!skillName) return 'No skill name given.';
      if (args.enabled) {
        db.prepare('DELETE FROM disabled_skills WHERE name = ?').run(skillName);
      } else {
        db.prepare('INSERT OR IGNORE INTO disabled_skills (name) VALUES (?)').run(skillName);
      }
      return `${args.enabled ? 'Enabled' : 'Disabled'} the "${skillName}" skill.`;
    }
    if (name === 'manage_skill') {
      const action = String(args.action ?? '');
      const skillName = String(args.name ?? '').trim();
      if (!skillName) return 'No skill name given.';
      const existing = db.prepare('SELECT source FROM skills WHERE name = ?').get(skillName) as
        | { source: string }
        | undefined;
      const bundledCollision = getBundledSkills().some((s) => s.name === skillName);
      if (action === 'create') {
        if (bundledCollision) return `"${skillName}" is already a bundled skill name. Choose a different name.`;
        if (existing) {
          return `A skill named "${skillName}" already exists (created by ${existing.source === 'agent' ? 'you' : 'the user'}). Use action "edit" if it's yours, or pick a different name.`;
        }
        const content = String(args.content ?? '').trim();
        if (!content) return 'No content given for the new skill.';
        db.prepare('INSERT INTO skills (name, content, source) VALUES (?, ?, ?)').run(skillName, content, 'agent');
        return `Created skill "${skillName}".`;
      }
      if (!existing) return `No skill named "${skillName}" found.`;
      if (existing.source !== 'agent') {
        return `"${skillName}" was created by the user, not you -- it cannot be edited or deleted by this tool.`;
      }
      if (action === 'edit') {
        const content = String(args.content ?? '').trim();
        if (!content) return 'No content given to update the skill with.';
        db.prepare('UPDATE skills SET content = ? WHERE name = ?').run(content, skillName);
        return `Updated skill "${skillName}".`;
      }
      if (action === 'delete') {
        db.prepare('DELETE FROM skills WHERE name = ?').run(skillName);
        db.prepare('DELETE FROM disabled_skills WHERE name = ?').run(skillName);
        return `Deleted skill "${skillName}".`;
      }
      return `Unknown manage_skill action "${action}".`;
    }
    if (name === 'manage_memory') {
      const action = String(args.action ?? '');
      if (action === 'read') {
        const entries = listMemoryEntries();
        if (entries.length === 0) return 'No memory entries yet.';
        return entries.map((e) => `[#${e.id}] (${e.kind}) ${e.content}`).join('\n');
      }
      if (action === 'add') {
        const kind = args.kind === 'project' ? 'project' : args.kind === 'user' ? 'user' : undefined;
        if (!kind) return 'kind is required for action "add" (must be "user" or "project").';
        const { entry, error } = addMemoryEntry(kind, String(args.content ?? ''));
        if (error) return error;
        await appendCheckpoint({
          type: 'memory',
          id: newCheckpointId(),
          timestamp: new Date().toISOString(),
          label: `Ajout d'un souvenir (${kind})`,
          action: 'add',
          memoryId: entry!.id,
          kind,
          previousContent: null
        });
        return `Saved memory #${entry!.id} (${kind}).`;
      }
      if (action === 'replace') {
        const id = Number(args.id);
        if (!id) return 'id is required for action "replace" (see action "read" for current ids).';
        const before = listMemoryEntries().find((e) => e.id === id);
        const { entry, error } = replaceMemoryEntry(id, String(args.content ?? ''));
        if (error) return error;
        if (before) {
          await appendCheckpoint({
            type: 'memory',
            id: newCheckpointId(),
            timestamp: new Date().toISOString(),
            label: `Modification d'un souvenir (${before.kind})`,
            action: 'replace',
            memoryId: id,
            kind: before.kind,
            previousContent: before.content
          });
        }
        return `Updated memory #${entry!.id}.`;
      }
      if (action === 'remove') {
        const id = Number(args.id);
        if (!id) return 'id is required for action "remove" (see action "read" for current ids).';
        const before = listMemoryEntries().find((e) => e.id === id);
        const { removed } = removeMemoryEntry(id);
        if (removed && before) {
          await appendCheckpoint({
            type: 'memory',
            id: newCheckpointId(),
            timestamp: new Date().toISOString(),
            label: `Suppression d'un souvenir (${before.kind})`,
            action: 'remove',
            memoryId: id,
            kind: before.kind,
            previousContent: before.content
          });
        }
        return removed ? `Removed memory #${id}.` : `No memory entry with id ${id}.`;
      }
      return `Unknown manage_memory action "${action}".`;
    }
    if (name === 'rename_conversation') {
      if (!conversationId) return 'No active conversation to rename.';
      const title = String(args.title ?? '');
      if (!title) return 'No title given.';
      db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(title, new Date().toISOString(), conversationId);
      return `Renamed this conversation to "${title}".`;
    }
    if (name === 'set_conversation_mode') {
      if (!conversationId) return 'No active conversation.';
      const mode = args.mode === 'plan' || args.mode === 'modification' ? args.mode : 'auto';
      db.prepare('UPDATE conversations SET mode = ?, updated_at = ? WHERE id = ?').run(mode, new Date().toISOString(), conversationId);
      return `Switched this conversation to "${mode}" mode.`;
    }
    if (name === 'switch_conversation_orchestration') {
      if (!conversationId) return 'No active conversation.';
      // 'decompose' deliberately excluded here too (not just the schema
      // above) -- belt and suspenders against a model sending it anyway
      // despite the enum not listing it, since not every provider strictly
      // enforces a tool's JSON schema.
      const orchestration = args.orchestration === 'team' ? 'team' : 'single';
      db.prepare('UPDATE conversations SET orchestration = ?, updated_at = ? WHERE id = ?').run(
        orchestration,
        new Date().toISOString(),
        conversationId
      );
      return `Switched this conversation to "${orchestration}" orchestration.`;
    }
    if (name === 'switch_conversation_model') {
      if (!conversationId) return 'No active conversation.';
      const profileName = String(args.profileName ?? '');
      const exists = db.prepare('SELECT 1 FROM llm_profiles WHERE name = ?').get(profileName);
      if (!exists) return `No LLM profile named "${profileName}" found.`;
      db.prepare('UPDATE conversations SET llm_profile = ?, updated_at = ? WHERE id = ?').run(
        profileName,
        new Date().toISOString(),
        conversationId
      );
      db.prepare('UPDATE llm_profiles SET is_active = (name = ?)').run(profileName);
      return `Switched this conversation to the "${profileName}" profile. It's also now the default for new conversations.`;
    }
    if (name === 'execute_command') {
      const command = String(args.command ?? '');
      const officeKillWarning = officeAppForceKillWarning(command);
      if (officeKillWarning) return officeKillWarning;
      const officeDeleteWarning = officeFileDeleteWarning(command);
      if (officeDeleteWarning) return officeDeleteWarning;
      const popupWarning = guiPopupWarning(command);
      if (popupWarning) return popupWarning;
      const { env, withheld } = buildCommandEnv(command, args.secrets, getSecretsEnv());
      if (isIsolationOn()) {
        return await runIsolatedCommand({
          command, projectDir: workspaceDir, network: args.allow_network === true, timeoutMs: 60_000, env, signal: abortSignal,
          secretNames: Object.keys(getSecretsEnv()).filter((name) => !withheld.includes(name))
        });
      }
      const shell = await protectCommand({
        shell: shellInvocation(command), command, cwd: workspaceDir, workspaceDir, env, fullAccess: args.full_access === true
      });
      return await new Promise<string>((resolve, reject) => {
        execFile(
          shell.file,
          shell.args,
          {
            cwd: workspaceDir,
            timeout: 60_000,
            maxBuffer: 10 * 1024 * 1024,
            // User-defined secrets (Settings > Secrets) are exposed as env
            // vars here so a command can reference $env:NAME without the
            // value ever appearing in chat history or a skill file. Only the
            // ones this command needs, see buildCommandEnv.
            env: shell.env,
            windowsHide: true,
            // Forceful stop: killed via SIGTERM the instant the signal
            // fires, not just abandoned while it keeps running in the
            // background -- see engine.ts's abortSignal wiring.
            signal: abortSignal
          },
          (error, stdout, stderr) => {
            if (abortSignal?.aborted) {
              reject(new Error('Aborted by user'));
              return;
            }
            const out = [stdout?.trim(), stderr?.trim()].filter(Boolean).join('\n');
            if (error && !out) {
              // Node's own timeout/exec error message already starts with
              // "Command failed: <cmd>...", so prefixing it again produced a
              // confusing double "Command failed: Command failed: ..." --
              // and a plain timeout deserves a clearer message than Node's
              // raw one anyway.
              if (error.killed) {
                resolve('Command timed out after 60s and was terminated.');
              } else if (shell.isProtected) {
                resolve(`Command failed with exit code ${error.code ?? 'unknown'}, without any output.`);
              } else if (error.message.startsWith('Command failed')) {
                resolve(error.message.trim());
              } else {
                resolve(`Command failed: ${error.message}`);
              }
            } else {
              resolve((out || '(no output)') + (error ? withheldSecretsHint(out, withheld) : '') + protectionHint(shell, out));
            }
          }
        );
      });
    }
    if (name === 'read_file') {
      const filePath = resolveExistingFileForRead(workspaceDir, String(args.path ?? ''));
      return await readDocumentText(filePath);
    }
    if (name === 'extract_text_from_image') {
      const filePath = resolveExistingFileForRead(workspaceDir, String(args.path ?? ''));
      return await extractTextFromImageOcr(filePath);
    }
    if (name === 'write_file') {
      const rawPath = String(args.path ?? '');
      const archiveSeparator = rawPath.indexOf('::');
      if (archiveSeparator !== -1) {
        const archivePath = resolveInWorkspace(workspaceDir, rawPath.slice(0, archiveSeparator));
        const innerPath = rawPath.slice(archiveSeparator + 2);
        const archiveExt = path.extname(archivePath).toLowerCase();
        if (!ZIP_FAMILY_EXTENSIONS.has(archiveExt)) {
          return `Can't write into "${archiveExt}" archives -- only .zip/.xlsx/.docx/.pptx support writing an inner entry (no RAR write support).`;
        }
        return await writeZipEntryWithCheckpoint(archivePath, innerPath, String(args.content ?? ''));
      }
      const filePath = resolveInWorkspace(workspaceDir, rawPath);
      return await writePlainFileWithCheckpoint(filePath, String(args.content ?? ''));
    }
    // read_excel/write_excel deliberately NOT handled here -- see the doc
    // comment above (near the old formatExcelCellValue/readExcel/
    // coerceExcelValue/writeExcel block that used to sit here) for why:
    // they fall through to OFFICE_APP_TOOL_NAMES below, the real engine.
    if (name === 'create_chart' || name === 'create_infographic') {
      // Same class of bug as the Office tools (a missing path resolving to
      // a bare folder, then crashing trying to checkpoint-copy a directory
      // as if it were a file) -- resolveChartPath('') resolves to the bare
      // WORKSPACE folder for the identical reason. Refused explicitly,
      // before ever resolving a path.
      if (!String(args.path ?? '').trim()) {
        return `Refused: "path" is required and was empty for ${name} -- specify a real filename (e.g. "chart.png"), not omitted.`;
      }
    }
    if (name === 'create_chart') {
      const filePath = resolveChartPath(workspaceDir, String(args.path ?? ''));
      const chartType = args.chartType === 'line' || args.chartType === 'pie' ? args.chartType : 'bar';
      const labels = Array.isArray(args.labels) ? args.labels.map((l) => String(l)) : [];
      const rawSeries = Array.isArray(args.series) ? args.series : [];
      const series = rawSeries.map((s) => {
        const obj = s as Record<string, unknown>;
        return {
          name: obj.name ? String(obj.name) : undefined,
          values: Array.isArray(obj.values) ? obj.values.map((v) => Number(v) || 0) : []
        };
      });
      return await createChart(filePath, chartType, String(args.title ?? ''), labels, series);
    }
    if (name === 'create_infographic') {
      const filePath = resolveChartPath(workspaceDir, String(args.path ?? ''));
      const rawSections = Array.isArray(args.sections) ? args.sections : [];
      const sections: InfographicSection[] = rawSections.map((s) => {
        const obj = s as Record<string, unknown>;
        const rawItems = Array.isArray(obj.items) ? obj.items : [];
        return {
          heading: obj.heading ? String(obj.heading) : undefined,
          items: rawItems.map((it) => {
            const itemObj = it as Record<string, unknown>;
            return {
              icon: itemObj.icon ? String(itemObj.icon) : undefined,
              label: String(itemObj.label ?? ''),
              description: itemObj.description ? String(itemObj.description) : undefined
            };
          })
        };
      });
      return await createInfographic(filePath, String(args.title ?? ''), String(args.subtitle ?? ''), sections);
    }
    
    if (OFFICE_APP_TOOL_NAMES.includes(name)) {
      return await runOfficeAppTool(name, args, workspaceDir);
    }
    if (EMAILING_APP_TOOL_NAMES.includes(name)) {
      return await runEmailingTool(name, args, workspaceDir);
    }
    if (WEB_APP_TOOL_NAMES.includes(name)) {
      return await runWebAppTool(name, args, workspaceDir);
    }
    if (SCRAPING_APP_TOOL_NAMES.includes(name)) {
      return await runScrapingAppTool(name, args, workspaceDir);
    }
    if (RUCHE_CODE_APP_TOOL_NAMES.includes(name)) {
      return await runRucheCodeAppTool(name, args, workspaceDir, abortSignal);
    }
    if (DATABASE_APP_TOOL_NAMES.includes(name)) {
      return await runDatabaseAppTool(name, args, workspaceDir);
    }
    if (SECURITY_APP_TOOL_NAMES.includes(name)) {
      return await runSecurityAppTool(name, args);
    }
    if (DESKTOP_APP_TOOL_NAMES.includes(name)) {
      return await runDesktopAppTool(name, args, workspaceDir);
    }
    if (SOCIAL_APP_TOOL_NAMES.includes(name)) {
      return await runSocialAppTool(name, args);
    }
    if (PRICING_APP_TOOL_NAMES.includes(name)) {
      return await runPricingAppTool(name, args, workspaceDir, llmConfig);
    }
    if (SEO_APP_TOOL_NAMES.includes(name)) {
      return await runSeoAppTool(name, args, workspaceDir);
    }
    if (DEEP_RESEARCH_APP_TOOL_NAMES.includes(name)) {
      return await runDeepResearchAppTool(name, args, workspaceDir);
    }
    if (FILE_ANALYSIS_APP_TOOL_NAMES.includes(name)) {
      return await runFileAnalysisAppTool(name, args, workspaceDir);
    }
    if (KNOWLEDGE_BASE_APP_TOOL_NAMES.includes(name)) {
      return await runKnowledgeBaseAppTool(name, args, workspaceDir);
    }
    if (FILE_ORGANIZER_APP_TOOL_NAMES.includes(name)) {
      return await runFileOrganizerAppTool(name, args, workspaceDir);
    }
    if (name === 'undo_last_change') {
      return await undoLastChange(abortSignal);
    }
    if (name === 'web_search') {
      return await webSearch(String(args.query ?? ''), abortSignal);
    }
    if (name === 'search_images') {
      return await searchImages(String(args.query ?? ''), abortSignal);
    }
    if (name === 'list_directory') {
      return await listDirectory(workspaceDir, String(args.path ?? '.'));
    }
    if (name === 'open_application') {
      return await openApplication(String(args.target ?? ''), abortSignal);
    }
    if (name === 'read_skill') {
      return readSkill(String(args.name ?? ''));
    }
    if (name === 'take_screenshot') {
      return await takeScreenshot(workspaceDir, abortSignal);
    }
    return `Unknown tool: ${name}`;
  } catch (e) {
    // An abort must propagate (not get swallowed into a normal-looking
    // error string) so the agent loop actually stops instead of feeding a
    // fake "command failed" result back to the model and continuing.
    if (abortSignal?.aborted) throw e;
    return `Error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

