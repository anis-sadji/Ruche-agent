import { execFile } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import util from 'util';
import { pyStr } from '../../python-literal';
import { isMac, pythonCommand, screenshotOnUnix } from '../../platform';

// Desktop control on Linux and macOS. Both read and act through the
// accessibility service of the system, the one screen readers use: AT-SPI on
// Linux, the Accessibility API on macOS. Each operation prints one JSON line
// with the same fields as its Windows counterpart in tools.ts.
const execFileAsync = util.promisify(execFile);

// Used on every system.
export const PY_TERMINALS = `TERMINALS = {
    'cmd.exe', 'powershell.exe', 'pwsh.exe', 'windowsterminal.exe', 'conhost.exe', 'openconsole.exe', 'wsl.exe', 'bash.exe', 'mintty.exe', 'regedit.exe',
    'terminal', 'iterm2', 'warp', 'script editor', 'gnome-terminal-server', 'gnome-terminal-', 'kgx', 'ptyxis', 'ptyxis-agent', 'konsole', 'yakuake', 'xterm', 'uxterm', 'rxvt', 'urxvt',
    'xfce4-terminal', 'lxterminal', 'mate-terminal', 'qterminal', 'kitty', 'alacritty', 'tilix', 'terminator', 'foot', 'wezterm-gui', 'ghostty', 'krunner',
    # Programs that start commands, or find and start any other.
    'powershell_ise.exe', 'taskmgr.exe', 'mmc.exe', 'searchhost.exe', 'searchapp.exe', 'startmenuexperiencehost.exe', 'powertoys.powerlauncher.exe', 'spotlight', 'rofi', 'ulauncher',
    # Code editors, which have their own terminal.
    'code.exe', 'code - insiders.exe', 'vscodium.exe', 'cursor.exe', 'windsurf.exe', 'trae.exe', 'kiro.exe', 'antigravity.exe', 'zed.exe', 'devenv.exe', 'positron.exe', 'rstudio.exe',
    'idea64.exe', 'pycharm64.exe', 'webstorm64.exe', 'phpstorm64.exe', 'clion64.exe', 'goland64.exe', 'rider64.exe', 'rubymine64.exe', 'datagrip64.exe', 'rustrover64.exe', 'studio64.exe',
    'code', 'code-insiders', 'code - insiders', 'codium', 'vscodium', 'cursor', 'windsurf', 'trae', 'kiro', 'antigravity', 'zed', 'zed-editor', 'positron', 'rstudio', 'xcode', 'emacs',
    'idea', 'pycharm', 'webstorm', 'phpstorm', 'clion', 'goland', 'rider', 'rubymine', 'datagrip', 'rustrover', 'studio'
}`;

// A command typed in a terminal would never be checked.
export const TERMINAL_REFUSAL =
  'this window can start commands (terminal, code editor, file explorer...). Use the command and file tools instead, where they can be checked';

export type DesktopResult = { ok: true; data: unknown } | { ok: false; error: string };

