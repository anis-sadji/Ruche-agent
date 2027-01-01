import { isWindows } from '../../platform';
import * as nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';

import { exec, execFile } from 'child_process';
import { createOAuthState, isOAuthProvider } from '../../../auth/oauth-state';

async function authenticateProvider(args: Record<string, unknown>): Promise<string> {
  // The value ends up in a command line and a PowerShell script below.
  const provider = args.provider;
  if (!isOAuthProvider(provider)) return 'Refused: provider must be "google" or "microsoft".';
  const port = Number(process.env.PORT) || 3010;
  // Purely alphanumeric marker (provider name + random hex) -- safe to embed
  // unescaped in a URL query string, an HTML <title>, and a PowerShell
  // -like pattern all at once, no injection surface anywhere it's used.
  const marker = createOAuthState(provider);

  const url = provider === 'microsoft'
    ? `http://localhost:${port}/api/auth/microsoft/login?state=${marker}`
    : `http://localhost:${port}/api/auth/google/login?state=${marker}`;

  return new Promise((resolve) => {
    // Lance Edge via 'start' car 'msedge' seul n'est pas dans le PATH
    exec(`start msedge --app="${url}" --window-size=500,650`, (error) => {
      if (error) {
        import('open').then(open => open.default(url));
      }
    });

    const { getSecretsEnv } = require('../../../secrets/service');
    const key = provider === 'microsoft' ? 'MICROSOFT_OAUTH_TOKEN' : 'GOOGLE_OAUTH_TOKEN';
    const oldToken = getSecretsEnv()[key];

    let attempts = 0;
    const maxAttempts = 120;

    // Bug found live 2026-08-13: the callback page's own window.close()
    // never actually closes this window -- verified with a local repro
    // launched the exact same way (Chromium blocks a script from
    // self-closing a window once its session history has more than one
    // entry, which the real login/consent navigation always produces
    // before landing here). No client-side fix exists for that; closing it
    // has to come from outside the page.
    //
    // First attempt: Get-Process msedge | Where MainWindowTitle -like ... |
    // CloseMainWindow(). REJECTED after live testing: when Edge
    // is already running for the shared/default profile (the common case --
    // this is not an isolated per-auth profile), the new --app window shares
    // its OS process with the user's other already-open Edge windows, and
    // .NET's Process object only ever exposes ONE MainWindowTitle per
    // process -- verified live that after opening the marked auth window,
    // Get-Process showed ONLY the marked title, with the user's other,
    // already-open Edge window (a real Google Cloud Console tab) completely
    // invisible to this query even though it was still genuinely open. Had
    // this shipped, it could have closed the WRONG window whenever Windows'
    // pick of "the process's main window" landed on something other than
    // our auth popup.
    //
    // Fixed with a real Win32 EnumWindows walk instead of the Process
    // abstraction -- operates on actual top-level window handles (one per
    // window, not per process), reads each one's real title via
    // GetWindowText, and PostMessage(WM_CLOSE) only the one matching our
    // marker -- the same message a user clicking the window's own X button
    // sends, so it's not subject to the same-page-script restriction above.
    // Verified live: with two Edge windows open on the same shared profile
    // (the marked auth popup + that same Cloud Console tab), this closed
    // only the marked one and left the other completely untouched.
    const closeAuthWindow = () => {
      const script = `
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class YAuthWinCloser {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  public const uint WM_CLOSE = 0x0010;
}
"@
$marker = '${marker}'
$cb = {
  param($hWnd, $lParam)
  if ([YAuthWinCloser]::IsWindowVisible($hWnd)) {
    $len = [YAuthWinCloser]::GetWindowTextLength($hWnd)
    if ($len -gt 0) {
      $sb = New-Object System.Text.StringBuilder ($len + 1)
      [YAuthWinCloser]::GetWindowText($hWnd, $sb, $sb.Capacity) | Out-Null
      if ($sb.ToString() -like "*$marker*") {
        [YAuthWinCloser]::PostMessage($hWnd, [YAuthWinCloser]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
      }
    }
  }
  return $true
}
[YAuthWinCloser]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
`;
      if (isWindows) execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], () => {});
    };

    const interval = setInterval(() => {
      attempts++;
      const currentToken = getSecretsEnv()[key];
      if (currentToken && currentToken !== oldToken) {
        clearInterval(interval);
        closeAuthWindow();
        resolve(`Authentification réussie pour ${provider}. Vous pouvez continuer.`);
      } else if (attempts >= maxAttempts) {
        clearInterval(interval);
        resolve(`Le délai d'attente pour l'authentification ${provider} a expiré.`);
      }
    }, 1000);
  });
}

