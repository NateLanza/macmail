import { expect, test } from 'vitest';
import { shortcutText } from './commands.ts';

test('a shortcut is written the way the system writes it', () => {
  expect(shortcutText('check', true)).toBe('⇧⌘N');
  expect(shortcutText('check', false)).toBe('Ctrl+Shift+N');
  // The Control and Option keys come first, whatever the order in the list.
  expect(shortcutText('archive', true)).toBe('⌃⌘A');
  expect(shortcutText('search', true)).toBe('⌥⌘F');
  expect(shortcutText('delete-forever', true)).toBe('');
});
