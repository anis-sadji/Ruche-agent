import os from 'os';
import { isWindows, runPython } from '../../platform';
import fs from 'fs/promises';
import path from 'path';
import { resolveInWorkspace } from '../../tools';
import { pyStr } from '../../python-literal';
import { captureOnUnix, runOnUnix, TERMINAL_REFUSAL, type DesktopResult } from './unix';

const PY_EXEC_OPTS = { maxBuffer: 10 * 1024 * 1024, timeout: 30_000 };

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Shared by every script below -- connects to a top-level window by a
// title regex (deduped by process id, since some Windows 11 UWP-hosted
// apps -- verified live with Calculator -- report two ambiguous matches
// for the exact same visible window), then exposes visible_descendants()/
// resolve_control() so each tool's own script stays short. ref_N is the
// Nth visible control in a fixed enumeration order (same idea as the Web
// agent's [ref_N] handles) -- only valid until the window's content
// actually changes, same caveat as there. auto_id (when a control has one,
// verified live: Windows' own built-in apps expose real stable ids like
// "clearButton"/"num7Button") is the more durable way to target a control
// across separate calls.
const PY_HELPERS = `
import json, re as _re
from pywinauto import Application, findwindows

def _find_pid(title_substring):
    # title_substring is a literal string the caller gave (the tool
    # description promises "a distinctive part of it" -- a plain substring,
    # not a regex) -- re.escape() it and wrap in .*...* so (a) real titles
    # containing regex-special characters (parens, brackets, a leading "*"
    # for unsaved-changes indicators, etc. -- verified live: Notepad's own
    # title gains a "*" prefix the moment its content is edited) are matched
    # as LITERAL text, and (b) matching a substring ANYWHERE in the title
    # works, not just a prefix (pywinauto's title_re is start-anchored).
    pattern = ".*" + _re.escape(title_substring) + ".*"
    matches = findwindows.find_elements(title_re=pattern, backend="uia", visible_only=True, top_level_only=True)
    seen = []
    for m in matches:
        if m.process_id not in seen:
            seen.append(m.process_id)
    if not seen:
        raise RuntimeError("No window found matching " + repr(title_substring))
    return seen[0]

def connect(title_pattern):
    pid = _find_pid(title_pattern)
    app = Application(backend="uia").connect(process=pid)
    return app.top_window()

def visible_descendants(win, max_count=200):
    out = []
    for ctrl in win.descendants():
        try:
            if not ctrl.is_visible():
                continue
            rect = ctrl.rectangle()
            if rect.width() <= 0 or rect.height() <= 0:
                continue
        except Exception:
            continue
        out.append(ctrl)
        if len(out) >= max_count:
            break
    return out

def resolve_control(win, target):
    m = _re.match(r'^ref_(\\d+)$', target)
    if m:
        idx = int(m.group(1))
        ctrls = visible_descendants(win)
        if idx < 0 or idx >= len(ctrls):
            raise RuntimeError("ref '" + target + "' not found -- re-read the window with desktop_read_window, it may have changed")
        return ctrls[idx]
    ctrl = win.child_window(auto_id=target)
    if not ctrl.exists():
        raise RuntimeError("No control with auto_id '" + target + "' found -- use a ref_N from desktop_read_window instead")
    return ctrl.wrapper_object()
`;

// The scripts below are the Windows version of each operation; unix.ts has the
// Linux and macOS ones, which answer with the same fields.
function runDesktopOp(op: string, args: Record<string, unknown>, windowsScript: string): Promise<DesktopResult> {
  return isWindows ? runPyScript(windowsScript, op) : runOnUnix(op, args);
}

