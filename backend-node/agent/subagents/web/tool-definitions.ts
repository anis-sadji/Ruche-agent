export const WEB_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'web_navigate',
      description:
        'Navigates the (invisible/headless) browser to a URL, creating the browser session on first use. ' +
        'Returns the page title, its URL, and a list of every visible interactive element on the page, each ' +
        'tagged with a stable [ref_N] handle -- use those refs with web_click/web_fill/web_download_file/' +
        'web_upload_file instead of guessing a raw CSS selector. Refs are only valid until the next navigation ' +
        'or web_read_page call (the page may have changed).',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Full URL to open, e.g. "https://example.com". A missing scheme defaults to https://.' }
        },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_read_page',
      description:
        'Re-scans the CURRENT page (no navigation) and returns its title, URL, the list of open tabs, and a fresh ' +
        '[ref_N]-tagged list of every visible interactive element. Call this after a click/JS action that changed ' +
        'the page content without a full navigation, or whenever the previous ref list might be stale, before ' +
        'clicking/filling anything else.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_click',
      description: 'Clicks an element. Prefer a [ref_N] value returned by web_navigate/web_read_page; a raw CSS selector also works.',
      parameters: {
        type: 'object',
        properties: { ref: { type: 'string', description: 'A ref_N handle, or a raw CSS selector.' } },
        required: ['ref']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_fill',
      description: 'Types text into an input/textarea, replacing its current content. Prefer a [ref_N] handle; a raw CSS selector also works.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'A ref_N handle, or a raw CSS selector.' },
          text: { type: 'string' },
          submit: { type: 'boolean', description: 'If true, presses Enter in the field right after filling it (e.g. to submit a search box).' }
        },
        required: ['ref', 'text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_press_key',
      description: 'Sends one keyboard key to the page (e.g. "Enter", "Escape", "Tab", "ArrowDown", "PageDown").',
      parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_scroll',
      description: 'Scrolls the current page.',
      parameters: {
        type: 'object',
        properties: {
          direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Defaults to "down".' },
          amount: { type: 'number', description: 'Pixels to scroll. Defaults to 800.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_screenshot',
      description: 'Captures a PNG screenshot of the current page and saves it to disk. Returns the real file path.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Optional filename/path. A sensible name is auto-generated if omitted.' },
          full_page: { type: 'boolean', description: 'Capture the full scrollable page instead of just the visible viewport. Defaults to false.' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_get_text',
      description: 'Returns the visible text content of the current page (truncated if very long). Use this to actually read what a page says.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_execute_js',
      description:
        'Executes arbitrary JavaScript in the page context and returns its result (JSON-serialized). Power-user ' +
        'escape hatch for anything not covered by the other web_* tools -- reading a value off `window`, ' +
        'dispatching a custom event, computing something from the DOM, etc.',
      parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_wait',
      description: 'Pauses before the next action (e.g. to let a page finish loading dynamic content). Capped at 15000ms.',
      parameters: { type: 'object', properties: { ms: { type: 'number' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_navigate_history',
      description: 'Goes back, forward, or reloads the current tab.',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['back', 'forward', 'reload'] } },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_new_tab',
      description: 'Opens a new browser tab and makes it the active one, optionally navigating it to a URL right away.',
      parameters: { type: 'object', properties: { url: { type: 'string' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_switch_tab',
      description: 'Makes an already-open tab the active one (subsequent tools act on it). See the tab list returned by web_read_page.',
      parameters: { type: 'object', properties: { index: { type: 'number' } }, required: ['index'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_close_tab',
      description: 'Closes a browser tab (defaults to the current active tab). Refused if it is the last remaining tab -- use close_browser_session instead.',
      parameters: { type: 'object', properties: { index: { type: 'number', description: 'Defaults to the active tab.' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_download_file',
      description: 'Clicks a download-triggering link/button (a [ref_N] handle) and saves the resulting downloaded file to disk. Returns the real file path.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'The ref_N (or CSS selector) of the link/button that triggers the download.' },
          path: { type: 'string', description: 'Optional filename/path. The download\'s own suggested filename is used if omitted.' }
        },
        required: ['ref']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_upload_file',
      description: 'Attaches a local file to a file-input element on the page.',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: 'The ref_N (or CSS selector) of the file input.' },
          file_path: { type: 'string', description: 'Absolute path to the local file to upload.' }
        },
        required: ['ref', 'file_path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_export_pdf',
      description: 'Exports the current page to a PDF file (print-to-PDF, with backgrounds). Returns the real file path.',
      parameters: { type: 'object', properties: { path: { type: 'string' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'close_browser_session',
      description:
        'Explicitly closes the browser and every open tab, freeing resources. Not required at the end of a task ' +
        '(the session is closed automatically when this agent finishes) -- only useful mid-task if you are fully ' +
        'done with the browser and about to do something else long-running.',
      parameters: { type: 'object', properties: {} }
    }
  }
];