export async function runEmailingTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  switch (name) {
    case 'email_send':
      return await emailSend(args, workspaceDir);
    case 'email_read':
      return await emailRead(args, workspaceDir);
    case 'calendar_generate_event':
      return await calendarGenerateEvent(args, workspaceDir);
    case 'calendar_create_event':
      return await createCalendarEvent(args);
    case 'calendar_find_meeting_time':
      return await findMeetingTime(args);
    case 'authenticate_provider':
      return await authenticateProvider(args);
    default:
      throw new Error(`Outil non reconnu par le sous-agent emailing: ${name}`);
  }
}

// Bug found live 2026-08-14: nodemailer's OAuth2 auto-refresh (triggered
// when it decides a token needs renewing) defaults to Google's token
// endpoint -- fine for provider 'google' (that's the right endpoint), but
// silently wrong for 'microsoft'. Now that emailSend/emailRead always call
// ensureValidMicrosoftAccessToken() (auth/service.ts) *before* building this
// config, the Microsoft access token handed in here is already guaranteed
// fresh, so nodemailer never needs to refresh it itself -- clientId/
// clientSecret/refreshToken are deliberately omitted for microsoft so
// nodemailer has no path to attempt a (wrong-endpoint) refresh of its own.
function getSmtpConfig(user: string, accessToken: string, provider: 'google' | 'microsoft') {
  const host = provider === 'microsoft' ? 'smtp-mail.outlook.com' : 'smtp.gmail.com';
  const port = provider === 'microsoft' ? 587 : 465;
  const secure = provider === 'microsoft' ? false : true;

  if (!user || !accessToken) {
    throw new Error("L'authentification a échoué. Aucun jeton OAuth2 valide n'a été fourni.");
  }

  const auth: { type: 'OAuth2'; user: string; accessToken: string; clientId?: string; clientSecret?: string; refreshToken?: string } = {
    type: 'OAuth2',
    user,
    accessToken
  };

  if (provider === 'google') {
    const { getSecretsEnv } = require('../../../secrets/service');
    const env = getSecretsEnv();
    auth.clientId = process.env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_ID;
    auth.clientSecret = process.env.GOOGLE_CLIENT_SECRET || env.GOOGLE_CLIENT_SECRET;
    auth.refreshToken = env.GOOGLE_REFRESH_TOKEN;
  }

  return { host, port, secure, auth };
}

// Confirmed live 2026-08-14 (real reproduction against outlook.office365.com
// with a genuinely expired token): nodemailer throws err.code === 'EAUTH' /
// err.responseCode === 535, ImapFlow throws err.authenticationFailed ===
// true -- both distinct from a generic network/format error. Recognizing
// these specifically lets a truly dead/expired/revoked token surface as the
// same actionable [OAUTH_REQUIRED] reconnect prompt already used for a
// token that's simply missing, instead of a raw SMTP/IMAP error string the
// agent has no clear instruction to act on.
function isAuthError(err: any): boolean {
  if (!err) return false;
  if (err.code === 'EAUTH') return true;
  if (err.responseCode === 535 || err.responseCode === 401) return true;
  if (err.authenticationFailed === true) return true;
  return false;
}

function getImapConfig(user: string, accessToken: string, provider: 'google' | 'microsoft') {
  const host = provider === 'microsoft' ? 'outlook.office365.com' : 'imap.gmail.com';
  const port = 993;
  
  if (!user || !accessToken) {
    throw new Error("L'authentification a échoué. Aucun jeton OAuth2 valide n'a été fourni.");
  }
  
  return { 
    host, 
    port, 
    secure: true, 
    auth: { 
      user, 
      accessToken 
    }, 
    logger: false as const 
  };
}

