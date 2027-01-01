import { execFile } from 'child_process';
import fs from 'fs/promises';
import * as fsSync from 'fs';
import path from 'path';
import os from 'os';
import util from 'util';
import { isWindows } from '../../platform';

const execFileAsync = util.promisify(execFile);
const SCAN_TIMEOUT_MS = 180_000;
const MAX_BUFFER = 20 * 1024 * 1024;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Gitleaks/OSV-Scanner are bundled as standalone .exe files (backend-node/
// vendor/security/) so a fresh end-user install never depends on them
// separately installing anything via winget/apt/etc -- verified live that a
// system-PATH install can silently stop resolving (a fresh shell not
// picking up a registry PATH change made after it started), so a bundled
// binary at a known, fixed path is strictly more reliable than relying on
// PATH at all. Walking up from __dirname (rather than a fixed relative
// "../../../") because this file's real on-disk depth differs between
// running via ts-node (source tree) and the compiled dist/ build.
let backendRootCache: string | null | undefined;
function findBackendRoot(): string | null {
  if (backendRootCache !== undefined) return backendRootCache;
  let dir = __dirname;
  for (let i = 0; i < 10; i++) {
    if (fsSync.existsSync(path.join(dir, 'vendor', 'security'))) {
      backendRootCache = dir;
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  backendRootCache = null;
  return null;
}

// Falls back to the bare command name (relies on system PATH) if the
// bundled binary isn't found for some reason -- never a hard requirement,
// just the preferred path when present.
function resolveBinary(name: 'gitleaks' | 'osv-scanner'): string {
  const root = findBackendRoot();
  if (!root || !isWindows) return name;
  const bundled = path.join(root, 'vendor', 'security', `${name}.exe`);
  return fsSync.existsSync(bundled) ? bundled : name;
}

// Semgrep was the original choice for security_scan_code, but its bundled
// semgrep-core.exe alone is 233MB (compiled parsers for 35+ languages baked
// into one binary -- confirmed by inspecting the actual install, not
// guessed) out of a ~350MB total footprint even after trimming everything
// else safely removable. Replaced with a per-language toolbelt instead,
// after explicit direction that full language-coverage parity doesn't
// matter as much as footprint: Bandit for Python (a real, mature, focused
// tool -- pip-installed into its OWN minimal embeddable-Python env, ~31MB
// total including the Python runtime) and ESLint + eslint-plugin-security
// for JS/TS (already-installed real npm dependencies of this project, a
// few MB, no separate vendor bundling needed since Node.js is already this
// app's own runtime). Both verified live against real vulnerable fixtures
// (SQL/command injection, hardcoded secrets, eval/path-traversal) before
// being wired in. Real, known trade-off: languages outside Python/JS/TS
// (Java, PHP, Ruby, C/C++, etc.) get NO static-analysis coverage from this
// tool at all -- security_scan_secrets/security_scan_dependencies are
// language-agnostic and still cover those files.
function resolveBanditPython(): string | null {
  const root = findBackendRoot();
  if (!root || !isWindows) return null;
  const bundled = path.join(root, 'vendor', 'bandit', 'python', 'python.exe');
  return fsSync.existsSync(bundled) ? bundled : null;
}

const CODE_SCAN_EXCLUDE_DIRS = /(^|[\\/])(node_modules|\.git|dist|build|\.next|__pycache__|venv|\.venv)([\\/]|$)/i;

async function findFilesByExtension(rootDir: string, extensions: string[], maxFiles: number): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string): Promise<void> {
    if (found.length >= maxFiles) return;
    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= maxFiles) return;
      const full = path.join(dir, entry.name);
      if (CODE_SCAN_EXCLUDE_DIRS.test(full)) continue;
      if (entry.isDirectory()) {
        await walk(full);
      } else if (extensions.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
        found.push(full);
      }
    }
  }
  await walk(rootDir);
  return found;
}

async function runBandit(targetPath: string): Promise<string | null> {
  const pythonExe = resolveBanditPython();
  if (!pythonExe) return null;
  const pyFiles = await findFilesByExtension(targetPath, ['.py'], 5000);
  if (pyFiles.length === 0) return null;
  const result = await runForStdout(pythonExe, ['-m', 'bandit', '-r', targetPath, '-f', 'json', '-q']);
  if ('error' in result) return `[Python/Bandit] Error: ${result.error}`;
  let data: { results?: Array<{ test_id?: string; issue_severity?: string; issue_confidence?: string; filename?: string; line_number?: number; issue_text?: string }> };
  try {
    data = JSON.parse(result.stdout);
  } catch {
    return '[Python/Bandit] Error: could not parse output.';
  }
  const findings = data.results ?? [];
  if (findings.length === 0) return `[Python/Bandit] ${pyFiles.length} file(s) scanned -- 0 findings.`;
  const lines = findings.slice(0, 100).map((r) => {
    const loc = `${r.filename}:${r.line_number ?? '?'}`;
    return `[${r.issue_severity ?? '?'}/${r.issue_confidence ?? '?'}] ${loc} -- ${r.test_id}\n  ${(r.issue_text ?? '').replace(/\s+/g, ' ')}`;
  });
  return `[Python/Bandit] ${findings.length} finding(s) across ${pyFiles.length} file(s):\n\n${lines.join('\n\n')}`;
}

