import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { db } from '../db';
import { isWindows } from './platform';

// Commands run inside a disposable Docker container. Used by the sandbox tool
// (project read-only) and, when the person turns isolation on, by every shell
// command of the agents (project writable, nothing else of the computer).
export const DEFAULT_SANDBOX_IMAGE = 'node:20';
const PULL_TIMEOUT_MS = 15 * 60_000;
const ENV_FILE_RE = /^(?:\.env(?!\.(?:example|sample|template)$)(?:\..+)?|\.npmrc|\.pypirc|\.netrc)$/i;

export const ISOLATION_KEY = 'isolate_commands';

// Read on every call, like the approval settings. Not one of the settings the
// assistant may change itself.
export function isIsolationOn(): boolean {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(ISOLATION_KEY) as { value: string } | undefined;
  return row?.value === 'true';
}

// Files holding keys, relative to the project, so the container can hide them.
async function findEnvFiles(projectDir: string, relative = '', depth = 0): Promise<string[]> {
  const entries = await fs.readdir(path.join(projectDir, relative), { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (depth < 5 && !['node_modules', '.git', 'dist', 'build', '.venv', 'venv'].includes(entry.name)) {
        found.push(...(await findEnvFiles(projectDir, name, depth + 1)));
      }
    } else if (ENV_FILE_RE.test(entry.name)) {
      found.push(name);
    }
  }
  return found;
}

export function sandboxDockerArgs(options: {
  containerName: string; projectDir: string; image: string; command: string; network: boolean;
  envFiles: string[]; emptyFile: string; writable?: boolean; secretNames?: string[]; user?: string;
}): string[] {
  return [
    'run', '--rm', '--pull', 'never', '--name', options.containerName,
    // Read-only files can still be read and sent out: no network by default.
    ...(options.network ? [] : ['--network', 'none']),
    '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '2g', '--cpus', '2',
    ...(options.user ? ['--user', options.user, '-e', 'HOME=/tmp'] : []),
    // The name alone: Docker reads the value from its own environment, so it
    // never appears in a command line.
    ...(options.secretNames ?? []).flatMap((name) => ['-e', name]),
    '-v', `${options.projectDir}:/workspace${options.writable ? '' : ':ro'}`,
    ...options.envFiles.flatMap((file) => ['-v', `${options.emptyFile}:/workspace/${file}:ro`]),
    '-w', '/workspace', options.image, 'sh', '-c', options.command
  ];
}

type Finished = { code: number; out: string; timedOut: boolean; missing: boolean };

function docker(args: string[], timeout: number, signal?: AbortSignal, env?: NodeJS.ProcessEnv): Promise<Finished> {
  return new Promise((resolve) => {
    execFile('docker', args, { timeout, signal, env, maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const problem = error as (Error & { code?: number | string; killed?: boolean }) | null;
      resolve({
        code: typeof problem?.code === 'number' ? problem.code : problem ? 1 : 0,
        out: [stdout?.trim(), stderr?.trim()].filter(Boolean).join('\n'),
        timedOut: Boolean(problem?.killed),
        missing: problem?.code === 'ENOENT'
      });
    });
  });
}

export type DockerState = 'ready' | 'stopped' | 'missing';

export async function dockerState(): Promise<DockerState> {
  const result = await docker(['version', '--format', '{{.Server.Version}}'], 10_000);
  return result.missing ? 'missing' : result.code === 0 ? 'ready' : 'stopped';
}

// A home folder or a drive as "project" would hand everything to the container.
export function isTooWideToMount(dir: string): boolean {
  const resolved = path.resolve(dir);
  const home = path.resolve(os.homedir());
  const inside = path.relative(resolved, home);
  return path.parse(resolved).root === resolved || inside === '' || !(inside.startsWith('..') || path.isAbsolute(inside));
}

export type ContainerRun =
  | { ran: true; code: number; out: string; timedOut: boolean }
  | { ran: false; problem: string };

export async function runInContainer(options: {
  command: string; projectDir: string; image: string; network: boolean; writable: boolean; timeoutMs: number;
  secretNames?: string[]; env?: NodeJS.ProcessEnv; signal?: AbortSignal;
}): Promise<ContainerRun> {
  const { image, signal } = options;
  const projectDir = path.resolve(options.projectDir);
  if (!/^[a-z0-9][\w./:@-]*$/i.test(image)) return { ran: false, problem: `invalid Docker image name -- ${image}` };
  if (isTooWideToMount(projectDir)) {
    return { ran: false, problem: `${projectDir} is too wide to share with a container. Use the folder of the project itself as cwd` };
  }
  const state = await dockerState();
  if (state !== 'ready') {
    return { ran: false, problem: state === 'missing' ? 'Docker is not installed' : 'Docker is installed but not started' };
  }
  if ((await docker(['image', 'inspect', image], 15_000, signal)).code !== 0) {
    const pulled = await docker(['pull', '--quiet', image], PULL_TIMEOUT_MS, signal);
    if (signal?.aborted) throw new Error('Aborted by user');
    if (pulled.code !== 0) return { ran: false, problem: `the image "${image}" could not be downloaded -- ${pulled.out.slice(-500)}` };
  }

  const emptyFile = path.join(os.tmpdir(), 'ruche-sandbox-empty');
  await fs.writeFile(emptyFile, '');
  const containerName = `ruche-sandbox-${randomUUID()}`;
  const args = sandboxDockerArgs({
    containerName, projectDir, image, command: options.command, network: options.network, writable: options.writable,
    envFiles: await findEnvFiles(projectDir), emptyFile, secretNames: options.secretNames,
    // On Linux files created by root would stay locked for the person.
    user: options.writable && !isWindows && process.getuid ? `${process.getuid()}:${process.getgid?.() ?? 0}` : undefined
  });
  const result = await docker(args, options.timeoutMs, signal, options.env);
  // Killing the docker client does not stop the container.
  if (result.timedOut || signal?.aborted) await docker(['rm', '-f', containerName], 20_000);
  if (signal?.aborted) throw new Error('Aborted by user');
  return { ran: true, code: result.code, out: result.out, timedOut: result.timedOut };
}

// Isolation is a promise made to the person: a command never falls back to
// the computer itself when the container cannot start.
export async function runIsolatedCommand(options: {
  command: string; projectDir: string; network: boolean; timeoutMs: number;
  secretNames: string[]; env: NodeJS.ProcessEnv; signal?: AbortSignal;
}): Promise<string> {
  const result = await runInContainer({ ...options, image: DEFAULT_SANDBOX_IMAGE, writable: true });
  if (!result.ran) {
    return (
      `Refused: the person chose to run commands isolated in Docker, and this one cannot: ${result.problem}. ` +
      'Never look for another way to run it on the computer itself. If Docker is the problem, do not retry: tell the ' +
      'person to start Docker Desktop, or to turn off "isolate commands" in Settings > Verification.'
    );
  }
  if (result.timedOut) return `[exit code: timeout] Command timed out after ${Math.round(options.timeoutMs / 1000)}s and was terminated.\n${result.out}`;
  return `[exit code: ${result.code}] (isolated Linux container, project folder mounted at /workspace${options.network ? '' : ', no network'})\n${result.out || '(no output)'}`;
}