async function emailSend(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const to = args.to as string;
  const subject = args.subject as string;
  const body = args.body as string;
  const attachments = (args.attachments as string[]) || [];

  const provider = (args.provider as 'google' | 'microsoft') || 'google';

  // Import local pour ne pas créer de dépendance circulaire
  const { getSecretsEnv } = require('../../../secrets/service');
  const user = provider === 'microsoft' ? getSecretsEnv().MICROSOFT_EMAIL_USER : getSecretsEnv().GOOGLE_EMAIL_USER;

  if (!user || !getSecretsEnv()[provider === 'microsoft' ? 'MICROSOFT_OAUTH_TOKEN' : 'GOOGLE_OAUTH_TOKEN']) {
    throw new Error(`[OAUTH_REQUIRED] Vous n'êtes pas connecté à ${provider}. Appelez l'outil 'authenticate_provider' avec l'argument provider="${provider}" pour lancer l'ouverture native.`);
  }

  // Microsoft access tokens are short-lived and have no built-in refresh via
  // nodemailer (see getSmtpConfig's own doc comment) -- ensureValidMicrosoftAccessToken
  // (auth/service.ts) refreshes it first if it's expired or close to it.
  // Google's token is used as-is; nodemailer refreshes it itself when needed
  // (clientId/clientSecret/refreshToken are passed for that in getSmtpConfig).
  const { ensureValidMicrosoftAccessToken } = require('../../../auth/service');
  const accessToken = provider === 'microsoft' ? await ensureValidMicrosoftAccessToken() : getSecretsEnv().GOOGLE_OAUTH_TOKEN;

  const config = getSmtpConfig(user, accessToken, provider);
  const transporter = nodemailer.createTransport(config);

  const mailOptions: any = {
    from: config.auth.user,
    to,
    subject,
    text: body
  };

  if (attachments.length > 0) {
    mailOptions.attachments = attachments.map(att => ({ path: att }));
  }

  try {
    const info = await transporter.sendMail(mailOptions);
    return `E-mail envoyé avec succès à ${to}. ID: ${info.messageId}`;
  } catch (err: any) {
    if (isAuthError(err)) {
      throw new Error(`[OAUTH_REQUIRED] La connexion à ${provider} a expiré ou n'est plus valide. Appelez l'outil 'authenticate_provider' avec l'argument provider="${provider}" pour vous reconnecter.`);
    }
    throw new Error(`Erreur lors de l'envoi de l'e-mail via SMTP: ${err.message}`);
  }
}

