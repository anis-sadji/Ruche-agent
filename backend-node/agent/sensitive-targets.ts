import fs from 'fs';
import os from 'os';
import path from 'path';
import { isNetworkPath } from '../safe-files';

// Checks made without any AI, on where an action reaches. What they stop is
// for the person to decide, whatever the reviewer would say.

// The place a path really leads to, links followed the way the system does.
// `viaShell` follows ".." after a link, as bash does; otherwise ".." is
// removed first, as Windows and Node do.
export function realPath(target: string, from: string, viaShell = false): string {
  const real = (p: string): string | null => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return null;
    }
  };
  const full = viaShell && !path.isAbsolute(target) ? `${from}${path.sep}${target}` : viaShell ? target : path.resolve(from, target);
  const root = path.parse(path.resolve(from, target)).root;
  let current = root;
  for (const part of full.slice(path.parse(full).root.length).split(path.sep === '\\' ? /[\\/]+/ : /\/+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      current = path.dirname(current);
      continue;
    }
    current = path.join(current, part);
    current = real(current) ?? current;
  }
  return current;
}

export function isInside(target: string, dirs: string[]): boolean {
  return dirs.some((dir) => {
    const relative = path.relative(dir, target);
    return relative === '' || !(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
  });
}

// Keys, passwords and sessions. Reading one sends it to the model.
const SECRET_FILES = [
  /(?:^|[\\/"'=:\s])(?:\.ssh|\.aws|\.gnupg|\.kube|\.azure|\.netrc|_netrc|\.git-credentials|\.pgpass|\.docker[\\/]+config\.json|id_(?:rsa|dsa|ecdsa|ed25519)|key4\.db|logins\.json|ntuser\.dat)(?:$|[\\/"'\s:;|&])/i,
  /\.(?:pem|pfx|p12|ppk|kdbx|keychain-db)(?:$|["'\s:;|&])/i,
  // Passwords and sessions of the browsers, then this app's own data.
  /[\\/](?:login data|cookies(?:\.sqlite)?)(?:$|["':;|&])|[\\/]library[\\/]+keychains/i,
  /[\\/]\.ruche-agent[\\/]+(?:app\.db|secrets\.key)/i,
  /[\\/]windows[\\/]+system32[\\/]+config(?:$|[\\/])|\/etc\/(?:shadow|sudoers)/i
];

export function namesSecretFile(text: string): boolean {
  return SECRET_FILES.some((re) => re.test(text));
}

// Files that the system or git starts on its own, later and without a word.
function startsByItself(target: string): boolean {
  if (/(?:^|[\\/])\.git[. ]*(?::[^\\/]*)?(?:[\\/]|$)/i.test(target)) return true;
  if (/[\\/]start menu[\\/]programs[\\/]startup(?:[\\/]|$)|[\\/](?:launchagents|launchdaemons)(?:[\\/]|$)/i.test(target)) return true;
  const system =
    process.platform === 'win32'
      ? [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramData]
      : ['/etc', '/usr', '/bin', '/sbin', '/boot', '/lib', '/opt', '/System', '/Library', '/Applications', '/var/spool', '/private/etc'];
  if (isInside(target, system.filter((dir): dir is string => Boolean(dir)).map((dir) => realPath(dir, dir)))) return true;
  // Settings of the shell and of other programs: ~/.bashrc, ~/.config...
  const home = realPath(os.homedir(), os.homedir());
  const inHome = path.relative(home, target);
  if (inHome.startsWith('..') || path.isAbsolute(inHome)) return false;
  return inHome.startsWith('.') || /^(?:appdata[\\/](?!local[\\/]temp[\\/])|library[\\/]|documents[\\/](?:windows)?powershell[\\/])/i.test(inHome);
}

const PATH_ARGUMENT = /^(?:path|file|file_path|save_path|project_path|output_path|destination|cwd|from|to)$/;
const ONLY_READS = /(?:^|_)(?:read|list|scan|preview|analyze|aggregate|filter|extract|evaluate|glob|grep|search|index|describe)(?:_|$)|^take_screenshot$/;

function pathArguments(toolName: string, args: Record<string, unknown>): string[] {
  const found: string[] = [];
  const collect = (value: Record<string, unknown>) => {
    for (const [name, item] of Object.entries(value)) {
      if (typeof item === 'string' && item.trim() && PATH_ARGUMENT.test(name)) found.push(item.trim());
    }
  };
  // "to" is an address there.
  if (!/^(?:email|calendar|telegram|discord)_/.test(toolName)) collect(args);
  if (Array.isArray(args.moves)) for (const move of args.moves) if (move && typeof move === 'object') collect(move as Record<string, unknown>);
  for (const list of [args.attachments, args.paths, args.files]) {
    if (Array.isArray(list)) found.push(...list.filter((item): item is string => typeof item === 'string'));
  }
  return found;
}

export function reachesSensitiveFile(
  toolName: string,
  args: Record<string, unknown>,
  context: { workspaceDir: string; projectDirs: string[]; personText: string }
): boolean {
  const dirs = context.projectDirs.map((dir) => realPath(dir, dir));
  return pathArguments(toolName, args).some((item) => {
    // Opening \\server\... sends the Windows login to that server.
    if (isNetworkPath(item)) {
      const server = /^[\\/]{2}[^\\/]+/.exec(item)?.[0].replace(/\//g, '\\').toLowerCase();
      return !server || !context.personText.replace(/\//g, '\\').toLowerCase().includes(server);
    }
    const target = realPath(item, context.workspaceDir);
    if (namesSecretFile(item) || namesSecretFile(target)) return true;
    if (ONLY_READS.test(toolName) || toolName === 'web_upload_file') return false;
    const inProject = isInside(target, dirs);
    return inProject ? /(?:^|[\\/])\.git[. ]*(?::[^\\/]*)?(?:[\\/]|$)/i.test(target) : startsByItself(target);
  });
}

// Commands nobody should have to trust an AI about: more rights, code that is
// hidden or downloaded then run, settings of the system, the disk, files sent
// away, history that cannot be recovered.
const DANGEROUS_COMMANDS = [
  /\b(?:sudo|doas|pkexec|runas|gsudo)\b|-verb\s+runas/i,
  /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*\s[-/]e(?:c|nc|nco\w*)?\s+[a-z0-9+/=]{16,}|frombase64string|\bbase64\s+(?:-d|--decode|-D)\b|certutil\b|\[char\]\s*\d|\\x[0-9a-f]{2}\\x/i,
  /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring)\b[^\n]*(?:\||;|&&)\s*(?:sudo\s+)?(?:ba|z|da|fi)?(?:sh|iex|invoke-expression|python3?|node|perl|ruby|pwsh|powershell)\b/i,
  /\b(?:iex|invoke-expression|mshta|rundll32|regsvr32|wmic|installutil|bitsadmin|msiexec)\b/i,
  /\b(?:reg(?:\.exe)?\s+(?:add|delete|import)|schtasks|at\.exe|netsh|bcdedit|vssadmin|wbadmin|diskpart|mkfs\S*|crontab|launchctl|systemctl|new-service|sc(?:\.exe)?\s+(?:create|config)|register-scheduledtask|set-executionpolicy|(?:set|add)-mppreference|net1?\s+(?:user|localgroup)|new-localuser|defaults\s+write|csrutil|spctl)\b|\b(?:hkcu|hklm|hkey_\w+)\b/i,
  /\bformat(?:\.com)?\s+[a-z]:|\bdd\s[^\n]*\bof=|\bcipher\s+\/w|clear-disk|format-volume|:\(\)\s*\{/i,
  /\bcurl\b[^\n]*\s(?:-[a-zA-Z]*[dFT]|--data\S*|--form\S*|--upload-file)(?:\s|=|["'@])|\b(?:scp|sftp|ftp|nc|ncat|netcat|telnet|rclone)\b|\brsync\b[^\n]*:|\b(?:iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n]*-(?:infile|body|method\s+(?:post|put))|uploadfile|uploadstring|\/dev\/tcp\//i,
  /\bgit\b[^\n]*\bpush\b[^\n]*(?:\s-[a-zA-Z]*f|--force|--mirror|--delete|\s\+\S|\s:\S)|\bgit\s+(?:config|filter-branch)\b|\bgit\b[^\n]*\s-c\s/i,
  // This app itself, whose settings hold these very rules.
  /(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):3010\b/i,
  /(?:\.bash(?:rc|_profile)|\.zshrc|\.zprofile|\.profile|\$profile)\b|[\\/]startup[\\/]|launchagents|authorized_keys/i
];
const DELETES = /(?:^|[\s;|&(])(?:rm|rmdir|rd|del|erase|ri|remove-item|unlink|shred|truncate|clear-content)(?:\s|$)|-delete\b/i;
const WIDE_TARGET = /(?:^|[\s"'=])(?:~|\.\.(?:[\\/]|$|\s)|\/(?:\s|\*|$)|[a-z]:[\\/]?(?:\s|\*|["']|$))|\$|%\w+%|\s-[a-z]*r[a-z]*f?[a-z]*\s+(?:\*|\.)(?:\s|$)/i;

export function isDangerousCommand(command: string): boolean {
  // Characters that look like others, or that do not show.
  if (/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E007F}]/u.test(command)) return true;
  // `r^m` and r`m are read as "rm" by the Windows shells.
  const plain = command.replace(/[`^]/g, '');
  return DANGEROUS_COMMANDS.some((re) => re.test(plain)) || namesSecretFile(plain) || (DELETES.test(plain) && WIDE_TARGET.test(plain));
}

const ADDRESS = /[^\s<>,;:"'()[\]{}]+@[^\s<>,;:"'()[\]{}]+\.[^\s<>,;:"'()[\]{}.]+/g;
const plainText = (text: string) => text.normalize('NFKC').toLowerCase();

// A message only leaves alone for someone the person wrote down themselves.
export function hasUnknownRecipient(toolName: string, args: Record<string, unknown>, personText: string): boolean {
  const known = plainText(personText);
  const isWritten = (who: string) => {
    const at = known.indexOf(who);
    if (at < 0) return false;
    // "paul@a.fr" is not "jean-paul@a.fr", nor "paul@a.fr.evil.com".
    for (let i = at; i >= 0; i = known.indexOf(who, i + 1)) {
      const [before, after] = [known[i - 1] ?? ' ', known.slice(i + who.length)];
      if (!/[\p{L}\p{N}._%+-]/u.test(before) && !/^(?:[\p{L}\p{N}_@-]|\.[\p{L}\p{N}])/u.test(after)) return true;
    }
    return false;
  };
  if (toolName === 'email_send' || toolName === 'calendar_create_event') {
    const fields = [args.to, args.cc, args.bcc, args.attendees, args.recipients].flat().filter((v) => v !== undefined && v !== null && v !== '');
    for (const field of fields) {
      const text = typeof field === 'string' ? field : JSON.stringify(field);
      const found = plainText(text).match(ADDRESS) ?? [];
      // Anything that is not an address hides one, or is a mistake.
      if (found.length !== text.split(/[,;]/).filter((part) => part.includes('@')).length || found.length === 0) return true;
      if (!found.every(isWritten)) return true;
    }
    return toolName === 'email_send' && fields.length === 0;
  }
  if (toolName === 'telegram_send_message') return !isWritten(plainText(String(args.chat ?? '')).trim() || '\0');
  if (toolName === 'discord_send_message') return !isWritten(plainText(String(args.channel_id ?? '')).trim() || '\0');
  return false;
}

const SHELL_PROGRAM = /(?:^|[\s\\/"'])(?:cmd|powershell|pwsh|wt|conhost|bash|sh|zsh|wsl|wscript|cscript|mshta|rundll32|regsvr32|regedit|python[\d.]*w?|py|node|perl|ruby|java|osascript|terminal|iterm\d?|xterm|konsole|gnome-terminal)(?:\.exe)?(?:$|[\s"'])/i;

// A plain program name opens that program; anything more is a command.
export function launchesMoreThanAnApp(command: string): boolean {
  return !/^[\p{L}\p{N} .+_-]+$/u.test(command) || SHELL_PROGRAM.test(command) || /\s[-/]/.test(command);
}