// What both systems share. A backend defines: windows() -> [(title, pid,
// window)], children(c), visible(c), role(c), label(c), ident(c), press(c),
// set_text(c, text), full_text(c), focus(c), bring_to_front(w, pid),
// send(modifiers, key), type_text(text), launch(command), close(w, pid).
const PY_SHARED = String.raw`
import json, os, re, shlex, signal, subprocess, sys, time

def fail(message):
    print(json.dumps({"success": False, "error": message}))
    sys.exit(0)

def find_window(part):
    for title, pid, window in windows():
        if part.lower() in title.lower():
            return title, pid, window
    raise RuntimeError("No window found matching " + repr(part))

def controls(window, limit=200):
    found, stack, seen = [], list(reversed(children(window))), 0
    while stack and len(found) < limit and seen < 5000:
        control = stack.pop()
        seen += 1
        if not visible(control):
            continue
        found.append(control)
        stack.extend(reversed(children(control)))
    return found

def resolve(window, target):
    match = re.match(r"^ref_(\d+)$", target)
    everything = controls(window)
    if match:
        if int(match.group(1)) < len(everything):
            return everything[int(match.group(1))]
        raise RuntimeError("ref '" + target + "' not found -- re-read the window with desktop_read_window, it may have changed")
    for control in everything:
        if ident(control) == target:
            return control
    raise RuntimeError("No control with auto_id '" + target + "' found -- use a ref_N from desktop_read_window instead")

# "^s", "%{F4}", "{TAB 3}", "^(ac)", "{+}": the syntax desktop_send_keys
# documents for every system.
def parse_keys(text):
    i, held, group, out = 0, [], None, []
    names = {"^": "ctrl", "%": "alt", "+": "shift"}
    while i < len(text):
        c = text[i]
        if c in names:
            held.append(names[c])
            i += 1
            continue
        if c == "(":
            group, held = held, []
        elif c == ")":
            group, held = None, []
        else:
            count, key = 1, c
            if c == "{":
                end = text.index("}", i + 2)
                body = text[i + 1:end]
                i = end
                repeat = re.match(r"^(.+?) (\d+)$", body)
                key, count = (repeat.group(1), min(int(repeat.group(2)), 50)) if repeat else (body, 1)
            elif c == "~":
                key = "ENTER"
            out += [((group or []) + held, key)] * count
            held = []
        i += 1
    return out

${PY_TERMINALS}

def refuse_terminal(pid):
    name = subprocess.run(["ps", "-o", "comm=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    # Visual Studio Code calls itself "Electron" on macOS.
    if name.split("/")[-1].lower() in TERMINALS or re.search(r"/(visual studio code|vscodium|cursor|windsurf)[^/]*\.app/", name.lower()):
        raise RuntimeError(TERMINAL_REFUSAL)

def parents():
    found, pid = set(), os.getpid()
    while pid > 1 and pid not in found:
        found.add(pid)
        pid = int(subprocess.run(["ps", "-o", "ppid=", "-p", str(pid)], capture_output=True, text=True).stdout.strip() or 0)
    return found

def wait_for(check, seconds):
    end = time.time() + seconds
    while True:
        value = check()
        if value or time.time() > end:
            return value
        time.sleep(0.15)

def run(op, a):
    if op == "list":
        return [{"title": t, "process_id": p} for t, p, w in windows()]
    if op == "launch":
        before = {(t, p) for t, p, w in windows()}
        launch(a["command"])
        def new():
            return [t for t, p, w in windows() if (t, p) not in before]
        titles = wait_for(new, a["wait_ms"] / 1000)
        if titles:
            time.sleep(0.4)
            titles = new() or titles
        return {"success": True, "new_titles": titles, "reactivated_title": None if titles else front_title()}
    title, pid, window = find_window(a["title"])
    if op in ("click", "type", "keys"):
        refuse_terminal(pid)
    if op == "read":
        return {"success": True, "title": title, "controls": [
            {"type": role(c), "text": label(c)[:80], "auto_id": ident(c)} for c in controls(window)]}
    if op == "gettext":
        return {"success": True, "text": full_text(resolve(window, a["target"]))}
    if op == "click":
        press(resolve(window, a["target"]), window, pid)
    elif op == "type":
        control = resolve(window, a["target"])
        if not set_text(control, a["text"]):
            bring_to_front(window, pid)
            focus(control)
            time.sleep(0.1)
            type_text(a["text"])
        if a["submit"] and not confirm(control):
            bring_to_front(window, pid)
            focus(control)
            time.sleep(0.1)
            send([], "ENTER")
    elif op == "keys":
        keys = parse_keys(a["keys"])
        bring_to_front(window, pid)
        for modifiers, key in keys:
            send(modifiers, key)
            time.sleep(0.03)
    elif op == "close":
        if a["force"]:
            if pid in parents():
                raise RuntimeError("this is the window this app runs in")
            os.kill(pid, signal.SIGKILL)
            return {"success": True, "mode": "force"}
        close(window, pid)
        return {"success": True, "mode": "graceful"}
    elif op == "area":
        bring_to_front(window, pid)
        time.sleep(0.3)
        return {"success": True, **area(window, pid, title)}
    return {"success": True}

try:
    print(json.dumps(run(OP, ARGS)))
except Exception as e:
    fail(str(e) or type(e).__name__)
`;

