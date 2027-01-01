import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMac, isWindows, pythonCommand } from '../agent/platform';
import { runDesktopAppTool } from '../agent/subagents/desktop/tools';

// Drives a real window with the Desktop agent's own tools. Linux and macOS, in
// a graphical session where nobody is working: it takes the keyboard.
const TITLE = 'ruche (test)';
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-test-'));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function use(tool: string, args: Record<string, unknown> = {}): Promise<string> {
  const answer = await runDesktopAppTool(`desktop_${tool}`, args, workspace);
  console.log(`--- ${tool} ${JSON.stringify(args)}\n${answer}`);
  return answer;
}

async function refOf(wanted: RegExp): Promise<string> {
  const line = (await use('read_window', { title: TITLE })).split('\n').find((l) => wanted.test(l));
  assert.ok(line, `no control matches ${wanted}`);
  return /\[(ref_\d+)\]/.exec(line)![1];
}

async function labelSays(text: string): Promise<void> {
  await sleep(300);
  assert.ok((await use('read_window', { title: TITLE })).includes(text), `the window should show "${text}"`);
}

async function main(): Promise<void> {
  if (isWindows) return console.log('This test is for Linux and macOS.');
  const python = isMac ? pythonCommand() : '/usr/bin/python3';

  const launched = await use('launch_app', { command: `${python} ${path.join(__dirname, 'desktop-window.py')}`, wait_ms: 15000 });
  assert.match(launched, /window title: "Ruche \(test\) window"/);
  assert.match(await use('list_windows'), /Ruche \(test\) window/);

  const field = await refOf(isMac ? /name-field/ : /\] (text|entry)/i);
  const text = 'Été à 100% + {ok} "fin"';
  assert.match(await use('type', { title: TITLE, target: field, text }), /^Typed/);
  assert.equal(await use('get_text', { title: TITLE, target: field }), text);
  if (isMac) assert.equal(await use('get_text', { title: TITLE, target: 'name-field' }), text);
  if (isMac) await refOf(/Button "close button"/);

  assert.match(await use('click', { title: TITLE, target: await refOf(/button.*"Save"/i) }), /^Clicked/);
  await labelSays('saved Été à 100%');

  assert.match(await use('click', { title: TITLE, target: field }), /^Clicked/);
  assert.match(await use('send_keys', { title: TITLE, keys: '{END}{+}b{BACKSPACE}' }), /^Keys sent/);
  await sleep(300);
  assert.equal(await use('get_text', { title: TITLE, target: field }), `${text}+`);
  assert.match(await use('send_keys', { title: TITLE, keys: '^a' }), /^Keys sent/);
  await labelSays('shortcut received');

  const shot = await use('screenshot', { title: TITLE, path: 'shot.png' });
  const image = /^Screenshot saved: (.+)$/.exec(shot)?.[1];
  assert.ok(image, 'a screenshot is saved');
  const { default: sharp } = await import('sharp');
  const { width = 0, height = 0 } = await sharp(fs.readFileSync(image)).metadata();
  fs.rmSync(image);
  assert.ok(width >= 300 && width <= 1000 && height >= 150 && height <= 700, `only the window: ${width}x${height}`);

  assert.match(await use('click', { title: TITLE, target: 'ref_999' }), /^Error: .*not found/);
  assert.match(await use('read_window', { title: 'no such window' }), /^Error: No window found/);

  assert.match(await use('close_app', { title: TITLE }), /^Close requested/);
  await sleep(1500);
  assert.doesNotMatch(await use('list_windows'), /Ruche \(test\) window/);

  if (isMac) {
    await use('launch_app', { command: 'Calculator', wait_ms: 15000 });
    assert.match(await use('read_window', { title: 'Calc' }), /button/i);
    assert.match(await use('close_app', { title: 'Calc', force: true }), /force-closed/);
  }
  console.log('Desktop control works.');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => fs.rmSync(workspace, { recursive: true, force: true }));
