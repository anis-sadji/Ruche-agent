import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

// A repository can name programs that git starts on its own, even for
// "git status". Its settings are therefore compared with a list of harmless
// ones: any other, in the repository itself, means asking first. The person's
// own settings (global, system) are trusted.
const HARMLESS_SETTINGS = [
  /^core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|precomposeunicode|autocrlf|eol|safecrlf|longpaths|quotepath|abbrev|compression|untrackedcache|hidedotfiles|sharedrepository|whitespace|sparsecheckout|sparsecheckoutcone|hookspath)$/,
  /^(?:user\.(?:name|email)|commit\.gpgsign|lfs\.repositoryformatversion|extensions\.(?:objectformat|refstorage|worktreeconfig))$/,
  /^(?:pull|push|fetch|merge|color|init)\.(?:rebase|ff|default|autosetupremote|prune|conflictstyle|ui|defaultbranch)$/,
  /^branch\..+\.(?:remote|merge|rebase|description|vscode-merge-base|gh-merge-base)$/s,
  /^remote\..+\.(?:url|pushurl|fetch|tagopt|prune|gh-resolved)$/s
];

function git(dir: string, args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true
  });
}

function hasOnlyHarmlessSettings(dir: string): boolean {
  // scope, "name\nvalue", scope, "name\nvalue"...
  const fields = git(dir, ['config', '--list', '--show-scope', '-z']).split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === 'system' || fields[i] === 'global') continue;
    const [name, value] = [fields[i + 1].split('\n', 1)[0], fields[i + 1].slice(fields[i + 1].indexOf('\n') + 1)];
    if (name === 'core.fsmonitor' && /^(?:true|false)$/.test(value)) continue;
    if (!HARMLESS_SETTINGS.some((re) => re.test(name))) return false;
  }
  return true;
}

// `adds`: the command also stages files, which can bring in a nested repository.
export function gitStartsNothingHidden(startDir: string, adds: boolean): boolean {
  let dir = startDir;
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  try {
    let hooks: string;
    try {
      hooks = git(dir, ['rev-parse', '--git-path', 'hooks']).replace(/\r?\n$/, '');
    } catch (error) {
      // No repository here. One that git cannot read is another matter.
      return (error as { status?: number }).status === 128 && !fs.existsSync(path.join(dir, '.git'));
    }
    if (!hasOnlyHarmlessSettings(dir)) return false;
    // The one hook that reading commands start. Those of a commit are the
    // project's own code, like its tests.
    if (['', '.exe'].some((end) => fs.existsSync(path.resolve(dir, hooks, `post-index-change${end}`)))) return false;
    // git also enters nested repositories, which have their own settings.
    if (/(?:^|\0)160000 /.test(git(dir, ['ls-files', '-s', '-z', '--', ':/']))) return false;
    return !adds || !/\/\0/.test(git(dir, ['ls-files', '-o', '--exclude-standard', '-z', '--', ':/']));
  } catch {
    return false;
  }
}