// Bug found live 2026-08-14, root-caused thoroughly before concluding this:
// reading Outlook mail via IMAP kept failing with "User is authenticated but
// not connected" even with a fresh token, even right after enabling IMAP in
// the account settings, and even on a brand-new raw IMAP connection (bypassing
// ImapFlow to rule out a library-level misinterpretation). A direct check of
// the actual granted OAuth scope confirmed IMAP.AccessAsUser.All WAS present
// -- so not a permissions problem either. This matches a long-standing,
// still-unresolved Microsoft/Exchange server-side IMAP bug (reported since
// 2014). Fixed by moving Outlook reads off IMAP entirely onto Microsoft
// Graph (graph.microsoft.com/v1.0/me/messages) -- a completely separate
// system gated only by OAuth scope consent, not the account's IMAP toggle,
// so it sidesteps the bug rather than working around it. Sending mail stays
// on SMTP (never had this problem); Gmail reading stays on IMAP too (no bug
// there either) -- this only replaces the Outlook *read* path.
// Crude but dependency-free -- good enough to make an HTML email body
// readable as plain text for the agent/user, not meant to be a full HTML
// renderer. Strips tags, collapses whitespace, decodes the handful of
// entities that actually show up in real mail.
function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const MAX_BODY_CHARS = 3000;
function truncateBody(text: string): string {
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}\n[...tronqué]` : text;
}

// Explicit request 2026-08-14: default destination for extracted
// attachments follows the app's own existing document-filing convention --
// same "Desktop/ruche" folder resolveInWorkspace (agent/tools.ts) already
// uses for any file saved with a bare name, just with its own
// "pieces-jointes" subfolder so extracted attachments don't get mixed in
// with everything else saved there. Overridable per-call (attachments_folder
// on email_read) when the user wants them somewhere else instead.
const DEFAULT_ATTACHMENTS_DIR = path.join(os.homedir(), 'Desktop', 'ruche', 'pieces-jointes');

async function saveAttachmentBuffer(filename: string, buffer: Buffer, destDir: string): Promise<string> {
  await fs.mkdir(destDir, { recursive: true });
  const safeName = (filename || `piece-jointe-${Date.now()}`).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 200);
  const { name, ext } = path.parse(safeName);
  let finalPath = path.join(destDir, safeName);
  let counter = 1;
  while (fsSync.existsSync(finalPath)) {
    finalPath = path.join(destDir, `${name} (${counter})${ext}`);
    counter++;
  }
  await fs.writeFile(finalPath, buffer);
  return finalPath;
}

// Bug found live 2026-08-14, root-caused thoroughly before concluding this:
// reading Outlook mail via IMAP kept failing with "User is authenticated but
// not connected" even with a fresh token, even right after enabling IMAP in
// the account settings, and even on a brand-new raw IMAP connection (bypassing
// ImapFlow to rule out a library-level misinterpretation). A direct check of
// the actual granted OAuth scope confirmed IMAP.AccessAsUser.All WAS present
// -- so not a permissions problem either. This matches a long-standing,
// still-unresolved Microsoft/Exchange server-side IMAP bug (reported since
// 2014). Fixed by moving Outlook reads off IMAP entirely onto Microsoft
// Graph (graph.microsoft.com/v1.0/me/messages) -- a completely separate
// system gated only by OAuth scope consent, not the account's IMAP toggle,
// so it sidesteps the bug rather than working around it. Sending mail stays
// on SMTP (never had this problem); Gmail reading stays on IMAP too (no bug
// there either) -- this only replaces the Outlook *read* path.
async function readOutlookViaGraph(
  count: number,
  since?: string,
  before?: string,
  unreadOnly?: boolean,
  includeBody?: boolean,
  includeOther?: boolean,
  extractAttachments?: boolean,
  attachmentsDestDir?: string
): Promise<string> {
  const { ensureValidMicrosoftGraphAccessToken } = require('../../../auth/service');
  const token = await ensureValidMicrosoftGraphAccessToken();

  const filters: string[] = [];
  if (since) filters.push(`receivedDateTime ge ${new Date(since).toISOString()}`);
  if (before) filters.push(`receivedDateTime le ${new Date(before).toISOString()}`);
  if (unreadOnly) filters.push(`isRead eq false`);
  const filterParam = filters.length > 0 ? `&$filter=${encodeURIComponent(filters.join(' and '))}` : '';
  // inferenceClassification requested but never put in $filter server-side
  // (see the second bug note below) -- filtered client-side per page instead.
  // id/hasAttachments only needed to support extract_attachments (a second
  // call to /messages/{id}/attachments per message, so hasAttachments lets
  // that be skipped entirely for the (usual) case of a message with none).
  const selectFields =
    `id,from,subject,receivedDateTime,inferenceClassification,hasAttachments${includeBody ? ',body' : ''}`;

  // Bug found live 2026-08-14: /me/messages queries the WHOLE mailbox
  // (Inbox, Sent Items, Drafts, everything) instead of just the inbox --
  // confirmed live, self-sent test emails showed up mixed in with genuine
  // received mail. /me/mailFolders/inbox/messages scopes to the actual
  // inbox specifically, matching what getImapConfig's Gmail path already
  // does (SELECT INBOX, never any other folder).
  //
  // Second bug found live 2026-08-14, in the very same request: Graph
  // rejects $orderby=receivedDateTime combined with an
  // inferenceClassification filter in $filter specifically -- confirmed by
  // testing each filter against $orderby individually (isRead: fine;
  // focused: "InefficientFilter, restriction or sort order too complex").
  // First fix attempt: drop $orderby, over-fetch, sort client-side -- WRONG,
  // confirmed live: without $orderby Graph's default order for a filtered
  // set isn't guaranteed to be recency-based at all, so August mail was
  // missing entirely while the "most recent" 24 unordered focused results
  // Graph happened to hand back were all from July. Fixed properly this
  // time: $orderby=receivedDateTime always stays server-side (guaranteed
  // correct, and confirmed compatible with isRead/date filters) --
  // inferenceClassification is requested via $select instead and filtered
  // client-side per page, paginating via @odata.nextLink until enough
  // focused messages are found or MAX_MESSAGES_SCANNED is hit (a mailbox
  // that's mostly "Other" shouldn't be able to trigger unbounded scanning).
  const PAGE_SIZE = Math.max(count * 2, 10);
  const MAX_MESSAGES_SCANNED = 200;
  let url: string | null =
    `https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$top=${PAGE_SIZE}&$orderby=receivedDateTime desc&$select=${selectFields}${filterParam}`;

  const matched: any[] = [];
  let scanned = 0;
  while (url && matched.length < count && scanned < MAX_MESSAGES_SCANNED) {
    const res: Response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const data: any = await res.json();

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error(`[OAUTH_REQUIRED] La connexion à microsoft (Graph) a expiré ou n'est plus valide. Appelez l'outil 'authenticate_provider' avec l'argument provider="microsoft" pour vous reconnecter.`);
      }
      throw new Error(`Erreur lors de la lecture via Microsoft Graph: ${data?.error?.message || res.statusText}`);
    }

    const page: any[] = data.value || [];
    scanned += page.length;
    for (const m of page) {
      if (includeOther || m.inferenceClassification === 'focused') {
        matched.push(m);
        if (matched.length >= count) break;
      }
    }
    url = data['@odata.nextLink'] || null;
  }

  const messages: string[] = [];
  for (const m of matched) {
    const from = m.from?.emailAddress?.address || 'Inconnu';
    let entry = `De: ${from}\nSujet: ${m.subject || '(Sans sujet)'}\nDate: ${m.receivedDateTime}`;
    if (includeBody && m.body?.content) {
      const bodyText = m.body.contentType === 'html' ? stripHtml(m.body.content) : m.body.content;
      entry += `\nContenu:\n${truncateBody(bodyText)}`;
    }
    if (extractAttachments && m.hasAttachments && m.id) {
      const attRes = await fetch(`https://graph.microsoft.com/v1.0/me/messages/${m.id}/attachments`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const attData: any = await attRes.json();
      const saved: string[] = [];
      if (attRes.ok) {
        for (const att of attData.value || []) {
          // fileAttachment is the normal "actual file" kind -- itemAttachment
          // (a forwarded email/contact/event embedded as an attachment) and
          // referenceAttachment (a OneDrive/SharePoint link, not real file
          // content) are deliberately skipped, there's no file content to save.
          if (att['@odata.type'] === '#microsoft.graph.fileAttachment' && att.contentBytes) {
            const savedPath = await saveAttachmentBuffer(
              att.name || 'piece-jointe',
              Buffer.from(att.contentBytes, 'base64'),
              attachmentsDestDir || DEFAULT_ATTACHMENTS_DIR
            );
            saved.push(savedPath);
          }
        }
      }
      if (saved.length > 0) entry += `\nPièces jointes enregistrées :\n${saved.join('\n')}`;
    }
    messages.push(`${entry}\n---\n`);
  }

  return messages.length > 0
    ? `Derniers e-mails (${messages.length}):\n\n${messages.join('\n')}`
    : "La boîte de réception est vide.";
}

