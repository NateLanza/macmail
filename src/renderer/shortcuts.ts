/** Where a sign is on the keyboard. With Shift or Option held, a key gives another sign. */
const places: Record<string, string> = {
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  "'": 'Quote',
};

type Pressed = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

/** Whether these keys are a shortcut in Electron's form, such as `CmdOrCtrl+Shift+A`. */
export function isShortcut(event: Pressed, shortcut: string, isMac: boolean): boolean {
  const parts = shortcut.split('+');
  const key = parts.pop() ?? '';
  const [held, other] = isMac ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey];
  if (!held || other) return false;
  if (event.shiftKey !== parts.includes('Shift') || event.altKey !== parts.includes('Alt')) {
    return false;
  }
  if (/^\d$/.test(key)) return event.code === `Digit${key}`;
  if (/^[A-Z]$/.test(key)) {
    const isLetter = /^[a-z]$/i.test(event.key);
    return isLetter ? event.key.toUpperCase() === key : event.code === `Key${key}`;
  }
  return event.key === key || event.code === places[key];
}
