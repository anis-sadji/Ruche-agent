import fs from 'fs';
import os from 'os';
import path from 'path';
import { gitStartsNothingHidden } from './git-safety';
import { isWindows } from './platform';
import { isTooWideToMount } from './sandbox';

// Which commands an agent working on its own may run without asking: reading,
// building and testing inside the project, local git work. This is a list of
// what is known, never of what is forbidden: anything else asks.
//
// It sorts commands, it does not contain them: a project's own test script can
// do anything. That is what "isolate commands in Docker" is for.
//
// 'read' only looks at things or adds to the project; 'run' starts the
// project's own code, which the agent may have written itself.
export type Everyday = 'read' | 'run';

const PERSONAL_FOLDERS = new Set([
  'desktop', 'bureau', 'documents', 'downloads', 'téléchargements', 'pictures', 'images', 'music', 'musique',
  'videos', 'vidéos', 'movies', 'library', 'appdata', 'onedrive'
]);

function isProjectFolder(dir: string): boolean {
  if (isTooWideToMount(dir)) return false;
  const inHome = path.relative(os.homedir(), dir);
  const isOutsideHome = inHome.startsWith('..') || path.isAbsolute(inHome);
  return isOutsideHome || !(inHome.startsWith('.') || PERSONAL_FOLDERS.has(inHome.toLowerCase()));
}

