// Keys go to the window in front, which is checked before they are sent. A
// shortcut that changes this window halfway (Windows key, Alt+Tab, Spotlight...)
// would let the next keys reach a terminal.

type Stroke = { held: string; key: string };

// The syntax of desktop_send_keys: "^s", "%{F4}", "{TAB 3}", "^(ac)", "{+}".
function strokes(text: string): Stroke[] {
  const found: Stroke[] = [];
  let held = '';
  let group = '';
  for (let i = 0; i < text.length; i++) {
    let key = text[i];
    if ('^%+'.includes(key)) {
      held += key;
      continue;
    }
    if (key === '(') {
      group = held;
      held = '';
      continue;
    }
    if (key === ')') {
      group = held = '';
      continue;
    }
    if (key === '{') {
      const end = text.indexOf('}', i + 2);
      if (end < 0) break;
      key = text.slice(i + 1, end);
      i = end;
    } else if (key === '~') key = 'ENTER';
    found.push({ held: group + held, key: key.toUpperCase().replace(/^VK_/, '').replace(/^(.+) \d+$/, '$1').replace(/^ESCAPE$/, 'ESC').replace(/^ $/, 'SPACE') });
    held = '';
  }
  return found;
}

export function leavesTheWindow(text: string, platform: NodeJS.Platform = process.platform): boolean {
  const all = strokes(text);
  return all.some(({ held, key }, i) => {
    const [ctrl, alt] = [held.includes('^'), held.includes('%')];
    if (/^.{2,}$/.test(key) && /WIN|CMD|COMMAND|SUPER|META|APPS|^LAUNCH|\s(?:DOWN|UP)$/.test(key)) return true;
    if (key === 'ESC' && (ctrl || alt)) return true;
    if (key === 'TAB' && alt) return true;
    if (platform === 'darwin' && ctrl && (key === 'TAB' || key === 'SPACE')) return true;
    if (platform === 'linux' && ((alt && key === 'F2') || (ctrl && alt && key === 'T'))) return true;
    // Closes the window: the next keys would go to the one behind.
    const closes = (alt && key === 'F4') || (platform === 'darwin' && ctrl && /^[QWHM]$/.test(key));
    return closes && i < all.length - 1;
  });
}