async function emailRead(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const count = (args.count as number) || 5;
  const provider = (args.provider as 'google' | 'microsoft') || 'google';
  const since = args.since as string | undefined;
  const before = args.before as string | undefined;
  const unreadOnly = args.unread_only as boolean | undefined;
  const includeBody = args.include_body as boolean | undefined;
  const includeOther = args.include_other as boolean | undefined;
  const extractAttachments = args.extract_attachments as boolean | undefined;
  // Default destination matches the app's existing "Desktop/ruche" filing
  // convention (see DEFAULT_ATTACHMENTS_DIR's own doc comment) -- overridable
  // per-call when the user wants attachments saved somewhere else instead.
  // Bare filenames/relative paths resolve against the workspace, same rule
  // resolveInWorkspace (agent/tools.ts) uses everywhere else in this app.
  const attachmentsFolderArg = args.attachments_folder as string | undefined;
  const attachmentsDestDir = attachmentsFolderArg
    ? (path.isAbsolute(attachmentsFolderArg) ? attachmentsFolderArg : path.join(workspaceDir, attachmentsFolderArg))
    : undefined;

  const { getSecretsEnv } = require('../../../secrets/service');
  const user = provider === 'microsoft' ? getSecretsEnv().MICROSOFT_EMAIL_USER : getSecretsEnv().GOOGLE_EMAIL_USER;

  if (!user || !getSecretsEnv()[provider === 'microsoft' ? 'MICROSOFT_OAUTH_TOKEN' : 'GOOGLE_OAUTH_TOKEN']) {
    throw new Error(`[OAUTH_REQUIRED] Vous n'êtes pas connecté à ${provider}. Appelez l'outil 'authenticate_provider' avec l'argument provider="${provider}" pour lancer l'ouverture native.`);
  }

  if (provider === 'microsoft') {
    return await readOutlookViaGraph(count, since, before, unreadOnly, includeBody, includeOther, extractAttachments, attachmentsDestDir);
  }

  // Google stays on IMAP -- no equivalent bug ever seen here. Still uses
  // ensureValidGoogleAccessToken (auth/service.ts) though: this raw IMAP
  // path had the same gap Microsoft's did before its own fix -- the stored
  // token was used as-is with nothing to refresh it if stale (Google's SMTP
  // *send* path was the only one nodemailer's own OAuth2 refresh ever
  // covered).
  const { ensureValidGoogleAccessToken } = require('../../../auth/service');
  const accessToken = await ensureValidGoogleAccessToken();
  const config = getImapConfig(user, accessToken, provider);
  const client = new ImapFlow(config);

  // mailparser's simpleParser turns the raw RFC822 source ImapFlow can fetch
  // (source: true) into a proper {text, html, ...} object -- hand-rolling
  // MIME parsing (multipart/alternative, quoted-printable/base64 encoding,
  // charsets) is exactly the kind of thing that looks simple and isn't;
  // mailparser is the same author's own companion library for this, built
  // to pair with ImapFlow specifically.
  async function extractEnvelopeAndBody(msg: any): Promise<string> {
    const from = msg.envelope?.from ? msg.envelope.from.map((f: any) => f.address).join(', ') : 'Inconnu';
    let entry = `De: ${from}\nSujet: ${msg.envelope?.subject || '(Sans sujet)'}\nDate: ${msg.envelope?.date}`;
    if ((includeBody || extractAttachments) && msg.source) {
      const parsed = await simpleParser(msg.source);
      if (includeBody) {
        const bodyText = parsed.text || (parsed.html ? stripHtml(parsed.html) : '');
        if (bodyText) entry += `\nContenu:\n${truncateBody(bodyText)}`;
      }
      if (extractAttachments && parsed.attachments?.length > 0) {
        const saved: string[] = [];
        for (const att of parsed.attachments) {
          const savedPath = await saveAttachmentBuffer(
            att.filename || 'piece-jointe',
            att.content,
            attachmentsDestDir || DEFAULT_ATTACHMENTS_DIR
          );
          saved.push(savedPath);
        }
        entry += `\nPièces jointes enregistrées :\n${saved.join('\n')}`;
      }
    }
    return `${entry}\n---\n`;
  }

  try {
    await client.connect();
    let lock = await client.getMailboxLock('INBOX');
    try {
      const messages: string[] = [];
      // source: true is needed whenever we're going to run mailparser at
      // all -- for the body text (includeBody) or to reach parsed.attachments
      // (extractAttachments), not just the former.
      const fetchQuery = (includeBody || extractAttachments) ? { envelope: true, source: true } : { envelope: true };
      // Parity fix 2026-08-14: include_other was being read from args but
      // never actually passed down to this branch -- confirmed live, Gmail
      // had no equivalent to Outlook's Focused-Inbox default at all. Gmail's
      // own equivalent is its category tabs (Primary/Social/Promotions/...),
      // reachable over plain IMAP via Gmail's X-GM-RAW search extension
      // (ImapFlow exposes it directly as the `gmailraw` search field) --
      // same "category:primary by default, everything if include_other"
      // behavior as Outlook now has, just a different underlying mechanism.
      const useSearch = Boolean(since || before || unreadOnly || !includeOther);
      if (useSearch) {
        // IMAP SEARCH's SINCE/BEFORE only have day granularity (no time-of-day
        // component in the protocol itself), but that's fine for the
        // "period/ancienneté" filtering this is for -- exact-hour precision
        // was never the ask.
        const searchQuery: { since?: Date; before?: Date; seen?: boolean; gmailraw?: string } = {};
        if (since) searchQuery.since = new Date(since);
        if (before) searchQuery.before = new Date(before);
        if (unreadOnly) searchQuery.seen = false;
        if (!includeOther) searchQuery.gmailraw = 'category:primary';
        const uids = (await client.search(searchQuery, { uid: true })) as number[];
        const mostRecentFirst = (uids || []).sort((a, b) => b - a).slice(0, count);
        for (const uid of mostRecentFirst) {
          const msg = await client.fetchOne(String(uid), fetchQuery, { uid: true });
          if (msg && msg.envelope) {
            messages.push(await extractEnvelopeAndBody(msg));
          }
        }
      } else if (client.mailbox && client.mailbox.exists > 0) {
        const total = client.mailbox.exists;
        for await (let msg of client.fetch({ seq: `${Math.max(1, total - count + 1)}:*` }, fetchQuery)) {
          if (msg.envelope) {
            messages.push(await extractEnvelopeAndBody(msg));
          }
        }
        messages.reverse();
      }
      return messages.length > 0
        ? `Derniers e-mails (${messages.length}):\n\n${messages.join('\n')}`
        : "La boîte de réception est vide.";
    } finally {
      lock.release();
    }
  } catch (err: any) {
    if (isAuthError(err)) {
      throw new Error(`[OAUTH_REQUIRED] La connexion à ${provider} a expiré ou n'est plus valide. Appelez l'outil 'authenticate_provider' avec l'argument provider="${provider}" pour vous reconnecter.`);
    }
    throw new Error(`Erreur lors de la lecture IMAP: ${err.message}`);
  } finally {
    await client.logout();
  }
}

