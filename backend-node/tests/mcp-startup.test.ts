import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Real server processes: one that starts late, one that never answers.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ruche-mcp-tests-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;

/* eslint-disable @typescript-eslint/no-require-imports */
// Would load the embedding model, which has nothing to do with this.
require('../agent/mcp-catalog-relevance').semanticRelevantCatalogNames = async () => new Set();
const { closeMcpConnectionsForConversation, connectMcpServers } = require('../agent/mcp');
const { db } = require('../db');

const starts = path.join(tmpHome, 'starts.txt');
const serverFile = path.join(tmpHome, 'server.cjs');
const sdk = JSON.stringify(path.dirname(require.resolve('@modelcontextprotocol/sdk/server/index.js')));
fs.writeFileSync(
  serverFile,
  `const path = require('path'), fs = require('fs');
   fs.appendFileSync(${JSON.stringify(starts)}, process.pid + '\\n');
   const sdk = ${sdk};
   const { Server } = require(path.join(sdk, 'index.js'));
   const { StdioServerTransport } = require(path.join(sdk, 'stdio.js'));
   const { ListToolsRequestSchema } = require(path.join(sdk, '..', 'types.js'));
   setTimeout(() => {
     const server = new Server({ name: 'late', version: '1' }, { capabilities: { tools: {} } });
     server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'hello', inputSchema: { type: 'object' } }] }));
     server.connect(new StdioServerTransport());
   }, 16000);`
);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function main(): Promise<void> {
  db.prepare('UPDATE mcp_servers SET enabled = 0').run();
  db.prepare("INSERT INTO mcp_servers (name, transport, command, args, enabled, source) VALUES ('Late', 'stdio', ?, ?, 1, 'custom')").run(
    process.execPath,
    JSON.stringify([serverFile])
  );

  const first = await connectMcpServers('c1', 'bonjour', tmpHome);
  assert.strictEqual(first.tools.length, 0, 'not ready yet, and the turn did not wait for it');
  console.log('PASS: a slow server does not block the turn');

  const second = await connectMcpServers('c1', 'encore', tmpHome);
  assert.deepStrictEqual(second.tools.map((t: { function: { name: string } }) => t.function.name), ['Late__hello']);
  const pids = fs.readFileSync(starts, 'utf8').trim().split('\n').map(Number);
  assert.strictEqual(pids.length, 1, 'started once, not once per message');
  console.log('PASS: it is ready for the next message, started only once');

  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1000);
  const before = Date.now();
  await connectMcpServers('c2', 'bonjour', tmpHome, stop.signal);
  assert.ok(Date.now() - before < 5000);
  console.log('PASS: Stop does not wait for a starting server');

  await closeMcpConnectionsForConversation('c1');
  await closeMcpConnectionsForConversation('c2');
  // A starting server is closed once it has started; that takes longer on a busy computer.
  await sleep(19_000);
  const running = () => fs.readFileSync(starts, 'utf8').trim().split('\n').map(Number).filter(isRunning);
  for (let i = 0; i < 40 && running().length; i++) await sleep(1000);
  assert.deepStrictEqual(running(), []);
  console.log('PASS: no server left behind');
}

main()
  .then(() => 0, (error) => (console.error(error), 1))
  .then((code) => {
    db.close();
    fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 5 });
    if (!code) console.log('\nALL MCP STARTUP TESTS PASSED');
    process.exit(code);
  });
