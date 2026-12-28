// A small, fully static/offline catalog -- deliberately NOT a live call to a
// third-party registry (Smithery/Glama/PulseMCP/etc. all require an account,
// an API key, and a network round-trip just to browse, and several
// enterprise-sounding options turned out to be cloud services -- Microsoft
// Graph, Notion, Slack -- that fundamentally cannot work without data
// leaving this machine, which was explicitly ruled out). Every entry below
// was individually verified to actually exist by querying the real npm/PyPI
// registries directly (not guessed, not scraped from a README) -- small and
// honest beats large and unverifiable, since a wrong command here would
// silently "install" a server that never starts.
//
// All enabled by default (db.ts seeds every one of these into mcp_servers on
// first boot) -- keywords below are how engine.ts decides, per turn, which
// of these are actually worth spawning as a child process instead of paying
// to start every single one on every message (see mcp.ts's connectMcpServers).
export type CatalogServer = {
  qualifiedName: string;
  displayName: string;
  description: string;
  runtime: 'npx' | 'uvx';
  command: string;
  args: string[];
  keywords: string[];
  // Names of rows this server needs present in the `secrets` table (Settings
  // > Secrets) to actually authenticate -- verified against each package's
  // own README, not guessed. mcp.ts skips connecting this server entirely
  // (silently, same as the officemcp D:-drive check) if any are missing,
  // rather than spawning a process that can only ever fail. Absent for
  // servers that need no auth at all (local-only tools) or that use an
  // interactive OAuth flow instead of a static secret (not supported by this
  // mechanism -- deliberately left out of the catalog for now, see the
  // comment above the CATALOG array).
  requiredSecrets?: string[];
  // Fixed, non-secret env vars this server always needs (e.g. selecting a
  // "local" mode) -- never sourced from the secrets table.
  staticEnv?: Record<string, string>;
  // Per-secret help for whoever is filling in the "Secrets nécessaires"
  // field on the MCP screen -- explicit request: a bare env-var name like
  // "GITHUB_PERSONAL_ACCESS_TOKEN" and an empty box means nothing to
  // someone who doesn't code, they need to be pointed at exactly where to
  // go. `url` is a direct link to the provider's own key-creation page
  // (verified against the provider's own current docs, not guessed) --
  // omitted for a handful of entries where there's genuinely no single
  // "go here" page (e.g. REDIS_URL is your own server's address, not
  // something any site issues). `hintKey` is an i18n key (resolved client-
  // side) for the one-sentence detail a bare link doesn't cover -- e.g.
  // which scope to tick, or that a step beyond "copy the key" is required
  // (Notion's page-sharing step). Several secrets across Jira/Confluence
  // intentionally share the same hintKey (ATLASSIAN_URL/USERNAME/
  // API_TOKEN) since both products' auth works identically. This is the
  // documented minimum standard for this exact situation (an API-key
  // field's help text should link straight to where the key is created, or
  // give clear directions when there's no single URL) -- see Zapier's own
  // integration-builder guidance, https://docs.zapier.com/integrations/build/apikeyauth.
  secretHelp?: Record<string, { url?: string; hintKey?: string }>;
};

