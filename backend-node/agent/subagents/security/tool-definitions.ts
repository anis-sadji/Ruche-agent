export const SECURITY_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'security_scan_code',
      description:
        'Runs static code analysis (Semgrep, 30+ languages, OWASP-Top-10-style rules) over a directory and ' +
        'returns every real finding (file, line, severity, description) -- SQL injection, XSS, unsafe ' +
        'deserialization, path traversal, and hundreds of other known bug patterns. This is pattern-matching over ' +
        'the CODE ITSELF, not secrets or dependency versions -- see security_scan_secrets/security_scan_dependencies for those.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'security_scan_secrets',
      description:
        'Runs Gitleaks over a directory to find hardcoded secrets/API keys/credentials left in the code by ' +
        'mistake. Returns file, line, and rule matched for each -- the secret value itself is never shown in full.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'security_scan_dependencies',
      description:
        "Runs OSV-Scanner (Google) over a directory to check the project's dependencies (npm/pip/etc.) against " +
        'known-vulnerability databases (CVEs). Requires a real lockfile (package-lock.json, requirements.txt, ' +
        'Pipfile.lock, ...) next to the manifest to know exact resolved versions -- a bare package.json with no ' +
        'lockfile cannot be checked precisely.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    }
  }
];