const PY_NO_TERMINAL = `
import ctypes
TERMINALS = {
    'cmd.exe', 'powershell.exe', 'pwsh.exe', 'windowsterminal.exe', 'conhost.exe', 'openconsole.exe', 'wsl.exe', 'bash.exe', 'mintty.exe', 'regedit.exe',
    'terminal', 'iterm2', 'warp', 'script editor', 'gnome-terminal-server', 'gnome-terminal-', 'kgx', 'ptyxis', 'ptyxis-agent', 'konsole', 'yakuake', 'xterm', 'uxterm', 'rxvt', 'urxvt',
    'xfce4-terminal', 'lxterminal', 'mate-terminal', 'qterminal', 'kitty', 'alacritty', 'tilix', 'terminator', 'foot', 'wezterm-gui', 'ghostty', 'krunner'
}

def refuse_terminal(win):
    # A classic console gives the process it runs: cmd.exe, python.exe...
    if win.class_name() in ('ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS'):
        raise RuntimeError("${TERMINAL_REFUSAL}")
    handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, win.process_id())
    name, size = ctypes.create_unicode_buffer(1024), ctypes.c_ulong(1024)
    found = handle and ctypes.windll.kernel32.QueryFullProcessImageNameW(handle, 0, name, ctypes.byref(size))
    if handle:
        ctypes.windll.kernel32.CloseHandle(handle)
    program = name.value.split('\\\\')[-1].lower() if found else ''
    is_run_dialog = program == 'explorer.exe' and win.class_name() == '#32770'
    if program in TERMINALS or is_run_dialog:
        raise RuntimeError("${TERMINAL_REFUSAL}")
`;

async function runPyScript(script: string, tag: string): Promise<DesktopResult> {
  const scriptPath = path.join(os.tmpdir(), `_desktop_${tag}_${Date.now()}_${Math.random().toString(36).slice(2)}.py`);
  await fs.writeFile(scriptPath, script, 'utf8');
  try {
    const { stdout } = await runPython(scriptPath, PY_EXEC_OPTS);
    const lastLine = stdout
      .trim()
      .split('\n')
      .filter((l) => l.trim())
      .pop();
    if (!lastLine) return { ok: false, error: 'The script produced no output.' };
    try {
      return { ok: true, data: JSON.parse(lastLine) };
    } catch {
      return { ok: false, error: `Non-JSON output: ${lastLine.slice(0, 500)}` };
    }
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string };
    const detail = [err.stdout, err.stderr].filter((s) => s && s.trim()).join('\n').trim();
    return { ok: false, error: detail || errText(e) };
  } finally {
    await fs.unlink(scriptPath).catch(() => {});
  }
}