const PY_LINUX = String.raw`
import json, os, shlex, shutil, subprocess, sys, time
try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
except Exception:
    print(json.dumps({"success": False, "error": "Desktop control needs the accessibility library of the system. Debian/Ubuntu: sudo apt install python3-gi gir1.2-atspi-2.0 xdotool. Fedora: sudo dnf install python3-gobject at-spi2-core xdotool."}))
    sys.exit(0)

Atspi.init()
Atspi.set_timeout(1500, 3000)
WAYLAND = os.environ.get("XDG_SESSION_TYPE") == "wayland" or (bool(os.environ.get("WAYLAND_DISPLAY")) and not os.environ.get("DISPLAY"))
WINDOW_ROLES = {"frame", "window", "dialog", "alert", "file chooser"}
SHELLS = {"gnome-shell", "plasmashell", "xfdesktop", "mutter-x11-frames"}

def safe(call, default=None):
    try:
        value = call()
        return default if value is None else value
    except Exception:
        return default

def children(c):
    return [x for x in (safe(lambda: c.get_child_at_index(i)) for i in range(min(safe(c.get_child_count, 0), 1000))) if x]

def has_state(c, state):
    return safe(lambda: c.get_state_set().contains(state), False)

def role(c):
    return safe(c.get_role_name, "?")

def name(c):
    return safe(c.get_name, "")

def windows():
    found = []
    for app in children(Atspi.get_desktop(0)):
        if name(app) in SHELLS:
            continue
        for w in children(app):
            if role(w) in WINDOW_ROLES and name(w) and has_state(w, Atspi.StateType.SHOWING):
                found.append((name(w), safe(w.get_process_id, 0), w))
    return found

def front_title():
    return None

def rect(c):
    return safe(lambda: c.get_component_iface().get_extents(Atspi.CoordType.SCREEN))

def visible(c):
    if not has_state(c, Atspi.StateType.SHOWING):
        return False
    r = rect(c)
    return r is None or (r.width > 0 and r.height > 0)

def content(c):
    if not safe(c.get_text_iface):
        return ""
    return safe(lambda: Atspi.Text.get_text(c, 0, Atspi.Text.get_character_count(c)), "").replace("\ufffc", "")

def value(c):
    if not safe(c.get_value_iface):
        return ""
    return str(safe(lambda: Atspi.Value.get_current_value(c), ""))

def full_text(c):
    return content(c) or name(c) or value(c)

def label(c):
    return name(c) or content(c) or value(c)

def ident(c):
    return safe(lambda: c.get_accessible_id(), "") or ""

def actions(c):
    return [safe(lambda: Atspi.Action.get_action_name(c, i), "").lower() for i in range(safe(lambda: Atspi.Action.get_n_actions(c), 0))]

def act(c, wanted):
    for i, action in enumerate(actions(c)):
        if action in wanted:
            return safe(lambda: Atspi.Action.do_action(c, i), False)
    return False

def tool(*command):
    done = subprocess.run(command, capture_output=True, text=True, timeout=10)
    if done.returncode != 0:
        raise RuntimeError((done.stderr or done.stdout).strip() or command[0] + " failed")
    return done.stdout.strip()

def need_x11(what):
    if WAYLAND:
        raise RuntimeError(what + " is not possible in a Wayland session, which forbids it. Use desktop_click or desktop_type on a control, or log in with an X11 (Xorg) session")
    if not shutil.which("xdotool"):
        raise RuntimeError(what + " needs xdotool (sudo apt install xdotool)")

def is_active(window):
    safe(window.clear_cache)
    return has_state(window, Atspi.StateType.ACTIVE)

# Keys go to whatever is in front: nothing is sent until it is this window.
def bring_to_front(window, pid):
    if is_active(window):
        return
    if not WAYLAND and shutil.which("xdotool"):
        for found in safe(lambda: tool("xdotool", "search", "--onlyvisible", "--name", "^" + re.escape(name(window)) + "$"), "").split():
            safe(lambda: tool("xdotool", "windowactivate", "--sync", found))
            if wait_for(lambda: is_active(window), 1):
                return
    safe(lambda: window.get_component_iface().grab_focus())
    if not wait_for(lambda: is_active(window), 1):
        raise RuntimeError("could not bring the window to the front, so nothing was sent")

def focus(c):
    safe(lambda: c.get_component_iface().grab_focus())

def press(c, window, pid):
    # On a field, "activate" means Enter.
    if has_state(c, Atspi.StateType.EDITABLE):
        bring_to_front(window, pid)
        focus(c)
        return
    if act(c, {"click", "press", "activate", "toggle", "jump", "select", "open"}):
        return
    need_x11("Clicking this control")
    bring_to_front(window, pid)
    r = rect(c)
    tool("xdotool", "mousemove", "--sync", str(r.x + r.width // 2), str(r.y + r.height // 2), "click", "1")

def set_text(c, text):
    if not safe(c.get_editable_text_iface):
        return False
    return bool(safe(lambda: Atspi.EditableText.set_text_contents(c, text), False)) and content(c) == text

def confirm(c):
    return act(c, {"activate"})

KEYS = {"ENTER": "Return", "ESC": "Escape", "TAB": "Tab", "SPACE": "space", "BACKSPACE": "BackSpace", "BKSP": "BackSpace", "BS": "BackSpace",
        "DELETE": "Delete", "DEL": "Delete", "UP": "Up", "DOWN": "Down", "LEFT": "Left", "RIGHT": "Right", "HOME": "Home", "END": "End",
        "PGUP": "Prior", "PGDN": "Next", "INSERT": "Insert", "INS": "Insert"}

def send(modifiers, key):
    need_x11("Sending keys")
    if len(key) == 1:
        symbol = "U%04X" % ord(key) if not key.isalnum() or ord(key) > 126 else key
    elif key.upper() in KEYS or re.match(r"^F\d{1,2}$", key.upper()):
        symbol = KEYS.get(key.upper(), key.upper())
    else:
        raise RuntimeError("unknown key {" + key + "}")
    tool("xdotool", "key", "--clearmodifiers", "+".join(modifiers + [symbol]))

def type_text(text):
    need_x11("Typing into this control")
    tool("xdotool", "type", "--clearmodifiers", "--delay", "8", "--", text)

def launch(command):
    environment = {**os.environ, "QT_LINUX_ACCESSIBILITY_ALWAYS_ON": "1"}
    words = [command] if os.path.exists(command) else shlex.split(command)
    if not shutil.which(words[0]) and len(words) == 1 and shutil.which("gtk-launch"):
        tool("gtk-launch", words[0])
        return
    subprocess.Popen(words, env=environment, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)

def close(window, pid):
    for c in controls(window):
        if role(c) in {"push button", "button"} and name(c).lower() in {"close", "fermer"} and act(c, {"click", "press"}):
            return
    bring_to_front(window, pid)
    send(["alt"], "F4")

def area(window, pid, title):
    if WAYLAND:
        return {"whole_screen": True}
    r = rect(window)
    return {"x": r.x, "y": r.y, "width": r.width, "height": r.height}
`;