async function runEslintSecurity(targetPath: string): Promise<string | null> {
  const jsFiles = await findFilesByExtension(targetPath, ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'], 5000);
  if (jsFiles.length === 0) return null;
  try {
    // Lazy-required: this codebase's own dev/runtime dependency, not a
    // bundled vendor binary -- Node.js is already this app's own runtime.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { ESLint } = require('eslint');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const securityPlugin = require('eslint-plugin-security');
    const eslint = new ESLint({
      cwd: targetPath,
      overrideConfigFile: true,
      baseConfig: [
        {
          files: ['**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs', '**/*.ts', '**/*.tsx'],
          plugins: { security: securityPlugin },
          rules: securityPlugin.configs.recommended.rules,
          languageOptions: { ecmaVersion: 2022, sourceType: 'module' }
        }
      ]
    });
    const results = await eslint.lintFiles(jsFiles.map((f: string) => path.relative(targetPath, f)));
    type LintMsg = { ruleId?: string | null; line?: number; message?: string };
    type LintResult = { filePath: string; messages: LintMsg[] };
    const allMessages: Array<{ file: string; msg: LintMsg }> = [];
    for (const r of results as LintResult[]) {
      for (const msg of r.messages) allMessages.push({ file: r.filePath, msg });
    }
    if (allMessages.length === 0) return `[JS-TS/ESLint-security] ${jsFiles.length} file(s) scanned -- 0 findings.`;
    const lines = allMessages.slice(0, 100).map(({ file, msg }) => `[${msg.ruleId ?? '?'}] ${file}:${msg.line ?? '?'}\n  ${msg.message ?? ''}`);
    return `[JS-TS/ESLint-security] ${allMessages.length} finding(s) across ${jsFiles.length} file(s):\n\n${lines.join('\n\n')}`;
  } catch (e) {
    return `[JS-TS/ESLint-security] Error: ${errText(e)}`;
  }
}

// semgrep uses exit code 0 even when it has findings, and prints its JSON
// result straight to stdout -- verified live.
async function runForStdout(cmd: string, args: string[]): Promise<{ stdout: string } | { error: string }> {
  try {
    const res = await execFileAsync(cmd, args, { timeout: SCAN_TIMEOUT_MS, maxBuffer: MAX_BUFFER });
    return { stdout: res.stdout };
  } catch (e) {
    const err = e as { code?: number | string; stdout?: string; stderr?: string };
    if (err.code === 'ENOENT') return { error: `"${cmd}" is not installed or not on PATH.` };
    // Bandit (and some other CLIs) exit non-zero even on a normal successful
    // run WITH findings in some versions/configs -- if real JSON made it to
    // stdout despite the non-zero exit, prefer that over treating it as a
    // hard failure (verified live: this genuinely happened with bandit -q).
    if (err.stdout && err.stdout.trim().startsWith('{')) return { stdout: err.stdout };
    const detail = [err.stdout, err.stderr].filter((s) => s && s.trim()).join('\n').trim();
    return { error: detail || errText(e) };
  }
}

// gitleaks/osv-scanner both write their real result to a --report-path/
// --output-file file, and BOTH use a non-zero exit code to mean "the scan
// ran fine AND found something" (not "the tool crashed") -- verified live
// for each: gitleaks exits 1 with "leaks found: N" on stderr, osv-scanner
// exits 1 the same way. So the process "failing" is expected and must NOT
// be treated as an error -- the report file on disk is the source of
// truth, checked after the run regardless of exit code. Only a missing
// binary (ENOENT) is a genuine failure here.
async function runForReportFile(cmd: string, args: string[]): Promise<{ error: string } | null> {
  try {
    await execFileAsync(cmd, args, { timeout: SCAN_TIMEOUT_MS, maxBuffer: MAX_BUFFER });
    return null;
  } catch (e) {
    const err = e as { code?: number | string };
    if (err.code === 'ENOENT') return { error: `"${cmd}" is not installed or not on PATH.` };
    return null; // non-zero exit for any other reason -- still check the report file below
  }
}

async function toolScanCode(args: Record<string, unknown>): Promise<string> {
  const targetPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!targetPath) return 'Refused: path is empty.';
  const [banditResult, eslintResult] = await Promise.all([runBandit(targetPath), runEslintSecurity(targetPath)]);
  const sections = [banditResult, eslintResult].filter((s): s is string => s !== null);
  if (sections.length === 0) {
    return (
      'No Python or JS/TS files found under this path -- static analysis currently only covers those two ' +
      'language families (Bandit for Python, ESLint+eslint-plugin-security for JS/TS), not a general-purpose ' +
      'engine for every language. Other file types were not analyzed for code-level vulnerabilities by this tool.'
    );
  }
  return sections.join('\n\n---\n\n');
}