const CATALOG: CatalogServer[] = [
  // A `filesystem` entry (@modelcontextprotocol/server-filesystem) used to
  // be here. Removed 2026-08-21, audited live (14 real tools confirmed by
  // actually connecting: read_file, write_file, list_directory, edit_file,
  // move_file, search_files...): a near-total duplicate of this app's own
  // NATIVE main-agent tools (read_file/write_file/list_directory, already
  // in TOOL_DEFINITIONS) -- unlike the sub-agent duplicates above, this one
  // overlapped with the parent agent's own built-in toolset directly.
  // A `memory` entry (@modelcontextprotocol/server-memory) used to be here.
  // Removed 2026-08-28: this app already has its own native, curated
  // cross-conversation memory (agent/memory-store.ts, backed by the
  // memory_entries table, editable via Settings > Mémoire) -- bounded,
  // prompt-injection-scanned, and already wired into every system prompt.
  // The MCP entry was an unbounded external knowledge-graph tool doing an
  // overlapping job through a completely different, less safe mechanism,
  // and showing both at once under two unrelated screens ("Mémoire" in
  // Settings vs. a "Memory" toggle under MCP) was genuinely confusing --
  // exactly the kind of tool/MCP overlap this catalog has been pruned of
  // several times already (see the removals below).
  // A `sequential-thinking` entry (@modelcontextprotocol/server-sequential-
  // thinking) used to be here. Removed 2026-08-21, audited live (confirmed
  // by actually connecting: exactly 1 real tool, `sequentialthinking`, a
  // structured chain-of-thought scratchpad -- no external data, no external
  // action): this app's own native update_todo_list tool already covers
  // the same job (tracking/revising the steps of a complex task) without
  // spawning an external process for it every relevant turn.
  // A `playwright` entry (@playwright/mcp) used to be here. Removed
  // 2026-08-21: this app's own call_web_agent sub-agent (backend-node/
  // agent/subagents/web/) is now a native, fully-tested Playwright-based
  // browser-automation agent covering the exact same ground (navigate,
  // click, fill, screenshot, read text...) plus its own ref_N/auto_id
  // targeting model and tab management -- having both meant the main
  // agent's tool list offered two different ways to "browse a website" for
  // the same keywords, an unnecessary decision point for the model rather
  // than genuinely new capability.
  {
    qualifiedName: 'context7',
    displayName: 'Context7',
    description: 'Looks up current, version-accurate documentation for libraries/frameworks.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp'],
    keywords: ['documentation', 'docs', 'library', 'librairie', 'framework', 'api reference']
  },
  // git/time below both pin `mcp<2.0.0` -- verified live that every one of
  // these reference servers crashes on connect without it: they each
  // declare an open-ended `mcp>=1.0.0` dependency (no upper bound), the
  // real `mcp` package hit a breaking 2.0.0 release (list_tools/
  // list_resources decorators removed, McpError relocated, fastmcp
  // submodule restructured), and uv/uvx resolves that latest 2.x by
  // default -- an upstream packaging gap in these reference servers, not
  // anything specific to this machine. Confirmed the fix, not just the
  // diagnosis: re-ran each one with `--with mcp<2.0.0` added and got a
  // clean connect + tool list every time.
  {
    qualifiedName: 'git',
    displayName: 'Git',
    description: 'Read, search, and manipulate local Git repositories. Requires Python (uv/uvx).',
    runtime: 'uvx',
    command: 'uvx',
    args: ['--with', 'mcp<2.0.0', 'mcp-server-git'],
    keywords: ['git', 'commit', 'repo', 'dépôt', 'branch', 'branche']
  },
  // A `fetch` entry (mcp-server-fetch) used to be here. Removed 2026-08-21:
  // superseded by this app's own call_web_agent (page reading via
  // web_get_text/web_navigate) and call_scraping_agent (scrape_url --
  // cleaner Markdown extraction, saved to disk, Crawl4AI-based), both
  // native and already tested against real pages -- same overlapping-tool
  // reasoning as the `playwright` removal above.
  {
    qualifiedName: 'time',
    displayName: 'Time',
    description: 'Time and timezone conversions. Requires Python (uv/uvx).',
    runtime: 'uvx',
    command: 'uvx',
    args: ['--with', 'mcp<2.0.0', 'mcp-server-time'],
    keywords: ['time', 'heure', 'timezone', 'fuseau', 'date']
  },
  {
    qualifiedName: 'office',
    displayName: 'Office (Word, Excel, Outlook, PowerPoint...)',
    description:
      'Drives the Word/Excel/Outlook/PowerPoint desktop apps already installed on this PC directly via Windows COM ' +
      'automation: no cloud API, no sign-in, nothing leaves this machine. Requires Windows, Python (uv/uvx), and ' +
      'the actual Office desktop apps installed. Its RunPython tool executes arbitrary code in those apps, as ' +
      'powerful (and to treat with the same care) as this app\'s own execute_command tool.',
    runtime: 'uvx',
    command: 'uvx',
    args: ['officemcp'],
    keywords: [
      'word',
      'excel',
      'outlook',
      'powerpoint',
      'office',
      'email',
      'e-mail',
      'courriel',
      'document',
      'présentation',
      'presentation',
      'tableur',
      'spreadsheet',
      'calendrier',
      'calendar',
      'rendez-vous',
      'meeting'
    ]
  },
  {
    qualifiedName: 'ms-365',
    displayName: 'Microsoft 365 online (SharePoint, OneDrive, Outlook...)',
    description:
      'Cloud service: SharePoint, OneDrive, Outlook mail/calendar and Office files via the Microsoft Graph API ' +
      '(300+ tools), for files/sites/mail that live online, not just on this PC. Requires internet and signs in ' +
      'with your Microsoft account on first use (device-code flow).',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@softeria/ms-365-mcp-server'],
    keywords: ['sharepoint', 'onedrive', 'teams', 'office 365', 'microsoft 365', 'm365', 'cloud']
  },
  // Explicit request: "il manque Google Sheets, Gmail, et calendrier". Real
  // gap, unlike Microsoft (already covered by ms-365 above) -- verified on
  // npm (95+ tools: Docs/Sheets/Drive/Gmail/Calendar/Slides/Forms in one
  // server, real GitHub repo, ~10k downloads/month). Setup is genuinely
  // heavier than every other cloud entry here, though, and worth being
  // upfront about rather than implying it's a one-line paste like a Slack
  // token: Google requires creating a Cloud project, an OAuth consent
  // screen, and downloading a credentials.json file placed in a specific
  // folder -- there is no simple API key for personal Gmail/Sheets access,
  // that's a Google platform constraint, not a shortcoming of this package.
  // No requiredSecrets (same as ms-365) -- there's no env var to inject,
  // the file-based OAuth setup happens outside this app entirely.
  {
    qualifiedName: 'google-workspace',
    displayName: 'Google Workspace (Sheets, Gmail, Calendar, Docs, Drive...)',
    description:
      'Cloud service: Google Sheets, Gmail, Calendar, Docs, Drive, Slides, and Forms (95+ tools) via the official ' +
      'Google APIs. Setup is heavier than other cloud tools here: it needs a Google Cloud project with an OAuth ' +
      'consent screen and a downloaded credentials.json file (no simple API key exists for personal Gmail/Sheets ' +
      'access, per Google\'s own platform rules), then a one-time sign-in with your Google account. See the ' +
      'google-workspace-mcp README for the exact steps.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', 'google-workspace-mcp'],
    keywords: [
      'google',
      'sheets',
      'gmail',
      'mail',
      'e-mail',
      'courriel',
      'calendar',
      'calendrier',
      'docs',
      'drive',
      'slides',
      'forms'
    ]
  },
  {
    // Was @salesforce/mcp (the official package) until 2026-08-28: live-
    // tested and confirmed broken for this catalog's model on every attempt
    // -- it doesn't read credentials from env vars at all, it shells out to
    // the SEPARATE Salesforce CLI (`sf`) and reads whatever org is already
    // authenticated there via an interactive `sf org login web` browser
    // flow, a heavier prerequisite (a whole extra CLI, installed and
    // pre-authenticated outside this app) than anything a pasted secret can
    // satisfy. Replaced with @kirtijha/salesforce-mcp-server, verified
    // working live (64 tools, real connection) using the classic Salesforce
    // username + password + security token flow instead -- a real
    // trade-off worth being upfront about: it's a smaller community
    // package (~2k downloads/month vs. the official one's ~180k) built on
    // the older jsforce library, not Salesforce's own. Kept anyway because
    // it is the only found option that actually fits this catalog's
    // static-secret model at all; the official package structurally cannot.
    qualifiedName: 'salesforce',
    displayName: 'Salesforce',
    description:
      'Read/write records, run flows and reports in your Salesforce org. Cloud service: requires internet and a ' +
      'Salesforce username, password, and security token (community-maintained server, not an official Salesforce package).',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@kirtijha/salesforce-mcp-server'],
    keywords: ['salesforce', 'crm', 'lead', 'opportunity', 'opportunité', 'client'],
    requiredSecrets: ['SALESFORCE_USERNAME', 'SALESFORCE_PASSWORD', 'SALESFORCE_SECURITY_TOKEN', 'SALESFORCE_INSTANCE_URL'],
    secretHelp: {
      SALESFORCE_USERNAME: { hintKey: 'MCP$SECRET_HELP_SALESFORCE_USERNAME' },
      SALESFORCE_PASSWORD: { hintKey: 'MCP$SECRET_HELP_SALESFORCE_PASSWORD' },
      SALESFORCE_SECURITY_TOKEN: { hintKey: 'MCP$SECRET_HELP_SALESFORCE_SECURITY_TOKEN' },
      SALESFORCE_INSTANCE_URL: { hintKey: 'MCP$SECRET_HELP_SALESFORCE_INSTANCE_URL' }
    }
  },
  // An `excel-csv` entry (excel-csv-mcp-server) used to be here. Removed
  // 2026-08-21: this app's own call_office_agent already reads/writes real
  // .xlsx (native Tables, no Excel install needed) as part of its
  // long-established document-generation tools -- same overlap reasoning
  // as the other removals above.
  // A `pdf-reader` catalog entry (@sylphlab/pdf-reader-mcp) used to be here.
  // Removed after live verification found it genuinely broken for this
  // app's use case, not just a config problem: it throws "Absolute paths
  // are not allowed" (it only resolves paths relative to its own detected
  // "project root", useless for reading an arbitrary file from Downloads/
  // Documents/Desktop), and once that was worked around, a second bug
  // surfaced inside the package itself ("Please provide binary data as
  // Uint8Array, rather than Buffer"). Two other PyPI candidates
  // (mcp-pdf-reader, pdf-mcp-server) were also tried -- one exits
  // immediately on connect, the other is a real, working PDF *manipulation*
  // toolkit (merge/split/watermark/encrypt) with no text-extraction tool at
  // all. PDF/DOCX reading is now handled directly by tools.ts's read_file
  // (pdf-parse / mammoth, no MCP round-trip, no path restrictions) instead
  // of depending on this ecosystem for a capability this core.
  // A `sqlite` entry (mcp-server-sqlite) used to be here. Removed
  // 2026-08-21: this app's own call_database_agent (Knex-based) already
  // supports the sqlite driver (db_connect with driver: 'sqlite',
  // file: <path> or ':memory:'), alongside real Postgres/MySQL/SQL Server
  // support the MCP entry never had -- one consistent tool covers strictly
  // more ground than the entry it replaces.
  // No 'ocr' catalog entry -- removed 2026-08-14. It shelled out to a
  // separate `mcp-ocr` Python process, which itself needs a system-installed
  // Tesseract binary -- confirmed absent on this machine (and not something
  // this app can assume any user has). Replaced by extract_text_from_image,
  // a native agent tool (agent/tools.ts) using tesseract.js -- a pure
  // JS/WASM Tesseract build with no external binary dependency at all, so it
  // actually works out of the box instead of failing at runtime.

  // --- Entries below require a secret (Settings > Secrets) to actually
  // authenticate -- each description names the exact secret to add. Every
  // package name/version and its exact env var were independently verified
  // against its own README (npm/PyPI page or linked GitHub repo), not
  // guessed and not trusted from a scraped list -- see the file-level
  // comment. Two packages that were verified but deliberately left OUT:
  // @modelcontextprotocol/server-postgres (deprecated/archived, has a known
  // SQL-injection bypass of its own read-only guard) and
  // @cloudflare/mcp-server-cloudflare (its local-npx flow is superseded by
  // Cloudflare's own hosted/remote servers, not a good fit for a static
  // catalog entry). Google's OAuth-based servers (Gmail, Calendar, Drive)
  // were also researched and left out for now: unlike the device-code flow
  // ms-365/salesforce use (which happens inline, inside a tool call), those
  // need a one-time manual setup outside this app -- create a Google Cloud
  // project, download an OAuth credentials file, run the package's own
  // `auth` subcommand from a terminal -- heavier than "paste a key here",
  // and not worth faking support for.
  {
    qualifiedName: 'notion',
    displayName: 'Notion',
    description:
      "Notion's official MCP server: read/write pages, databases, and comments in your Notion workspace. " +
      'Cloud service: requires internet and a secret named NOTION_TOKEN (a Notion integration token, "ntn_...").',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@notionhq/notion-mcp-server'],
    keywords: ['notion', 'wiki', 'page', 'base de connaissances', 'knowledge base'],
    requiredSecrets: ['NOTION_TOKEN'],
    secretHelp: { NOTION_TOKEN: { url: 'https://www.notion.so/my-integrations', hintKey: 'MCP$SECRET_HELP_NOTION_TOKEN' } }
  },
  {
    qualifiedName: 'brave-search',
    displayName: 'Brave Search',
    description:
      'Web search via the Brave Search API. Cloud service: requires internet and a secret named BRAVE_API_KEY.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-brave-search'],
    keywords: ['recherche web', 'web search', 'cherche sur internet', 'search the internet'],
    requiredSecrets: ['BRAVE_API_KEY'],
    // Brave migrated its API dashboard to a new subdomain -- confirmed live
    // 2026-08-31 the old api.search.brave.com/app/keys URL now 403s,
    // api-dashboard.search.brave.com/app/keys is the current one (redirects
    // to /login the same way every other link here does).
    secretHelp: { BRAVE_API_KEY: { url: 'https://api-dashboard.search.brave.com/app/keys' } }
  },
  {
    qualifiedName: 'github',
    displayName: 'GitHub',
    description:
      'Read/write GitHub repositories, issues, and pull requests. Cloud service: requires internet and a secret ' +
      'named GITHUB_PERSONAL_ACCESS_TOKEN.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    keywords: ['github', 'pull request', 'issue', 'dépôt github', 'repository'],
    requiredSecrets: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
    secretHelp: { GITHUB_PERSONAL_ACCESS_TOKEN: { url: 'https://github.com/settings/tokens', hintKey: 'MCP$SECRET_HELP_GITHUB_TOKEN' } }
  },
  // Was @modelcontextprotocol/server-gitlab until 2026-08-28: live-tested
  // and confirmed broken on every attempt, not just here -- its tool
  // schemas fail the current MCP SDK's own validation ("inputSchema.type"
  // isn't "object"), so listTools() throws before a single tool is ever
  // usable, regardless of credentials; on top of that, npm itself marks
  // the package "no longer supported" at install time. Replaced with
  // @zereight/mcp-gitlab, verified working live (117 tools, real
  // connection, same GITLAB_PERSONAL_ACCESS_TOKEN env var so nobody who
  // already configured this secret has to change anything) -- actively
  // maintained (~437k downloads/month, updated the same day this was
  // checked). GITLAB_API_URL is pinned to gitlab.com's API via staticEnv
  // (the vast majority case) rather than asked as a secret -- a
  // self-hosted GitLab instance isn't covered by this simple default,
  // same trade-off this catalog already makes elsewhere for the common
  // case over full generality.
  {
    qualifiedName: 'gitlab',
    displayName: 'GitLab',
    description:
      'Read/write GitLab projects, issues, and merge requests. Cloud service: requires internet and a secret ' +
      'named GITLAB_PERSONAL_ACCESS_TOKEN. Talks to gitlab.com -- a self-hosted GitLab instance is not supported here.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@zereight/mcp-gitlab@latest'],
    keywords: ['gitlab', 'merge request', 'issue', 'dépôt gitlab'],
    requiredSecrets: ['GITLAB_PERSONAL_ACCESS_TOKEN'],
    staticEnv: { GITLAB_API_URL: 'https://gitlab.com/api/v4' },
    secretHelp: {
      GITLAB_PERSONAL_ACCESS_TOKEN: { url: 'https://gitlab.com/-/user_settings/personal_access_tokens', hintKey: 'MCP$SECRET_HELP_GITLAB_TOKEN' }
    }
  },
  {
    qualifiedName: 'google-maps',
    displayName: 'Google Maps',
    description:
      'Geocoding, directions, place search, and distance calculations. Cloud service: requires internet and a ' +
      'secret named GOOGLE_MAPS_API_KEY.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-google-maps'],
    keywords: ['carte', 'map', 'itinéraire', 'directions', 'adresse', 'address', 'distance'],
    requiredSecrets: ['GOOGLE_MAPS_API_KEY'],
    secretHelp: {
      GOOGLE_MAPS_API_KEY: { url: 'https://console.cloud.google.com/google/maps-apis/credentials', hintKey: 'MCP$SECRET_HELP_GOOGLE_MAPS_API_KEY' }
    }
  },
  {
    qualifiedName: 'redis',
    displayName: 'Redis',
    description:
      'Read/write a Redis key-value database. Requires a secret named REDIS_URL (e.g. redis://localhost:6379) ' +
      'pointing at a Redis server reachable from this machine.',
    runtime: 'npx',
    command: 'npx',
    // This package takes the URL as a positional CLI arg, not an env var --
    // {{REDIS_URL}} is substituted in by mcp.ts from the secret of the same
    // name right before the process is spawned.
    args: ['-y', '@modelcontextprotocol/server-redis', '{{REDIS_URL}}'],
    keywords: ['redis', 'cache', 'base clé-valeur'],
    requiredSecrets: ['REDIS_URL'],
    secretHelp: { REDIS_URL: { hintKey: 'MCP$SECRET_HELP_REDIS_URL' } }
  },
  {
    qualifiedName: 'aws-kb-retrieval',
    displayName: 'AWS Knowledge Base',
    description:
      'Retrieves answers from an AWS Bedrock Knowledge Base. Cloud service: requires internet and secrets named ' +
      'AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and AWS_REGION.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-aws-kb-retrieval'],
    keywords: ['aws', 'bedrock', 'knowledge base', 'base de connaissances aws'],
    requiredSecrets: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_REGION'],
    secretHelp: {
      AWS_ACCESS_KEY_ID: { url: 'https://console.aws.amazon.com/iam/home#/security_credentials', hintKey: 'MCP$SECRET_HELP_AWS_ACCESS_KEY_ID' },
      AWS_SECRET_ACCESS_KEY: { hintKey: 'MCP$SECRET_HELP_AWS_SECRET_ACCESS_KEY' },
      AWS_REGION: { hintKey: 'MCP$SECRET_HELP_AWS_REGION' }
    }
  },
  // A `puppeteer` entry (@modelcontextprotocol/server-puppeteer) used to be
  // here. Removed: verified live it's explicitly marked "no longer
  // supported" by its own maintainers at install time (npm deprecation
  // warning), on top of depending on a puppeteer version the package itself
  // says is unsupported. Playwright above already covers the same
  // browser-automation need and is the actively maintained option.
  {
    qualifiedName: 'slack',
    displayName: 'Slack',
    description:
      'Read and post messages in Slack channels. Cloud service: requires internet and secrets named ' +
      'SLACK_BOT_TOKEN (starts with "xoxb-") and SLACK_TEAM_ID.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-slack'],
    keywords: ['slack', 'message', 'canal', 'channel'],
    requiredSecrets: ['SLACK_BOT_TOKEN', 'SLACK_TEAM_ID'],
    secretHelp: {
      SLACK_BOT_TOKEN: { url: 'https://api.slack.com/apps', hintKey: 'MCP$SECRET_HELP_SLACK_BOT_TOKEN' },
      SLACK_TEAM_ID: { hintKey: 'MCP$SECRET_HELP_SLACK_TEAM_ID' }
    }
  },
  // Explicit request: Telegram + "communication networks" generally.
  // Verified on npm (not guessed): a real Telegram *user account* login
  // (MTProto -- packages like mcp-telegram) needs an interactive
  // phone-number/OTP sign-in this catalog's static-secrets-only mechanism
  // can't do, so that family was deliberately skipped, same reasoning as
  // the OAuth exclusion noted above. telegram-mcp-bot instead talks to a
  // Telegram *bot* (BotFather token, no interactive step) -- a real
  // constraint (bots only see chats they're messaged in, not arbitrary
  // personal DMs), but the only shape that fits a plain secret. Checked its
  // README directly: setup is "create a bot via @BotFather, message it
  // once" -- built on grammy (the standard Telegram bot framework), maintained.
  {
    qualifiedName: 'telegram-bot',
    displayName: 'Telegram (Bot)',
    description:
      'Send and receive Telegram messages through a bot you create via @BotFather (message the bot once from ' +
      'Telegram after enabling this so it knows where to reply). Cloud service: requires internet and a secret ' +
      'named TELEGRAM_BOT_TOKEN. Talks to whoever messages the bot, not your own personal Telegram account or ' +
      'existing chats (that would need an interactive phone-number sign-in this app does not support).',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', 'telegram-mcp-bot@latest'],
    keywords: ['telegram', 'message', 'bot', 'chat'],
    requiredSecrets: ['TELEGRAM_BOT_TOKEN'],
    secretHelp: { TELEGRAM_BOT_TOKEN: { url: 'https://t.me/BotFather', hintKey: 'MCP$SECRET_HELP_TELEGRAM_BOT_TOKEN' } }
  },
  // A `discord` entry (mcp-discord, DISCORD_TOKEN) used to be here. Removed
  // 2026-08-21: this app's own call_social_agent now covers the exact same
  // ground natively (discord_list_guilds/list_channels/read_messages/
  // send_message via the Discord REST API, DISCORD_BOT_TOKEN) -- unlike
  // telegram-bot above (kept: it's genuinely different from Social's
  // Telegram support, which is a real personal-account login, not a bot),
  // this one was a near-exact duplicate of a native tool doing the same
  // job the same way.
  // Resend's own official package (github.com/resend) -- sends real email,
  // the one "communication network" a bot-style token genuinely covers
  // fully (unlike Telegram/Discord's "only chats it's part of" limits).
  {
    qualifiedName: 'resend-email',
    displayName: 'Email (Resend)',
    description:
      'Send transactional/marketing email through Resend, and manage contacts/broadcasts/domains. Cloud service: ' +
      'requires internet, a secret named RESEND_API_KEY, and a domain verified in your Resend account to send from.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', 'resend-mcp'],
    keywords: ['email', 'mail', 'courriel', 'envoyer', 'send', 'resend'],
    requiredSecrets: ['RESEND_API_KEY'],
    secretHelp: { RESEND_API_KEY: { url: 'https://resend.com/api-keys' } }
  },
  {
    qualifiedName: 'hubspot',
    displayName: 'HubSpot',
    description:
      "HubSpot's official MCP server: contacts, deals, companies, and marketing data in your HubSpot CRM. Cloud " +
      'service: requires internet and a secret named HUBSPOT_PRIVATE_APP_ACCESS_TOKEN.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@hubspot/mcp-server'],
    keywords: ['hubspot', 'crm', 'contact', 'deal', 'marketing'],
    requiredSecrets: ['HUBSPOT_PRIVATE_APP_ACCESS_TOKEN'],
    secretHelp: {
      // HubSpot renamed "Private Apps" to "Legacy apps" and the direct URL
      // now requires an account-specific portal ID we can't know ahead of
      // time (confirmed live 2026-08-31: the old generic /private-apps URL
      // 404s) -- linking to the login page instead, which redirects into
      // the person's own portal once signed in; the hint spells out the
      // current (renamed) navigation path from there.
      HUBSPOT_PRIVATE_APP_ACCESS_TOKEN: { url: 'https://app.hubspot.com/login', hintKey: 'MCP$SECRET_HELP_HUBSPOT_TOKEN' }
    }
  },
  {
    qualifiedName: 'stripe',
    displayName: 'Stripe',
    description:
      "Stripe's official MCP server: customers, payments, invoices, and subscriptions. Cloud service: requires " +
      'internet and a secret named STRIPE_SECRET_KEY ("sk_...").',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@stripe/mcp'],
    keywords: ['stripe', 'paiement', 'payment', 'facture', 'invoice', 'abonnement', 'subscription'],
    requiredSecrets: ['STRIPE_SECRET_KEY'],
    secretHelp: { STRIPE_SECRET_KEY: { url: 'https://dashboard.stripe.com/apikeys', hintKey: 'MCP$SECRET_HELP_STRIPE_SECRET_KEY' } }
  },
  {
    qualifiedName: 'airtable',
    displayName: 'Airtable',
    description:
      'Read/write Airtable bases, tables, and records. Cloud service: requires internet and a secret named ' +
      'AIRTABLE_API_KEY (a personal access token).',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', 'airtable-mcp-server'],
    keywords: ['airtable', 'base', 'table'],
    requiredSecrets: ['AIRTABLE_API_KEY'],
    secretHelp: { AIRTABLE_API_KEY: { url: 'https://airtable.com/create/tokens', hintKey: 'MCP$SECRET_HELP_AIRTABLE_API_KEY' } }
  },
  {
    qualifiedName: 'mongodb',
    displayName: 'MongoDB',
    description:
      "MongoDB Inc.'s official MCP server: query and manage MongoDB databases and Atlas clusters. Requires a " +
      'secret named MDB_MCP_CONNECTION_STRING (mongodb://... or mongodb+srv://...).',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', 'mongodb-mcp-server'],
    keywords: ['mongodb', 'mongo', 'base de données', 'database', 'nosql'],
    requiredSecrets: ['MDB_MCP_CONNECTION_STRING'],
    secretHelp: { MDB_MCP_CONNECTION_STRING: { hintKey: 'MCP$SECRET_HELP_MDB_MCP_CONNECTION_STRING' } }
  },
  // Was docker-mcp until 2026-08-28: live-tested and confirmed broken on
  // this Windows machine even with Docker Desktop actually installed and
  // running (verified independently via the real `docker` CLI) -- its own
  // source hardcodes the Unix socket path `/var/run/docker.sock` with no
  // Windows named-pipe fallback, so it can never reach the daemon here.
  // Replaced with @hypnosis/docker-mcp-server, verified working live (10
  // tools, real connection to the actual running Docker daemon on this
  // machine) -- its own README is upfront that Windows "has not been run
  // end to end" by its author, but it worked correctly in this live test
  // regardless. No env var needed (DOCKER_MCP_LOCAL was specific to the
  // old package).
  {
    qualifiedName: 'docker',
    displayName: 'Docker',
    description:
      'Community-maintained server to manage local Docker containers (start/stop, logs, cleanup). Requires Docker ' +
      'installed and running on this PC. No account needed.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', '@hypnosis/docker-mcp-server@latest'],
    keywords: ['docker', 'conteneur', 'container']
  },
  {
    qualifiedName: 'jira',
    displayName: 'Jira',
    description:
      'Widely-used community server for Jira issues and sprints. Cloud service: requires internet and secrets ' +
      'named JIRA_URL (e.g. https://yourcompany.atlassian.net), JIRA_USERNAME (your account email), and ' +
      'JIRA_API_TOKEN. Requires Python (uv/uvx).',
    runtime: 'uvx',
    command: 'uvx',
    args: ['mcp-atlassian'],
    keywords: ['jira', 'ticket', 'sprint', 'atlassian'],
    requiredSecrets: ['JIRA_URL', 'JIRA_USERNAME', 'JIRA_API_TOKEN'],
    secretHelp: {
      JIRA_URL: { hintKey: 'MCP$SECRET_HELP_ATLASSIAN_URL' },
      JIRA_USERNAME: { hintKey: 'MCP$SECRET_HELP_ATLASSIAN_USERNAME' },
      JIRA_API_TOKEN: { url: 'https://id.atlassian.com/manage-profile/security/api-tokens', hintKey: 'MCP$SECRET_HELP_ATLASSIAN_API_TOKEN' }
    }
  },
  {
    qualifiedName: 'confluence',
    displayName: 'Confluence',
    description:
      'Widely-used community server for Confluence pages and spaces. Cloud service: requires internet and secrets ' +
      'named CONFLUENCE_URL, CONFLUENCE_USERNAME (your account email), and CONFLUENCE_API_TOKEN. Requires Python ' +
      '(uv/uvx).',
    runtime: 'uvx',
    command: 'uvx',
    args: ['mcp-atlassian'],
    keywords: ['confluence', 'wiki', 'espace', 'space', 'atlassian'],
    requiredSecrets: ['CONFLUENCE_URL', 'CONFLUENCE_USERNAME', 'CONFLUENCE_API_TOKEN'],
    secretHelp: {
      CONFLUENCE_URL: { hintKey: 'MCP$SECRET_HELP_ATLASSIAN_URL' },
      CONFLUENCE_USERNAME: { hintKey: 'MCP$SECRET_HELP_ATLASSIAN_USERNAME' },
      CONFLUENCE_API_TOKEN: { url: 'https://id.atlassian.com/manage-profile/security/api-tokens', hintKey: 'MCP$SECRET_HELP_ATLASSIAN_API_TOKEN' }
    }
  },
  // An `everything-search` entry (mcp-server-everything-search) used to be
  // here. Removed 2026-08-21 after live testing revealed it's broken by
  // default for virtually anyone, not just this machine: its own Python
  // source (search_interface.py) hardcodes
  // `os.getenv('EVERYTHING_SDK_PATH', 'D:\\dev\\tools\\Everything-SDK\\dll\\
  // Everything64.dll')` -- a real upstream bug, that fallback is the
  // package AUTHOR's own dev-machine path, not a sensible default. It only
  // works if the user has voidtools' Everything app AND its SDK installed
  // AND manually sets EVERYTHING_SDK_PATH themselves -- a real setup step
  // this catalog never surfaced (no requiredSecrets/staticEnv for it), so
  // in practice this entry silently failed to connect for every real user,
  // not a config mistake on our side to fix.
  {
    qualifiedName: 'linear',
    displayName: 'Linear',
    description:
      'Read/write Linear issues and projects. Cloud service: requires internet and a secret named LINEAR_API_KEY.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', 'linear-mcp-server'],
    keywords: ['linear', 'ticket', 'issue', 'projet', 'project'],
    requiredSecrets: ['LINEAR_API_KEY'],
    secretHelp: { LINEAR_API_KEY: { url: 'https://linear.app/settings/account/security', hintKey: 'MCP$SECRET_HELP_LINEAR_API_KEY' } }
  },
  {
    qualifiedName: 'todoist',
    displayName: 'Todoist',
    description:
      'Read/write Todoist tasks and projects. Cloud service: requires internet and a secret named TODOIST_API_KEY.',
    runtime: 'npx',
    command: 'npx',
    args: ['-y', 'todoist-mcp'],
    keywords: ['todoist', 'tâche', 'task', 'to-do', 'liste de tâches'],
    requiredSecrets: ['TODOIST_API_KEY'],
    secretHelp: { TODOIST_API_KEY: { url: 'https://todoist.com/app/settings/integrations/developer' } }
  }
  // A `kubernetes` entry (mcp-server-kubernetes) was researched and verified
  // to exist/work, but deliberately left out after a security pass: its
  // GitHub Security Advisory history (checked via api.github.com/advisories)
  // shows 5 advisories in the ~12 months before this catalog was written,
  // including repeated HIGH-severity command/argument-injection bugs
  // (GHSA-gjv4-ghm7-q58q, GHSA-4xqg-gf5c-ghwq, GHSA-cr22-wjx7-2w6m) and a
  // bearer-token-exfiltration one (GHSA-6mx4-4h42-r8vh, patched in 3.7.0).
  // The most recent one is patched in the current release, but the pattern
  // -- a new injection-class vuln surfacing every couple of months in a tool
  // that gives an LLM shell-level access to (potentially production)
  // clusters -- is a materially different risk profile than the rest of
  // this catalog, and not a good fit for a general office-employee desktop
  // assistant. Revisit only if this stabilizes with a long clean track
  // record, not just "the last known one got fixed".
];