const PY_MAC = String.raw`
import json, os, shlex, subprocess, sys, time
try:
    import Quartz
    from AppKit import NSWorkspace, NSRunLoop, NSDate
    from ApplicationServices import (
        AXIsProcessTrustedWithOptions, AXUIElementCopyActionNames, AXUIElementCopyAttributeValue, AXUIElementCreateApplication,
        AXUIElementIsAttributeSettable, AXUIElementPerformAction, AXUIElementSetAttributeValue, AXUIElementSetMessagingTimeout,
        AXValueGetValue, kAXErrorCannotComplete, kAXTrustedCheckOptionPrompt, kAXValueCGPointType, kAXValueCGSizeType)
except Exception:
    print(json.dumps({"success": False, "error": "Desktop control needs these Python packages, in backend-node/.venv: pip install pyobjc-framework-Cocoa pyobjc-framework-Quartz pyobjc-framework-ApplicationServices"}))
    sys.exit(0)

# macOS shows its own request the first time.
if not AXIsProcessTrustedWithOptions({kAXTrustedCheckOptionPrompt: True}):
    print(json.dumps({"success": False, "error": "macOS does not allow this yet. The person must turn on the app that started this one (Terminal, for example) in System Settings > Privacy & Security > Accessibility, then restart it. Only they can do this: do not retry"}))
    sys.exit(0)

def get(c, attribute, default=None):
    error, value = AXUIElementCopyAttributeValue(c, attribute, None)
    return default if error or value is None else value

def text_of(value):
    return value if isinstance(value, str) else "" if value is None else str(value)

def children(c):
    return list(get(c, "AXChildren", []))

def role(c):
    return text_of(get(c, "AXRole")).replace("AX", "", 1) or "?"

def frame(c):
    position, size = get(c, "AXPosition"), get(c, "AXSize")
    if position is None or size is None:
        return None
    p = AXValueGetValue(position, kAXValueCGPointType, None)[1]
    s = AXValueGetValue(size, kAXValueCGSizeType, None)[1]
    return p.x, p.y, s.width, s.height

def visible(c):
    f = frame(c)
    return f is None or (f[2] > 0 and f[3] > 0)

def refresh():
    NSRunLoop.currentRunLoop().runUntilDate_(NSDate.dateWithTimeIntervalSinceNow_(0.05))

def windows():
    refresh()
    found = []
    for app in NSWorkspace.sharedWorkspace().runningApplications():
        if app.activationPolicy() != 0:
            continue
        element = AXUIElementCreateApplication(app.processIdentifier())
        AXUIElementSetMessagingTimeout(element, 2.0)
        # Electron apps only describe their windows once asked to.
        AXUIElementSetAttributeValue(element, "AXManualAccessibility", True)
        for w in get(element, "AXWindows", []):
            title = text_of(get(w, "AXTitle")) or text_of(app.localizedName())
            if title and not get(w, "AXMinimized", False):
                found.append((title, int(app.processIdentifier()), w))
    return found

def front_title():
    refresh()
    app = NSWorkspace.sharedWorkspace().frontmostApplication()
    return next((t for t, p, w in windows() if app and p == app.processIdentifier()), None)

def full_text(c):
    return text_of(get(c, "AXValue")) or text_of(get(c, "AXTitle")) or text_of(get(c, "AXDescription"))

def label(c):
    text = text_of(get(c, "AXTitle")) or text_of(get(c, "AXDescription")) or text_of(get(c, "AXValue"))
    # The red, yellow and green buttons have no title, only "close button"...
    return text or (text_of(get(c, "AXRoleDescription")) if role(c) == "Button" else "")

def ident(c):
    return text_of(get(c, "AXIdentifier"))

def act(c, action):
    error, names = AXUIElementCopyActionNames(c, None)
    if error or action not in (names or []):
        return False
    # An app that quits or opens a dialog does not answer in time, although it
    # did receive the action: trying again would do it twice.
    return AXUIElementPerformAction(c, action) in (0, kAXErrorCannotComplete)

# Keys go to whatever is in front: nothing is sent until it is this window.
def bring_to_front(window, pid):
    app = AXUIElementCreateApplication(pid)
    AXUIElementSetAttributeValue(app, "AXFrontmost", True)
    act(window, "AXRaise")
    AXUIElementSetAttributeValue(window, "AXMain", True)
    def in_front():
        return get(app, "AXFrontmost", False) and get(app, "AXFocusedWindow") == window
    if not wait_for(in_front, 2):
        raise RuntimeError("could not bring the window to the front, so nothing was sent")

def focus(c):
    AXUIElementSetAttributeValue(c, "AXFocused", True)

def post(event):
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, event)
    time.sleep(0.01)

def press(c, window, pid):
    if act(c, "AXPress"):
        return
    bring_to_front(window, pid)
    x, y, width, height = frame(c)
    for kind in (Quartz.kCGEventLeftMouseDown, Quartz.kCGEventLeftMouseUp):
        post(Quartz.CGEventCreateMouseEvent(None, kind, (x + width / 2, y + height / 2), Quartz.kCGMouseButtonLeft))

# Some apps accept a value without showing it, so it is read back.
def set_text(c, text):
    error, settable = AXUIElementIsAttributeSettable(c, "AXValue", None)
    if error or not settable or AXUIElementSetAttributeValue(c, "AXValue", text) != 0:
        return False
    return text_of(get(c, "AXValue")) == text

def confirm(c):
    return False

CODES = {"ENTER": 36, "TAB": 48, "SPACE": 49, "BACKSPACE": 51, "BKSP": 51, "BS": 51, "ESC": 53, "DELETE": 117, "DEL": 117, "HOME": 115, "END": 119,
         "PGUP": 116, "PGDN": 121, "LEFT": 123, "RIGHT": 124, "DOWN": 125, "UP": 126, "F1": 122, "F2": 120, "F3": 99, "F4": 118, "F5": 96,
         "F6": 97, "F7": 98, "F8": 100, "F9": 101, "F10": 109, "F11": 103, "F12": 111}
# Shortcuts use Command where the other systems use Ctrl.
FLAGS = {"ctrl": Quartz.kCGEventFlagMaskCommand, "alt": Quartz.kCGEventFlagMaskAlternate, "shift": Quartz.kCGEventFlagMaskShift}

# The same key does not hold the same letter on every keyboard: on a French
# one, the position of "a" on an English one means Command+Q.
def code_of(character):
    for code in range(51):
        event = Quartz.CGEventCreateKeyboardEvent(None, code, True)
        if Quartz.CGEventKeyboardGetUnicodeString(event, 4, None, None)[1] == character:
            return code
    return None

def strike(code, flags=0, text=None):
    for down in (True, False):
        event = Quartz.CGEventCreateKeyboardEvent(None, code, down)
        Quartz.CGEventSetFlags(event, flags)
        if text is not None:
            Quartz.CGEventKeyboardSetUnicodeString(event, len(text.encode("utf-16-le")) // 2, text)
        post(event)

def send(modifiers, key):
    flags = 0
    for modifier in modifiers:
        flags |= FLAGS[modifier]
    if len(key) > 1:
        if key.upper() not in CODES:
            raise RuntimeError("unknown key {" + key + "}")
        strike(CODES[key.upper()], flags)
    elif not modifiers:
        strike(0, 0, key)
    else:
        code = code_of(key.lower())
        if code is None:
            raise RuntimeError("no key for '" + key + "' on this keyboard")
        strike(code, flags)

def type_text(text):
    for character in text:
        if character == "\n":
            strike(36)
        else:
            strike(0, 0, character)

def launch(command):
    is_app = command.endswith(".app") or not os.path.exists(command.split(" ")[0])
    words = ["open", "-a", command] if is_app else shlex.split(command)
    if is_app:
        done = subprocess.run(words, capture_output=True, text=True, timeout=15)
        if done.returncode != 0:
            raise RuntimeError(done.stderr.strip())
    else:
        subprocess.Popen(words, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)

def close(window, pid):
    button = get(window, "AXCloseButton")
    if button is None:
        raise RuntimeError("this window has no close button")
    if not act(button, "AXPress"):
        raise RuntimeError("the close button did not respond")

def area(window, pid, title):
    if not Quartz.CGPreflightScreenCaptureAccess():
        Quartz.CGRequestScreenCaptureAccess()
        raise RuntimeError("macOS does not allow screenshots yet. The person must turn on the app that started this one in System Settings > Privacy & Security > Screen Recording, then restart it")
    f = frame(window)
    for w in Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly, Quartz.kCGNullWindowID):
        b = w["kCGWindowBounds"]
        if w["kCGWindowOwnerPID"] == pid and w["kCGWindowLayer"] == 0 and abs(b["X"] - f[0]) < 2 and abs(b["Y"] - f[1]) < 2 and abs(b["Width"] - f[2]) < 2:
            return {"window_id": int(w["kCGWindowNumber"])}
    raise RuntimeError("the window is not on the screen")
`;

