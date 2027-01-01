import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { recordScenarios, removeTestHome } from './engine-scenarios';

// Compares what the agent loop does today with the recorded behaviour. After
// a change made on purpose, record again and review the difference:
//   npm run test:engine -- --update
const SNAPSHOT = path.join(__dirname, 'engine-behavior.json');

type Recorded = {
  events: unknown[];
  requests: { messages: { role: string }[]; tools: string[] }[];
  toolCalls: unknown[];
  unusedConfirmations: number;
};

// The system prompt and the long list of tools are wording, not behaviour.
function summarize({ events, requests, toolCalls, unusedConfirmations }: Recorded) {
  const last = requests[requests.length - 1];
  return {
    events: events.filter((e) => (e as { kind?: string }).kind !== 'StreamingDeltaEvent'),
    toolCalls,
    unusedConfirmations,
    requestCount: requests.length,
    lastRequest: last?.messages.filter((m) => m.role !== 'system').slice(-12)
  };
}

async function main(): Promise<void> {
  const recorded = Object.fromEntries(
    Object.entries((await recordScenarios()) as Record<string, Recorded>).map(([name, r]) => [name, summarize(r)])
  );
  if (process.argv.includes('--update')) {
    fs.writeFileSync(SNAPSHOT, JSON.stringify(recorded, null, 1) + '\n');
    console.log(`Recorded ${Object.keys(recorded).length} scenarios.`);
    return;
  }
  const expected = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) as typeof recorded;
  assert.deepStrictEqual(Object.keys(recorded), Object.keys(expected));
  for (const name of Object.keys(expected)) {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(recorded[name])), expected[name], name);
    console.log(`PASS: ${name}`);
  }
  console.log(`\nALL ${Object.keys(expected).length} ENGINE SCENARIOS PASSED`);
}

main().then(
  () => { removeTestHome(); process.exit(0); },
  (error) => { console.error(error); removeTestHome(); process.exit(1); }
);