async function toolLaunchApp(args: Record<string, unknown>): Promise<string> {
  const command = typeof args.command === 'string' ? args.command.trim() : '';
  if (!command) return 'Refused: command is empty.';
  const waitMs = typeof args.wait_ms === 'number' && args.wait_ms > 0 ? Math.min(args.wait_ms, 15000) : 2000;
  const script = `${PY_HELPERS}
import json, time
from pywinauto import Application, findwindows
from pywinauto.timings import Timings

# Real bugs found live, across several rounds of actual testing -- worth
# recording precisely since each one overturned the previous fix's
# assumption:
# (1) Some apps (verified: Windows 11's own Notepad) do not open a
#     genuinely new window every time they're launched -- they bring an
#     already-open window to the front instead.
# (2) For OTHER apps (verified: Calculator, "calc.exe" in System32 is a
#     redirector stub), the pid pywinauto's start() tracks is NOT the pid
#     that ends up owning the real window -- app.top_window() (pid-based)
#     can then NEVER find it, no matter how long you wait.
# (3) pywinauto's own default window_find_timeout (5s) means a single
#     FAILED app.top_window() call can silently block for that whole
#     duration, capable of eating the entire polling budget on one failed
#     attempt alone.
# (4) The deepest one, found last: "new HWND appeared" is NOT a reliable
#     proxy for "this window is blank" at all -- confirmed live that even
#     after fully KILLING Notepad's process, relaunching it restores its
#     ENTIRE previous tab session (verified: 11 real tabs, some with real
#     leftover text, came back instantly on a "fresh" launch) -- every one
#     of those 11 tabs gets a genuinely NEW HWND, yet none of them are
#     blank. So this no longer tries to classify "new" vs "reactivated" as
#     a proxy for "safe to type into" -- it reports the actual observable
#     facts instead (how many windows appeared, and whether any of their
#     titles carry Windows' own generic "unsaved content" indicator, a
#     leading "*") and leaves the safety judgment to the caller with real
#     information instead of a fragile guess.
Timings.window_find_timeout = 1.0

existing_handles = set()
try:
    for el in findwindows.find_elements(backend="uia", visible_only=True, top_level_only=True):
        existing_handles.add(el.handle)
except Exception:
    pass

try:
    # wait_for_idle=False -- pywinauto's default WaitForInputIdle check
    # blocks for its own internal timeout and never succeeds for modern
    # UWP/MSIX-packaged apps, just burning time until it gives up with a
    # warning (verified live: Windows 11's own Notepad).
    app = Application(backend="uia").start(${pyStr(command)}, wait_for_idle=False)
    deadline = time.time() + (${waitMs} / 1000)
    new_windows = []
    last_new_handles = None
    # Only the fast, pid-independent handle-diff check runs inside this
    # tight loop -- app.top_window() (pid-based, slow to fail per bug #3
    # above) is deliberately NOT called here every 0.3s.
    while time.time() < deadline:
        try:
            current = findwindows.find_elements(backend="uia", visible_only=True, top_level_only=True)
        except Exception:
            current = []
        new_ones = [el for el in current if el.handle not in existing_handles]
        new_handles_now = frozenset(el.handle for el in new_ones)
        if new_ones and new_handles_now == last_new_handles:
            new_windows = new_ones
            break
        last_new_handles = new_handles_now
        time.sleep(0.3)
    reactivated_title = None
    if not new_windows:
        # No genuinely new window ever appeared -- one single, bounded
        # attempt at pywinauto's own pid-based lookup, which works
        # correctly for apps that don't have the redirector-stub problem.
        try:
            top = app.top_window()
            if top.handle in existing_handles:
                reactivated_title = top.window_text()
        except Exception:
            pass
    print(json.dumps({
        "success": True,
        "new_titles": [w.name for w in new_windows],
        "reactivated_title": reactivated_title
    }))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runDesktopOp('launch', { command, wait_ms: waitMs }, script);
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string; new_titles?: string[]; reactivated_title?: string | null };
  if (!data.success) return `Error: could not launch "${command}" -- ${data.error}`;

  const newTitles = data.new_titles ?? [];
  if (newTitles.length === 0 && !data.reactivated_title) {
    return `Launched "${command}", but its window title couldn't be detected yet -- call desktop_list_windows to find it.`;
  }
  if (data.reactivated_title) {
    return (
      `"${command}" did not open a new window -- it brought an already-open one to the front instead ` +
      `(title: "${data.reactivated_title}"). Treat it as possibly containing real content from earlier work -- read it ` +
      `with desktop_read_window/desktop_get_text before typing into it, never assume it's blank.`
    );
  }
  const hasUnsavedMarker = newTitles.some((t) => t.trim().startsWith('*'));
  if (newTitles.length > 1) {
    return (
      `Launched "${command}" -- ${newTitles.length} windows/tabs appeared at once (not just one), likely a restored ` +
      `previous session rather than a single blank canvas: ${newTitles.map((t) => `"${t}"`).join(', ')}. ` +
      `Read the specific one you need with desktop_read_window before typing into it.`
    );
  }
  if (hasUnsavedMarker) {
    return (
      `Launched "${command}" -- window title: "${newTitles[0]}". Its title starts with "*", which usually means it ` +
      `already has unsaved content -- read it with desktop_read_window/desktop_get_text before assuming it's blank.`
    );
  }
  // Deliberately NOT a confident "this is blank, go ahead" message even in
  // the cleanest-looking case -- confirmed live that a single new window
  // with no multi-tab/unsaved-marker signal can still show a REAL, already-
  // saved document (e.g. Notepad++ opening a real file from Downloads with
  // no "*" because it has no pending edits, not because it's empty). No
  // title-based heuristic can reliably rule that out, so this always
  // recommends checking real content instead of ever asserting "safe".
  return (
    `Launched "${command}" -- window title: "${newTitles[0]}". This title doesn't show any of the usual signs of ` +
    `pre-existing content (no unsaved-changes marker, only one window), but that alone doesn't guarantee it's blank -- ` +
    `if what you type needs to go into an empty document, read it first with desktop_read_window/desktop_get_text ` +
    `rather than assuming.`
  );
}