export function listCatalog(): CatalogServer[] {
  return CATALOG;
}

export function searchCatalog(query: string): CatalogServer[] {
  const q = query.trim().toLowerCase();
  if (!q) return CATALOG;
  return CATALOG.filter(
    (s) =>
      s.displayName.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      s.qualifiedName.includes(q) ||
      s.keywords.some((k) => k.includes(q))
  );
}

export function getCatalogServer(qualifiedName: string): CatalogServer | undefined {
  return CATALOG.find((s) => s.qualifiedName === qualifiedName);
}

// The subtitle shown on the MCP screen needs to be translatable (15 locales,
// see frontend-svelte/static/locales) -- rather than sending the hardcoded
// English `description` string over the API, routes.ts sends this i18n key
// instead and the frontend resolves it via svelte-i18n, same as every other
// piece of UI text. Naming convention only, no per-entry key to maintain.
export function descriptionKey(qualifiedName: string): string {
  return `MCP$DESC_${qualifiedName.toUpperCase().replace(/-/g, '_')}`;
}

// Which catalog servers are actually relevant to this specific message --
// same trigger-phrase pattern bundled-skills.ts already uses for knowledge
// skills, applied here so a turn doesn't pay to spawn all dozen-plus catalog
// servers as child processes just to answer "salut". Custom (non-catalog)
// servers a person explicitly added are never subject to this filter -- see
// mcp.ts's connectMcpServers, which only calls this for source='catalog' rows.
export function relevantCatalogNames(latestUserText: string): Set<string> {
  const lower = latestUserText.toLowerCase();
  return new Set(CATALOG.filter((s) => s.keywords.some((k) => lower.includes(k))).map((s) => s.qualifiedName));
}