async function calendarGenerateEvent(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const subject = args.subject as string;
  const startDateStr = args.start_date as string;
  const durationMinutes = args.duration_minutes as number;
  const location = (args.location as string) || '';
  const body = (args.body as string) || '';
  
  const start = new Date(startDateStr);
  if (isNaN(start.getTime())) throw new Error("Format de date invalide. Utilisez YYYY-MM-DD HH:MM (ex: 2023-12-25 14:00).");
  
  const end = new Date(start.getTime() + durationMinutes * 60000);
  
  const formatIcsDate = (date: Date) => {
    return date.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  };
  
  const icsContent = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Agent Emailing//NONSGML v1.0//EN',
    'BEGIN:VEVENT',
    `UID:${crypto.randomUUID()}@agent.local`,
    `DTSTAMP:${formatIcsDate(new Date())}`,
    `DTSTART:${formatIcsDate(start)}`,
    `DTEND:${formatIcsDate(end)}`,
    `SUMMARY:${subject}`,
    `LOCATION:${location}`,
    `DESCRIPTION:${body.replace(/\\n/g, '\\n')}`,
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\\r\\n');
  
  const filename = `event_${start.getTime()}.ics`;
  const filepath = path.join(workspaceDir, filename);
  
  await fs.writeFile(filepath, icsContent, 'utf-8');
  
  return `Événement généré avec succès au format .ics.\nFichier sauvegardé ici : ${filepath}\nVous pouvez maintenant utiliser 'email_send' pour l'envoyer en pièce jointe.`;
}

