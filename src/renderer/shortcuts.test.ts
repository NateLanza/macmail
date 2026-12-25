import { expect, test } from 'vitest';
import { isShortcut } from './shortcuts.ts';

const pressed = (key: string, code: string, ...held: string[]) => ({
  key,
  code,
  altKey: held.includes('alt'),
  ctrlKey: held.includes('ctrl'),
  metaKey: held.includes('meta'),
  shiftKey: held.includes('shift'),
});

test('a shortcut needs exactly its keys', () => {
  const bold = 'CmdOrCtrl+B';
  expect(isShortcut(pressed('b', 'KeyB', 'meta'), bold, true)).toBe(true);
  expect(isShortcut(pressed('b', 'KeyB', 'ctrl'), bold, false)).toBe(true);
  // On a Mac, Control and a letter move the cursor.
  expect(isShortcut(pressed('b', 'KeyB', 'ctrl'), bold, true)).toBe(false);
  expect(isShortcut(pressed('b', 'KeyB', 'meta', 'shift'), bold, true)).toBe(false);
  expect(isShortcut(pressed('b', 'KeyB', 'meta', 'alt'), bold, true)).toBe(false);
  expect(isShortcut(pressed('b', 'KeyB'), bold, true)).toBe(false);
  expect(isShortcut(pressed('n', 'KeyN', 'meta'), bold, true)).toBe(false);
});

test('it counts too where Shift or Option make another sign, and on other keyboards', () => {
  const both = ['meta', 'shift'];
  expect(isShortcut(pressed('*', 'Digit8', ...both), 'CmdOrCtrl+Shift+8', true)).toBe(true);
  expect(isShortcut(pressed('{', 'BracketLeft', ...both), 'CmdOrCtrl+Shift+[', true)).toBe(true);
  expect(isShortcut(pressed('[', 'BracketLeft', 'meta'), 'CmdOrCtrl+Shift+[', true)).toBe(false);
  const paste = 'Alt+CmdOrCtrl+Shift+V';
  expect(isShortcut(pressed('◊', 'KeyV', 'meta', 'shift', 'alt'), paste, true)).toBe(true);
  // On a French keyboard, A is where Q is on others.
  expect(isShortcut(pressed('a', 'KeyQ', ...both), 'CmdOrCtrl+Shift+A', true)).toBe(true);
  expect(isShortcut(pressed('q', 'KeyA', ...both), 'CmdOrCtrl+Shift+A', true)).toBe(false);
});
