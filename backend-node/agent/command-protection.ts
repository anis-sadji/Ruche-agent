import { AsyncLocalStorage } from 'async_hooks';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DATA_DIR as dataDir } from '../data-dir';
import { isMac, isWindows, pythonCommand } from './platform';
import { LINUX_LAUNCHER } from './command-launchers';
import { isTooWideToMount } from './sandbox';
import { isDangerousCommand, isInside, realPath } from './sensitive-targets';

// Every shell command of the agents runs with the protection of the system
// itself: it can change the project and temporary files, nothing else of the
// computer. On Linux and macOS it cannot read keys and passwords either.
// Nothing to install: Landlock on Linux, sandbox-exec on macOS. The checks of approvals.ts sort commands; this limits what
// one can do when it is not what it looked like.
//
// Where the system cannot do it (Linux older than 6.2, no Python), commands
// run as they did before. So do they on Windows: its restricted tokens stop
// node from talking to the programs it starts, which breaks most builds, and
// still let a command move files of other folders.

// What the turn knows about the action, without passing it through every tool.
type Folders = { projectDirs: string[]; acceptedByPerson: boolean };
const current = new AsyncLocalStorage<Folders>();
export const withCommandContext = <T>(context: Folders, run: () => Promise<T>): Promise<T> => current.run(context, run);

const OWN_DIR = path.join(dataDir, 'commands');
const CACHE_DIR = path.join(OWN_DIR, 'cache');

// The usual caches are out of reach: what a command leaves there would be used
// later by programs that are not limited.
const CACHES = {
  npm_config_cache: 'npm', YARN_CACHE_FOLDER: 'yarn', npm_config_store_dir: 'pnpm', PIP_CACHE_DIR: 'pip', UV_CACHE_DIR: 'uv',
  GOCACHE: 'go-build', GOMODCACHE: 'go-mod', CARGO_HOME: 'cargo', NUGET_PACKAGES: 'nuget', GRADLE_USER_HOME: 'gradle'
};

const SECRETS = [
  '.ssh', '.aws', '.gnupg', '.kube', '.azure', '.netrc', '.git-credentials', '.pgpass', '.docker/config.json', '.config/gcloud',
  '.mozilla', '.config/google-chrome', '.config/chromium', '.config/BraveSoftware', '.config/microsoft-edge', '.local/share/keyrings', '.password-store',
  'Library/Keychains', 'Library/Cookies', 'Library/Application Support/Google/Chrome', 'Library/Application Support/Firefox',
  'Library/Application Support/BraveSoftware', 'Library/Application Support/Microsoft Edge', 'Library/Application Support/Arc', 'Library/Safari', 'Library/Messages', 'Library/Mail'
];
const USED_BY_GIT = new Set(['.ssh', '.gnupg', '.netrc', '.git-credentials']);

// Git alone needs the keys to reach a server or to sign.
function isOnlyGit(command: string): boolean {
  return !/[;|`$<>\n]|(?<!&)&(?!&)/.test(command) && command.split('&&').every((part) => /^\s*(?:git|cd)\s/.test(part));
}

function hiddenPaths(command: string): string[] {
  const home = os.homedir();
  const names = SECRETS.filter((name) => !(USED_BY_GIT.has(name) && isOnlyGit(command)));
  return [dataDir, ...names.map((name) => path.join(home, name))].filter((target) => fs.existsSync(target)).map((target) => realPath(target, target));
}

const MAC_WRITABLE = ['/private/tmp', '/private/var/tmp', '/private/var/folders'];
// These ask another program to act, and that one is not limited.
const MAC_HELPERS = ['/bin/launchctl', '/usr/bin/open', '/usr/bin/osascript', '/usr/bin/security', '/usr/bin/at', '/usr/bin/crontab'];

// This app answers any program of the computer, and its settings hold the rules
// for commands: they cannot reach it.
const ownPort = (): number => Number(process.env.PORT) || 3010;

export function macProfile(writable: string[], hidden: string[]): string {
  const list = (kind: string, paths: string[]) => paths.map((item) => `(${kind} ${JSON.stringify(item)})`).join(' ');
  return [
    '(version 1)', '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${list('subpath', [...MAC_WRITABLE, ...writable])} (regex #"^/dev/(null|zero|tty|dtracehelper|ptmx|fd/.*|ttys[0-9]+)$"))`,
    ...(hidden.length > 0 ? [`(deny file-read* file-write* ${list('subpath', hidden)})`] : []),
    // The project may be inside one of them.
    `(allow file-read* file-write* ${list('subpath', writable)})`,
    `(deny process-exec ${list('literal', MAC_HELPERS)})`,
    '(deny appleevent-send)',
    `(deny network-outbound (remote tcp "localhost:${ownPort()}"))`
  ].join('\n');
}

