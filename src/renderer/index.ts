import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Bridge } from '../shared/bridge.ts';
import { MainWindow } from './MainWindow.tsx';
import { isMac } from './MessageList.tsx';
import { createMailWindow } from './mailWindow.ts';

const root = document.getElementById('root');
if (!root) throw new Error('The page has no #root');
const { macmail } = window as unknown as { macmail: Bridge };

// The page's style cannot ask for the system's accent color: Chromium keeps it to itself.
const { classList, style } = document.documentElement;
async function readAccentColor(): Promise<void> {
  const color = await macmail.accentColor().catch(() => '');
  if (color) style.setProperty('--system-accent', color);
}
classList.toggle('is-mac', isMac);
void readAccentColor();
// It is changed in the System Settings, and then the user comes back.
addEventListener('focus', () => void readAccentColor());

createRoot(root).render(
  createElement(MainWindow, { mail: createMailWindow(macmail, localStorage) }),
);