async function toolCloseApp(args: Record<string, unknown>): Promise<string> {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  if (!title) return 'Refused: title is empty.';
  const force = args.force === true;
  const script = `${PY_HELPERS}
import json
try:
    win = connect(${pyStr(title)})
    app_process = win.process_id()
    if ${force ? 'True' : 'False'}:
        from pywinauto import Application
        Application(backend="uia").connect(process=app_process).kill()
        print(json.dumps({"success": True, "mode": "force"}))
    else:
        win.close()
        print(json.dumps({"success": True, "mode": "graceful"}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runDesktopOp('close', { title, force }, script);
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string; mode?: string };
  if (!data.success) return `Error: closing "${title}" failed -- ${data.error}`;
  return data.mode === 'force'
    ? `"${title}" force-closed (any unsaved changes were lost).`
    : `Close requested for "${title}" (like clicking its X / Alt+F4) -- if it has unsaved changes, a confirmation dialog may now be showing; read the window again to check before assuming it's gone.`;
}

async function toolListWindows(): Promise<string> {
  const script = `${PY_HELPERS}
import json
from pywinauto import Desktop
out = []
for w in Desktop(backend="uia").windows():
    try:
        if not w.is_visible():
            continue
        title = w.window_text()
        if not title:
            continue
        out.append({"title": title, "process_id": w.process_id()})
    except Exception:
        continue
print(json.dumps(out))
`;
  const res = await runDesktopOp('list', {}, script);
  if (!res.ok) return `Error: ${res.error}`;
  const windows = res.data as Array<{ title: string; process_id: number }>;
  if (windows.length === 0) return '(no visible top-level windows found)';
  return windows.map((w) => `- "${w.title}" (pid ${w.process_id})`).join('\n');
}