async function toolScanSecrets(args: Record<string, unknown>): Promise<string> {
  const targetPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!targetPath) return 'Refused: path is empty.';
  const reportPath = path.join(os.tmpdir(), `gitleaks_${Date.now()}_${Math.random().toString(36).slice(2)}.json`);
  const runError = await runForReportFile(resolveBinary('gitleaks'), ['dir', targetPath, '-f', 'json', '-r', reportPath, '--no-banner']);
  if (runError) {
    await fs.unlink(reportPath).catch(() => {});
    return `Error: secrets scan (Gitleaks) failed -- ${runError.error}`;
  }
  let findings: Array<{ RuleID?: string; File?: string; StartLine?: number; Secret?: string }>;
  try {
    const raw = await fs.readFile(reportPath, 'utf8');
    findings = raw.trim() ? JSON.parse(raw) : [];
  } catch (e) {
    return `Error: secrets scan (Gitleaks) ran but produced no readable report -- ${errText(e)}`;
  } finally {
    await fs.unlink(reportPath).catch(() => {});
  }
  if (findings.length === 0) return 'No secrets/API keys found -- 0 findings.';
  const lines = findings.map((f) => {
    const secret = typeof f.Secret === 'string' ? `${f.Secret.slice(0, 6)}...(${f.Secret.length} chars, redacted)` : '(redacted)';
    return `[${f.RuleID}] ${f.File}:${f.StartLine} -- ${secret}`;
  });
  return `${findings.length} secret(s) found -- these should be removed from the code and rotated:\n\n${lines.join('\n')}`;
}

async function toolScanDependencies(args: Record<string, unknown>): Promise<string> {
  const targetPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!targetPath) return 'Refused: path is empty.';
  const reportPath = path.join(os.tmpdir(), `osv_${Date.now()}_${Math.random().toString(36).slice(2)}.json`);
  const runError = await runForReportFile(resolveBinary('osv-scanner'), ['scan', 'source', '--format', 'json', '--output-file', reportPath, targetPath]);
  if (runError) {
    await fs.unlink(reportPath).catch(() => {});
    return `Error: dependency vulnerability scan (OSV-Scanner) failed -- ${runError.error}`;
  }
  let data: { results?: Array<{ packages?: Array<{ package?: { name?: string; version?: string }; vulnerabilities?: Array<{ id?: string; summary?: string }> }> }> };
  try {
    const raw = await fs.readFile(reportPath, 'utf8');
    data = raw.trim() ? JSON.parse(raw) : {};
  } catch (e) {
    return `Error: dependency vulnerability scan (OSV-Scanner) ran but produced no readable report -- ${errText(e)}`;
  } finally {
    await fs.unlink(reportPath).catch(() => {});
  }
  const rows: string[] = [];
  for (const group of data.results ?? []) {
    for (const pkg of group.packages ?? []) {
      const vulns = pkg.vulnerabilities ?? [];
      if (vulns.length === 0) continue;
      const name = pkg.package?.name ?? '?';
      const version = pkg.package?.version ?? '?';
      const ids = vulns.map((v) => v.id).filter(Boolean).slice(0, 5).join(', ');
      rows.push(`${name}@${version} -- ${vulns.length} known vulnerabilit${vulns.length > 1 ? 'ies' : 'y'} (${ids})`);
    }
  }
  if (rows.length === 0) {
    return 'No known-vulnerable dependencies found -- 0 findings. (Requires a real lockfile -- package-lock.json, requirements.txt, etc. -- next to the manifest; a bare package.json/requirements.in with no lockfile cannot be checked for exact versions.)';
  }
  return `${rows.length} package(s) with known vulnerabilities:\n\n${rows.join('\n')}`;
}

export async function runSecurityAppTool(name: string, args: Record<string, unknown>): Promise<string> {
  try {
    switch (name) {
      case 'security_scan_code':
        return await toolScanCode(args);
      case 'security_scan_secrets':
        return await toolScanSecrets(args);
      case 'security_scan_dependencies':
        return await toolScanDependencies(args);
      default:
        return `Refused: unknown security tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${errText(e)}`;
  }
}