// The accessibility library of Linux belongs to the Python of the system, not
// to a virtual environment.
async function pythonFor(): Promise<string> {
  if (isMac) return pythonCommand();
  return (await fs.access('/usr/bin/python3').then(() => true, () => false)) ? '/usr/bin/python3' : 'python3';
}

export async function runOnUnix(op: string, args: Record<string, unknown>): Promise<DesktopResult> {
  const script =
    `import json\nTERMINAL_REFUSAL = ${pyStr(TERMINAL_REFUSAL)}\nOP = ${pyStr(op)}\nARGS = json.loads(${pyStr(JSON.stringify(args))})\n` + (isMac ? PY_MAC : PY_LINUX) + PY_SHARED;
  const file = path.join(os.tmpdir(), `_desktop_${op}_${Date.now()}_${Math.random().toString(36).slice(2)}.py`);
  await fs.writeFile(file, script, { encoding: 'utf8', mode: 0o600 });
  try {
    const { stdout } = await execFileAsync(await pythonFor(), [file], { timeout: 45_000, maxBuffer: 10 * 1024 * 1024 });
    const data: unknown = JSON.parse(stdout.trim().split('\n').pop() ?? '');
    return { ok: true, data };
  } catch (e) {
    const { stderr } = e as { stderr?: string };
    return { ok: false, error: stderr?.trim() || (e instanceof Error ? e.message : String(e)) };
  } finally {
    await fs.unlink(file).catch(() => {});
  }
}

export async function captureOnUnix(title: string, outPath: string): Promise<DesktopResult> {
  const found = await runOnUnix('area', { title });
  if (!found.ok) return found;
  const area = found.data as {
    success: boolean; window_id?: number; whole_screen?: boolean; x: number; y: number; width: number; height: number;
  };
  if (!area.success) return found;
  if (area.window_id) {
    await execFileAsync('screencapture', ['-x', '-o', `-l${area.window_id}`, outPath], { timeout: 15_000 });
    return found;
  }
  const problem = await screenshotOnUnix(outPath);
  if (problem) return { ok: false, error: problem };
  if (!area.whole_screen) {
    const { default: sharp } = await import('sharp');
    const screen = sharp(await fs.readFile(outPath));
    const { width = 0, height = 0 } = await screen.metadata();
    const left = Math.max(0, area.x);
    const top = Math.max(0, area.y);
    const crop = { left, top, width: Math.min(area.x + area.width, width) - left, height: Math.min(area.y + area.height, height) - top };
    await fs.writeFile(outPath, await screen.extract(crop).png().toBuffer());
  }
  return found;
}
