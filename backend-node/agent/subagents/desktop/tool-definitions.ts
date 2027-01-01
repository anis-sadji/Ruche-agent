import { isMac, isWindows } from '../../platform';

const COMMAND_EXAMPLES = isWindows
  ? 'e.g. "notepad.exe", "calc.exe", or a full path to an .exe/.lnk.'
  : isMac
    ? 'The application name, e.g. "TextEdit", "Calculator", or a full path to an .app.'
    : 'The program name, e.g. "gedit", "gnome-calculator", or a full path to a program.';

export const DESKTOP_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'desktop_launch_app',
      description: 'Launches an application (not already open) so it can then be controlled with the other desktop_* tools. Use this first if the target app is not already running.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: COMMAND_EXAMPLES },
          wait_ms: { type: 'number', description: 'How long to wait for its window to appear before reporting back. Defaults to 2000ms, capped at 15000ms.' }
        },
        required: ['command']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'desktop_close_app',
      description:
        'Closes a window (like clicking its X or Alt+F4). Graceful by default -- an app with unsaved changes may ' +
        'show a confirmation dialog instead of actually closing (read the window again to check). Pass force: ' +
        'true to kill the process outright instead (any unsaved changes are lost, no confirmation dialog) -- only ' +
        'do that if asked to, or if a graceful close is stuck.',
      parameters: { type: 'object', properties: { title: { type: 'string' }, force: { type: 'boolean' } }, required: ['title'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'desktop_list_windows',
      description: 'Lists every visible top-level window currently open on the desktop (title + process id). Use this to find the exact title to pass to the other desktop_* tools.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'desktop_read_window',
      description:
        'Connects to a window (by a title match -- can be partial) and returns every visible control in it ' +
        '(button, text field, label...), each tagged [ref_N] and, when available, its stable auto_id. Use a ' +
        'returned auto_id with desktop_click/desktop_type/desktop_get_text when present (durable across calls); ' +
        'otherwise use the ref_N (only valid until the window changes -- re-read after any action that might ' +
        'change it).',
      parameters: { type: 'object', properties: { title: { type: 'string', description: 'Window title, or a distinctive part of it.' } }, required: ['title'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'desktop_click',
      description: 'Clicks a control in a window.',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' }, target: { type: 'string', description: 'A ref_N or an auto_id from desktop_read_window.' } },
        required: ['title', 'target']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'desktop_type',
      description: 'Types text into a control (a text field, typically).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          target: { type: 'string', description: 'A ref_N or an auto_id from desktop_read_window.' },
          text: { type: 'string' },
          submit: { type: 'boolean', description: 'Send Enter right after typing. Defaults to false.' }
        },
        required: ['title', 'target', 'text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'desktop_get_text',
      description: "Reads a control's current visible text/value.",
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' }, target: { type: 'string', description: 'A ref_N or an auto_id from desktop_read_window.' } },
        required: ['title', 'target']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'desktop_send_keys',
      description:
        'Sends a raw key sequence to the whole window (keyboard shortcuts, Enter, Tab...). Uses pywinauto/' +
        'SendKeys syntax, NOT literal text -- named keys go in braces ("{ENTER}", "{TAB}", "{ESC}", "{F4}"), ' +
        (isMac
          ? '"^" prefixes Command ("^s" = Command+S), "%" prefixes Option, "+" prefixes Shift. The characters '
          : '"^" prefixes Ctrl ("^s" = Ctrl+S), "%" prefixes Alt ("%{F4}" = Alt+F4), "+" prefixes Shift. The characters ') +
        '+^%~(){} are ALL special in this syntax -- to send one of them literally (e.g. typing a real "+"), wrap ' +
        'it in braces: "{+}". For a normal text field, prefer desktop_type instead, which does not have this ' +
        'escaping requirement.',
      parameters: { type: 'object', properties: { title: { type: 'string' }, keys: { type: 'string' } }, required: ['title', 'keys'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'desktop_screenshot',
      description: 'Captures a screenshot of one window (not the whole screen) and saves it to disk. Returns the real file path.',
      parameters: { type: 'object', properties: { title: { type: 'string' }, path: { type: 'string' } }, required: ['title'] }
    }
  }
];