// Explicit request 2026-08-14: calendarGenerateEvent above only ever
// produces a standalone .ics file the user has to email and the recipient
// has to import by hand -- neither side's own calendar actually gets an
// event unless someone does that manually. Both providers already had the
// OAuth scope for real calendar access sitting unused (Google:
// calendar.events, granted since the very first version of this file;
// Microsoft: Calendars.ReadWrite came back "for free" the very first time
// Outlook scopes were checked, confirmed 2026-08-13, months before this was
// ever requested). This creates the event directly via each provider's own
// API instead -- Google Calendar and Microsoft Graph both then handle
// sending the actual invitations to attendees themselves, no .ics
// round-trip needed. calendarGenerateEvent is left in place (e.g. still
// useful for handing an event to someone outside either ecosystem via a
// plain attachment), just no longer the only option.
async function createCalendarEvent(args: Record<string, unknown>): Promise<string> {
  const provider = (args.provider as 'google' | 'microsoft') || 'google';
  const subject = args.subject as string;
  const start = args.start as string;
  const end = args.end as string;
  const timezone = (args.timezone as string) || 'Europe/Paris';
  const attendees = ((args.attendees as string[]) || []).filter(Boolean);
  const location = (args.location as string) || '';
  const description = (args.description as string) || '';

  if (!subject || !start || !end) {
    return 'Refusé : subject, start et end sont obligatoires.';
  }

  if (provider === 'microsoft') {
    const { ensureValidMicrosoftGraphAccessToken } = require('../../../auth/service');
    const token = await ensureValidMicrosoftGraphAccessToken();
    const res = await fetch('https://graph.microsoft.com/v1.0/me/events', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject,
        body: { contentType: 'text', content: description },
        start: { dateTime: start, timeZone: timezone },
        end: { dateTime: end, timeZone: timezone },
        location: { displayName: location },
        attendees: attendees.map((email) => ({ emailAddress: { address: email }, type: 'required' }))
      })
    });
    const data: any = await res.json();
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error(`[OAUTH_REQUIRED] La connexion à microsoft (Graph) a expiré ou n'est plus valide. Appelez l'outil 'authenticate_provider' avec l'argument provider="microsoft" pour vous reconnecter.`);
      }
      throw new Error(`Erreur lors de la création de l'événement Outlook: ${data?.error?.message || res.statusText}`);
    }
    return (
      `Événement "${subject}" créé dans le calendrier Outlook (${start} -> ${end}).` +
      (attendees.length > 0 ? ` Invitations envoyées automatiquement à : ${attendees.join(', ')}.` : '') +
      (data.webLink ? ` Lien : ${data.webLink}` : '')
    );
  }

  const { ensureValidGoogleAccessToken } = require('../../../auth/service');
  const token = await ensureValidGoogleAccessToken();
  const res = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      summary: subject,
      location,
      description,
      start: { dateTime: start, timeZone: timezone },
      end: { dateTime: end, timeZone: timezone },
      attendees: attendees.map((email) => ({ email }))
    })
  });
  const data: any = await res.json();
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error(`[OAUTH_REQUIRED] La connexion à google a expiré ou n'est plus valide. Appelez l'outil 'authenticate_provider' avec l'argument provider="google" pour vous reconnecter.`);
    }
    throw new Error(`Erreur lors de la création de l'événement Google: ${data?.error?.message || res.statusText}`);
  }
  return (
    `Événement "${subject}" créé dans Google Agenda (${start} -> ${end}).` +
    (attendees.length > 0 ? ` Invitations envoyées automatiquement à : ${attendees.join(', ')}.` : '') +
    (data.htmlLink ? ` Lien : ${data.htmlLink}` : '')
  );
}

