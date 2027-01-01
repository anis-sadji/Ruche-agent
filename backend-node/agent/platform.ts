import { exec, execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import util from 'util';
import { BACKEND_DIR } from '../app-paths';

// Everything that changes from one system to another: the shell, Python,
// opening a file or an application, screenshots.
export const isWindows = process.platform === 'win32';
export const isMac = process.platform === 'darwin';
export const SYSTEM_NAME = isWindows ? 'Windows PC' : isMac ? 'Mac (macOS)' : 'Linux PC';
export const SHELL_NAME = isWindows ? 'PowerShell' : isMac ? 'zsh' : 'bash';

const execAsync = util.promisify(exec);
const execFileAsync = util.promisify(execFile);

// PowerShell writes in the system code page unless told otherwise.
const UTF8_PREAMBLE =
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ' +
  '$OutputEncoding = [System.Text.Encoding]::UTF8; ';

export function shellInvocation(command: string): { file: string; args: string[] } {
  if (isWindows) return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', UTF8_PREAMBLE + command] };
  return { file: isMac ? '/bin/zsh' : '/bin/bash', args: ['-c', command] };
}

// Linux and macOS refuse `pip install` outside a virtual environment, so the
// one in backend-node/.venv is used when it exists.
export function pythonCommand(): string {
  if (isWindows) return 'python';
  const venv = path.join(BACKEND_DIR, '.venv', 'bin', 'python');
  return fs.existsSync(venv) ? venv : 'python3';
}

type PythonOptions = { cwd?: string; maxBuffer?: number; timeout?: number; env?: NodeJS.ProcessEnv };

// Python writes in the Windows code page by default, which garbles accents or
// fails on characters it does not have.
export function runPython(scriptPath: string, options: PythonOptions = {}): Promise<{ stdout: string; stderr: string }> {
  const settings = { ...options, encoding: 'utf8' as const, env: { ...process.env, ...options.env, PYTHONIOENCODING: 'utf-8' } };
  // Through the shell on Windows, where `python` can be a .bat shim.
  return isWindows ? execAsync(`python "${scriptPath}"`, settings) : execFileAsync(pythonCommand(), [scriptPath], settings);
}

async function firstThatWorks(attempts: [string, string[]][], signal?: AbortSignal): Promise<string | null> {
  let problem = '';
  for (const [file, args] of attempts) {
    try {
      await execFileAsync(file, args, { timeout: 15_000, signal });
      return null;
    } catch (error) {
      if (signal?.aborted) throw new Error('Aborted by user');
      problem = error instanceof Error ? error.message : String(error);
    }
  }
  return problem;
}

// macOS and Linux only; Windows has its own way (see openApplication).
export async function openOnUnix(target: string, signal?: AbortSignal): Promise<string> {
  // A name starting with a dash would be read as an option.
  if (target.startsWith('-')) return `Failed to open "${target}": invalid name.`;
  const isFileOrUrl = /^(?:https?|mailto):/i.test(target) || fs.existsSync(target);
  let problem: string | null;
  if (isMac) {
    problem = await firstThatWorks([['open', isFileOrUrl ? [target] : ['-a', target]]], signal);
  } else if (isFileOrUrl) {
    problem = await firstThatWorks([['xdg-open', [target]], ['gio', ['open', target]]], signal);
  } else {
    problem = await firstThatWorks([['gtk-launch', [target]]], signal);
    if (problem !== null && /^[\w.+-]+$/.test(target)) problem = await launchProgram(target.toLowerCase());
  }
  return problem === null ? `Opened "${target}".` : `Failed to open "${target}": ${problem}`;
}

function launchProgram(name: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(name, [], { detached: true, stdio: 'ignore' });
    child.once('error', (error) => resolve(error.message));
    child.once('spawn', () => {
      child.unref();
      resolve(null);
    });
  });
}

// Each Linux desktop ships a different tool: the first one that answers wins.
export async function screenshotOnUnix(filePath: string, signal?: AbortSignal): Promise<string | null> {
  if (isMac) return firstThatWorks([['screencapture', ['-x', filePath]]], signal);
  const problem = await firstThatWorks(
    [['gnome-screenshot', ['-f', filePath]], ['spectacle', ['-b', '-n', '-o', filePath]], ['grim', [filePath]], ['scrot', [filePath]]],
    signal
  );
  return problem === null ? null : `${problem}. Install one of: gnome-screenshot, spectacle, grim, scrot.`;
}
