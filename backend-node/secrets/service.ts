import { db } from '../db';

// Read by tools.ts when spawning execute_command -- kept separate from
// routes.ts so the agent engine doesn't need to import an Express router.
export function getSecretsEnv(): Record<string, string> {
  const rows = db.prepare('SELECT name, value FROM secrets').all() as { name: string; value: string }[];
  const env: Record<string, string> = {};
  for (const row of rows) env[row.name] = row.value;
  return env;
}