// Cross-calendar availability -- explicit request 2026-08-14, enterprise
// scheduling scenario ("find a slot that works for everyone"). The two
// providers only overlap in what they're both ASKED (a set of attendees +
// a time range + a meeting length); what each one HANDS BACK is genuinely
// different, not just a formatting difference:
//  - Microsoft Graph's findMeetingTimes does the slot-finding itself
//    server-side (ranked suggestions with a confidence score) -- this is
//    the literal API behind Outlook's own Scheduling Assistant.
//  - Google Calendar's freeBusy.query only ever returns raw busy intervals
//    per calendar, nothing more -- Google has no equivalent "suggest a
//    slot" endpoint, so the gap-finding (merge every attendee's busy
//    periods, then find open stretches >= the requested duration) is done
//    here instead.
// Both require the other attendees' calendars to actually be visible to
// this account -- automatic between colleagues in the same Microsoft 365
// tenant / Google Workspace domain (their org's default sharing policy),
// but NOT for outside/personal accounts unless they've explicitly shared
// their calendar -- there is no way to make it work generically for a
// truly external address, this is a real access boundary, not a
// missing feature.
async function findMeetingTime(args: Record<string, unknown>): Promise<string> {
  const provider = (args.provider as 'google' | 'microsoft') || 'google';
  const attendees = ((args.attendees as string[]) || []).filter(Boolean);
  const durationMinutes = (args.duration_minutes as number) || 30;
  const rangeStart = args.range_start as string;
  const rangeEnd = args.range_end as string;
  const timezone = (args.timezone as string) || 'Europe/Paris';

  if (attendees.length === 0 || !rangeStart || !rangeEnd) {
    return 'Refusé : attendees (au moins un), range_start et range_end sont obligatoires.';
  }

  if (provider === 'microsoft') {
    const { ensureValidMicrosoftGraphAccessToken } = require('../../../auth/service');
    const token = await ensureValidMicrosoftGraphAccessToken();
    const res = await fetch('https://graph.microsoft.com/v1.0/me/findMeetingTimes', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        attendees: attendees.map((email) => ({ emailAddress: { address: email }, type: 'required' })),
        timeConstraint: {
          timeslots: [{ start: { dateTime: rangeStart, timeZone: timezone }, end: { dateTime: rangeEnd, timeZone: timezone } }]
        },
        meetingDuration: `PT${durationMinutes}M`
      })
    });
    const data: any = await res.json();
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error(`[OAUTH_REQUIRED] La connexion à microsoft (Graph) a expiré ou n'est plus valide. Appelez l'outil 'authenticate_provider' avec l'argument provider="microsoft" pour vous reconnecter.`);
      }
      throw new Error(`Erreur lors de la recherche de créneaux Outlook: ${data?.error?.message || res.statusText}`);
    }
    const suggestions = (data.meetingTimeSuggestions || [])
      .slice(0, 5)
      .map((s: any) => `${s.meetingTimeSlot.start.dateTime} -> ${s.meetingTimeSlot.end.dateTime} (confiance: ${s.confidence}%)`);
    return suggestions.length > 0
      ? `Créneaux suggérés (Outlook Scheduling Assistant) :\n${suggestions.join('\n')}`
      : "Aucun créneau commun trouvé automatiquement sur cette période -- les calendriers des participants ne sont peut-être pas partagés avec ce compte.";
  }

  const { ensureValidGoogleAccessToken } = require('../../../auth/service');
  const token = await ensureValidGoogleAccessToken();
  const res = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ timeMin: rangeStart, timeMax: rangeEnd, items: attendees.map((email) => ({ id: email })) })
  });
  const data: any = await res.json();
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error(`[OAUTH_REQUIRED] La connexion à google a expiré ou n'est plus valide. Appelez l'outil 'authenticate_provider' avec l'argument provider="google" pour vous reconnecter.`);
    }
    throw new Error(`Erreur lors de la recherche de créneaux Google: ${data?.error?.message || res.statusText}`);
  }

  // Google's freeBusy only gives raw busy intervals per calendar -- merge
  // them all together, then find gaps >= the requested duration ourselves
  // (there is no Google equivalent of findMeetingTimes to delegate this to).
  const busyIntervals: { start: number; end: number }[] = [];
  for (const cal of Object.values<any>(data.calendars || {})) {
    for (const b of cal.busy || []) {
      busyIntervals.push({ start: new Date(b.start).getTime(), end: new Date(b.end).getTime() });
    }
  }
  busyIntervals.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const iv of busyIntervals) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) {
      last.end = Math.max(last.end, iv.end);
    } else {
      merged.push({ ...iv });
    }
  }

  const rangeStartMs = new Date(rangeStart).getTime();
  const rangeEndMs = new Date(rangeEnd).getTime();
  const durationMs = durationMinutes * 60_000;
  const freeSlots: { start: number; end: number }[] = [];
  let cursor = rangeStartMs;
  for (const busy of merged) {
    if (busy.start - cursor >= durationMs) freeSlots.push({ start: cursor, end: busy.start });
    cursor = Math.max(cursor, busy.end);
  }
  if (rangeEndMs - cursor >= durationMs) freeSlots.push({ start: cursor, end: rangeEndMs });

  const suggestions = freeSlots.slice(0, 5).map((s) => `${new Date(s.start).toISOString()} -> ${new Date(s.start + durationMs).toISOString()}`);
  return suggestions.length > 0
    ? `Créneaux libres trouvés (${durationMinutes} min) :\n${suggestions.join('\n')}`
    : "Aucun créneau libre trouvé sur cette période pour la durée demandée -- les calendriers des participants ne sont peut-être pas partagés avec ce compte.";
}