// The folders the person wrote in their own messages. The agent cannot add to
// this list. Folder names may hold spaces, so the longest existing one wins.
export function foldersNamedIn(texts: string[]): string[] {
  const found = new Set<string>();
  const start = isWindows ? /(?<![\p{L}\p{N}])[a-z]:[\\/]/giu : /(?<![\p{L}\p{N}:/.~-])\/(?=[\p{L}\p{N}])/gu;
  for (const text of texts) {
    for (const match of text.matchAll(start)) {
      const line = text.slice(match.index, match.index + 400).split(/[\r\n"<>|?*`]/, 1)[0];
      for (let end = line.length; end > 1; end--) {
        if (end < line.length && !/[\s'),.;:!\]»]/.test(line[end])) continue;
        const dir = line.slice(0, end).trim();
        if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
        if (isProjectFolder(path.resolve(dir))) found.add(path.resolve(dir));
        break;
      }
    }
  }
  return [...found];
}

export function isInside(target: string, dirs: string[]): boolean {
  return dirs.some((dir) => {
    const relative = path.relative(dir, target);
    return relative === '' || !(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
  });
}

// Splits "a && b | c" into words. Null as soon as the shell could understand
// something else than what is read here.
function splitCommand(command: string): string[][] | null {
  // Variables, sub-commands, redirections, escapes, blocks, line breaks, and
  // characters PowerShell takes for quotes or dashes.
  if (!/^[\x20-\x7e\p{L}\p{M}\p{N}]*$/u.test(command) || /[$`(){}<>^%#]|--%/.test(command)) return null;
  if (!isWindows && command.includes('\\')) return null;
  const parts: string[][] = [[]];
  let word: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === '"' || c === "'") {
      const end = command.indexOf(c, i + 1);
      if (end < 0) return null;
      word = (word ?? '') + command.slice(i + 1, end);
      i = end;
    } else if (c === ' ' || c === ';' || c === '|' || c === '&') {
      if (word !== null) parts[parts.length - 1].push(word);
      word = null;
      if (c === ' ') continue;
      const doubled = command[i + 1] === c;
      // A single & leaves a process behind, or calls a program in PowerShell.
      if ((c === '&' && !doubled) || (c === ';' && doubled)) return null;
      if (doubled) i++;
      parts.push([]);
    } else {
      word = (word ?? '') + c;
    }
  }
  if (word !== null) parts[parts.length - 1].push(word);
  return parts.every((part) => part.length > 0) ? parts : null;
}

// Options can hide a path ("--out=C:\x", "-C/etc"), so every word is checked.
function staysInside(word: string, cwd: string, dirs: string[]): boolean {
  if (word.startsWith('~')) return false;
  const option = /^-[^=:]*(?:[=:](.*))?$/.exec(word);
  if (option) {
    if (/[\\/]/.test(word.slice(0, word.length - (option[1]?.length ?? 0)))) return false;
    return option[1] === undefined || staysInside(option[1], cwd, dirs);
  }
  return word.split(',').every((item) => isInside(path.resolve(cwd, item), dirs));
}

const has = (words: string[], re: RegExp): boolean => words.some((word) => re.test(word));

const READERS = new Set([
  'ls', 'dir', 'pwd', 'cd', 'cat', 'type', 'head', 'tail', 'wc', 'grep', 'findstr', 'which', 'where.exe', 'echo', 'mkdir',
  'gci', 'gc', 'get-childitem', 'get-content', 'get-location', 'set-location', 'test-path', 'select-string', 'select-object',
  'measure-object', 'write-output'
]);
const PROJECT_TOOLS = new Set(['tsc', 'eslint', 'prettier', 'vitest', 'jest', 'svelte-check', 'pytest', 'ruff', 'mypy', 'black']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn']);
const PACKAGE_OPTIONS = /^(?:-s|--(?:silent|no-audit|no-fund|legacy-peer-deps|prefer-offline|ignore-scripts|if-present|frozen-lockfile|workspaces|workspace=[\w@/-]+))$/;
// Scripts whose name says they reach further than the project.
const FAR_SCRIPT = /deploy|publish|release|push|upload|migrat|seed|reset|drop|clean|prod|eject/i;

function gitKind(words: string[]): Everyday | null {
  const [action, ...rest] = words;
  if (has(rest, /^--(?:ext-diff|output|upload-pack|exec|open)/)) return null;
  // Ignored files can hold a nested repository.
  if (action === 'add' && has(rest, /^(?:--forc?e?|-[a-zA-Z]*f)/)) return null;
  switch (action) {
    case 'status': case 'log': case 'diff': case 'show': case 'blame': case 'ls-files': case 'rev-parse': case 'describe':
    case 'add': case 'init':
      return 'read';
    case 'commit':
      return has(rest, /^--(?:amend|fixup|squash|no-verify|no-gpg|author|date)|^-[a-z]*n/) ? null : 'run';
    case 'branch':
      return rest.every((word) => /^(?:-a|-v|-vv|-r|--list|--show-current)$/.test(word)) ? 'read' : null;
    case 'remote':
      return rest.length === 0 ? 'read' : null;
    case 'stash':
      return rest[0] === 'list' ? 'read' : null;
    default:
      return null;
  }
}

function packageManagerKind(words: string[]): Everyday | null {
  const own = words.includes('--') ? words.slice(0, words.indexOf('--')) : words;
  const names = own.filter((word) => !word.startsWith('-'));
  if (own.some((word) => word.startsWith('-') && !PACKAGE_OPTIONS.test(word))) return null;
  const [action, script, ...others] = names;
  if (action === 'ls' || action === 'list' || action === 'outdated') return 'read';
  // Without a name these install what the project already asks for.
  if (action === 'ci' || action === 'install' || action === 'i') return script === undefined ? 'run' : null;
  if (action === 'test' || action === 't' || action === 'start') return 'run';
  if (action === 'run') return script !== undefined && others.length === 0 && !FAR_SCRIPT.test(script) ? 'run' : null;
  return null;
}

function partKind(words: string[], cwd: string, dirs: string[]): Everyday | null {
  const name = words[0].toLowerCase().replace(/\.(?:exe|cmd)$/, '');
  const rest = words.slice(1);
  if (rest.length === 1 && /^(?:-v|-V|--version)$/.test(rest[0]) && /^(?:node|npm|npx|pnpm|yarn|python3?|py|git|tsc|go|cargo|dotnet)$/.test(name)) return 'read';
  if (!rest.every((word) => staysInside(word, cwd, dirs))) return null;

  // "env:" and other PowerShell drives are not folders.
  if (READERS.has(name) || READERS.has(words[0].toLowerCase())) return has(rest, /^[a-z]\w+:/i) ? null : 'read';
  if (name === 'git') return gitKind(rest);
  if (PACKAGE_MANAGERS.has(name)) return packageManagerKind(rest);
  if (name === 'npx') return PROJECT_TOOLS.has(rest[0]) ? 'run' : null;
  if (PROJECT_TOOLS.has(name)) return 'run';
  if (/^(?:python3?|py)$/.test(name) && rest[0] === '-m') return /^(?:pytest|unittest|compileall|mypy|ruff|black)$/.test(rest[1] ?? '') ? 'run' : null;
  if (/^(?:node|python3?|py)$/.test(name)) return /^[^-].*\.(?:[cm]?[jt]s|py)$/i.test(rest[0] ?? '') ? 'run' : null;
  if (name === 'cargo') return /^(?:build|test|check|clippy|fmt)$/.test(rest[0] ?? '') ? 'run' : null;
  if (name === 'go') return /^(?:build|test|vet|fmt)$/.test(rest[0] ?? '') ? 'run' : null;
  if (name === 'dotnet') return /^(?:build|test)$/.test(rest[0] ?? '') ? 'run' : null;
  return null;
}

// Where the git commands of this line may run: a "cd" can work or fail. Null
// when that cannot be told.
function gitFolders(parts: string[][], cwd: string): string[] | null {
  let current: string[] | null = [cwd];
  const found = new Set<string>();
  for (const [name, ...rest] of parts) {
    if (/^(?:cd|set-location)$/i.test(name)) {
      const target = rest.length === 1 && !/^-|[*?[\]]/.test(rest[0]) ? rest[0] : null;
      current = current && target !== null ? [...new Set([...current, ...current.map((dir) => path.resolve(dir, target))])] : null;
    } else if (/^git(?:\.exe)?$/i.test(name)) {
      if (!current || current.length > 8) return null;
      current.forEach((dir) => found.add(dir));
    }
  }
  return [...found];
}

export function everydayCommandKind(command: string, cwd: string, projectDirs: string[]): Everyday | null {
  if (!isInside(path.resolve(cwd), projectDirs)) return null;
  const parts = splitCommand(command.trim().replace(/ 2>&1(?= |$)/g, ''));
  if (!parts) return null;
  const kinds = parts.map((words) => partKind(words, path.resolve(cwd), projectDirs));
  if (kinds.includes(null)) return null;
  const folders = gitFolders(parts, path.resolve(cwd));
  const adds = parts.some((words) => words[1] === 'add');
  if (!folders?.every((dir) => gitStartsNothingHidden(dir, adds))) return null;
  return kinds.includes('run') ? 'run' : 'read';
}