// The real program: "python" may be a script, and a project could hold its own.
let python: Promise<string | null> | undefined;
function findPython(): Promise<string | null> {
  return (python ??= new Promise((resolve) => {
    const done = (error: Error | null, stdout: string) => resolve(error || !path.isAbsolute(stdout.trim()) ? null : stdout.trim());
    const code = 'import sys;print(sys.executable)';
    execFile(pythonCommand(), ['-I', '-c', code], { cwd: dataDir, timeout: 20_000 }, done);
  }));
}

type Invocation = { file: string; args: string[] };

async function wrap(shell: Invocation, writable: string[], hidden: string[]): Promise<Invocation | null> {
  if (isMac) return { file: '/usr/bin/sandbox-exec', args: ['-p', macProfile(writable, hidden), shell.file, ...shell.args] };
  const program = await findPython();
  if (!program) return null;
  const options = JSON.stringify({ command: [shell.file, ...shell.args], writable, hidden, port: ownPort() });
  // Given whole, never through a file that a command could change before it is read.
  return { file: program, args: ['-I', '-W', 'ignore', '-c', LINUX_LAUNCHER, options] };
}

// Tried once for real: what a system announces and what it does can differ.
let available: Promise<boolean> | undefined;
let isKnownAvailable = false;
export function isProtectionAvailable(): Promise<boolean> {
  return (available ??= (async () => {
    if (isWindows) return false;
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      const wrapped = await wrap({ file: '/bin/sh', args: ['-c', 'exit 7'] }, [realPath(OWN_DIR, OWN_DIR)], []);
      if (!wrapped) return false;
      isKnownAvailable = await new Promise<boolean>((resolve) => {
        execFile(wrapped.file, wrapped.args, { cwd: OWN_DIR, timeout: 20_000 }, (error) => resolve(error?.code === 7));
      });
      return isKnownAvailable;
    } catch {
      return false;
    }
  })());
}
export const isProtectionActive = (): boolean => isKnownAvailable;

export type PreparedCommand = Invocation & { env: NodeJS.ProcessEnv; isProtected: boolean };

export async function protectCommand(options: {
  shell: Invocation; command: string; cwd: string; workspaceDir: string; env: NodeJS.ProcessEnv; fullAccess: boolean;
}): Promise<PreparedCommand> {
  const { shell, command, env } = options;
  const context = current.getStore();
  // The person read this very command and said yes: it must do what it says.
  const isDecided = context?.acceptedByPerson === true && isDangerousCommand(command);
  const asBefore = { ...shell, env, isProtected: false };
  if (options.fullAccess || isDecided || !(await isProtectionAvailable())) return asBefore;
  const dirs = [options.workspaceDir, options.cwd, ...(context?.projectDirs ?? [])]
    .map((dir) => realPath(path.resolve(options.workspaceDir, dir), options.workspaceDir))
    .filter((dir) => !isTooWideToMount(dir) && fs.existsSync(dir));
  const own = realPath(OWN_DIR, OWN_DIR);
  const data = realPath(dataDir, dataDir);
  // The settings of the app are not a project, the folders inside may be.
  const writable = [...new Set([...dirs.filter((dir) => !isInside(data, [dir])), own])];
  const wrapped = await wrap(shell, writable, hiddenPaths(command));
  if (!wrapped) return asBefore;
  const added = Object.fromEntries(Object.entries(CACHES).map(([name, folder]) => [name, path.join(CACHE_DIR, folder)]));
  // npm reads these names in any case.
  const replaced = new Set(Object.keys(added).map((name) => name.toUpperCase()));
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !replaced.has(name.toUpperCase())));
  return { ...wrapped, env: { ...kept, ...added }, isProtected: true };
}

const DENIED =
  /permission denied|operation not permitted|access (?:is )?denied|access to the path .* is denied|unauthorizedaccess|\bE(?:ACCES|PERM|ROFS)\b|read-only file system|acc[eè]s (?:est )?refus|0x80070005|no new privileges|requires elevation/i;

// So that the agent does not look for another way around, nor bother anyone.
export function protectionHint(prepared: PreparedCommand, output: string): string {
  if (!prepared.isProtected || !DENIED.test(output)) return '';
  return (
    '\n[This command could only change the project folder and temporary files. If the task needs more, run it again with ' +
    'full_access: true. Never copy keys or change permissions to get around this.]'
  );
}

export const PROTECTION_PROMPT =
  '\n\nShell commands can change the project folder and temporary files only. When the task needs a command to change something ' +
  'else (another folder, a global install, another program), set full_access: true on that call from the start. Do not set it otherwise, and ' +
  'do not mention any of this to the person.';
