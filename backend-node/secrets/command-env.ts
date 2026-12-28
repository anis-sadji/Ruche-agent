// Credentials of the app itself, loaded from backend-node/.env. Commands have
// no reason to inherit them, so they follow the same rule as stored secrets.
const APP_CREDENTIALS = ['GOOGLE_CLIENT_SECRET', 'MICROSOFT_CLIENT_SECRET'];

function mentions(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Case-insensitive because environment variable names are on Windows.
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'i').test(text);
}

// Environment for a shell command: a stored secret is only present when the
// command names it ($env:NAME, %NAME%, process.env.NAME...) or when the model
// asked for it through `secrets`, which covers scripts that read it themselves.
export function buildCommandEnv(
  command: string,
  requested: unknown,
  secretsEnv: Record<string, string>,
  baseEnv: NodeJS.ProcessEnv = process.env
): { env: NodeJS.ProcessEnv; withheld: string[] } {
  const requestedNames = new Set(Array.isArray(requested) ? requested.map((n) => String(n).toLowerCase()) : []);
  const isAllowed = (name: string): boolean => requestedNames.has(name.toLowerCase()) || mentions(command, name);

  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (APP_CREDENTIALS.includes(key.toUpperCase()) && !isAllowed(key)) delete env[key];
  }

  const withheld: string[] = [];
  for (const [name, value] of Object.entries(secretsEnv)) {
    if (isAllowed(name)) env[name] = value;
    else withheld.push(name);
  }
  return { env, withheld };
}

// Appended to the output of a failed command that complains about a secret it
// was not given, so the model can fix the call instead of guessing.
export function withheldSecretsHint(output: string, withheld: string[]): string {
  const names = withheld.filter((name) => mentions(output, name));
  if (names.length === 0) return '';
  return (
    `\n[Stored secret(s) not passed to this command: ${names.join(', ')}. If this command is trusted and the ` +
    `user's task needs them, run it again with secrets: ${JSON.stringify(names)}.]`
  );
}