async function toolReadWindow(args: Record<string, unknown>): Promise<string> {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  if (!title) return 'Refused: title is empty -- call desktop_list_windows first to see real window titles.';
  const script = `${PY_HELPERS}
import json
try:
    win = connect(${pyStr(title)})
    out = []
    for ctrl in visible_descendants(win):
        try:
            text = ctrl.window_text()
        except Exception:
            text = ""
        try:
            ctype = ctrl.friendly_class_name()
        except Exception:
            ctype = "?"
        try:
            auto_id = ctrl.automation_id()
        except Exception:
            auto_id = ""
        out.append({"type": ctype, "text": text[:80], "auto_id": auto_id})
    print(json.dumps({"success": True, "title": win.window_text(), "controls": out}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runDesktopOp('read', { title }, script);
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string; title?: string; controls?: Array<{ type: string; text: string; auto_id: string }> };
  if (!data.success) return `Error: ${data.error}`;
  const controls = data.controls ?? [];
  if (controls.length === 0) return `Window "${data.title}" found, but no visible controls detected.`;
  const lines = controls.map((c, i) => {
    const idPart = c.auto_id ? ` (auto_id="${c.auto_id}")` : '';
    return `[ref_${i}] ${c.type}${idPart} "${c.text}"`;
  });
  return `Window: "${data.title}"\n\n${lines.join('\n')}`;
}

async function toolClick(args: Record<string, unknown>): Promise<string> {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const target = typeof args.target === 'string' ? args.target.trim() : '';
  if (!title || !target) return 'Refused: title and target are required.';
  const script = `${PY_HELPERS}${PY_NO_TERMINAL}
import json
try:
    win = connect(${pyStr(title)})
    refuse_terminal(win)
    win.set_focus()
    ctrl = resolve_control(win, ${pyStr(target)})
    ctrl.click_input()
    print(json.dumps({"success": True}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runDesktopOp('click', { title, target }, script);
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string };
  if (!data.success) return `Error: click on "${target}" failed -- ${data.error}`;
  return `Clicked "${target}" in "${title}".`;
}

async function toolType(args: Record<string, unknown>): Promise<string> {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const target = typeof args.target === 'string' ? args.target.trim() : '';
  const text = typeof args.text === 'string' ? args.text : '';
  if (!title || !target) return 'Refused: title and target are required.';
  const submit = args.submit === true;
  const script = `${PY_HELPERS}${PY_NO_TERMINAL}
import json
try:
    win = connect(${pyStr(title)})
    refuse_terminal(win)
    ctrl = resolve_control(win, ${pyStr(target)})
    ctrl.set_focus()
    try:
        ctrl.set_edit_text(${pyStr(text)})
    except Exception:
        ctrl.type_keys(${pyStr(text)}, with_spaces=True)
    if ${submit ? 'True' : 'False'}:
        ctrl.type_keys("{ENTER}")
    print(json.dumps({"success": True}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runDesktopOp('type', { title, target, text, submit }, script);
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string };
  if (!data.success) return `Error: typing into "${target}" failed -- ${data.error}`;
  return `Typed into "${target}" in "${title}".${submit ? ' Enter sent.' : ''}`;
}

async function toolGetText(args: Record<string, unknown>): Promise<string> {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const target = typeof args.target === 'string' ? args.target.trim() : '';
  if (!title || !target) return 'Refused: title and target are required.';
  const script = `${PY_HELPERS}
import json
try:
    win = connect(${pyStr(title)})
    ctrl = resolve_control(win, ${pyStr(target)})
    print(json.dumps({"success": True, "text": ctrl.window_text()}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runDesktopOp('gettext', { title, target }, script);
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string; text?: string };
  if (!data.success) return `Error: ${data.error}`;
  return data.text ?? '';
}

async function toolSendKeys(args: Record<string, unknown>): Promise<string> {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  const keys = typeof args.keys === 'string' ? args.keys : '';
  if (!title || !keys) return 'Refused: title and keys are required.';
  const script = `${PY_HELPERS}${PY_NO_TERMINAL}
import json
try:
    win = connect(${pyStr(title)})
    refuse_terminal(win)
    win.set_focus()
    win.type_keys(${pyStr(keys)})
    print(json.dumps({"success": True}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = await runDesktopOp('keys', { title, keys }, script);
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string };
  if (!data.success) return `Error: sending keys to "${title}" failed -- ${data.error}`;
  return `Keys sent to "${title}".`;
}

async function toolScreenshot(args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  const title = typeof args.title === 'string' ? args.title.trim() : '';
  if (!title) return 'Refused: title is empty.';
  const outPath = resolveInWorkspace(workspaceDir, typeof args.path === 'string' && args.path.trim() ? args.path.trim() : `desktop_${Date.now()}.png`, 'desktop');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const script = `${PY_HELPERS}
import json
try:
    win = connect(${pyStr(title)})
    img = win.capture_as_image()
    img.save(${pyStr(outPath)})
    print(json.dumps({"success": True}))
except Exception as e:
    print(json.dumps({"success": False, "error": str(e)}))
`;
  const res = isWindows ? await runPyScript(script, 'shot') : await captureOnUnix(title, outPath);
  if (!res.ok) return `Error: ${res.error}`;
  const data = res.data as { success: boolean; error?: string };
  if (!data.success) return `Error: screenshot of "${title}" failed -- ${data.error}`;
  return `Screenshot saved: ${outPath}`;
}

export async function runDesktopAppTool(name: string, args: Record<string, unknown>, workspaceDir: string): Promise<string> {
  try {
    switch (name) {
      case 'desktop_launch_app':
        return await toolLaunchApp(args);
      case 'desktop_close_app':
        return await toolCloseApp(args);
      case 'desktop_list_windows':
        return await toolListWindows();
      case 'desktop_read_window':
        return await toolReadWindow(args);
      case 'desktop_click':
        return await toolClick(args);
      case 'desktop_type':
        return await toolType(args);
      case 'desktop_get_text':
        return await toolGetText(args);
      case 'desktop_send_keys':
        return await toolSendKeys(args);
      case 'desktop_screenshot':
        return await toolScreenshot(args, workspaceDir);
      default:
        return `Refused: unknown desktop tool "${name}".`;
    }
  } catch (e) {
    return `Error: ${errText(e)}`;
  }
}
