import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Bridge } from '../shared/bridge.ts';
import { MainWindow } from './MainWindow.tsx';
import { createMailWindow } from './mailWindow.ts';
import { followAccentColor, rootOf } from './page.ts';

const { macmail } = window as unknown as { macmail: Bridge };

followAccentColor(macmail.accentColor);
createRoot(rootOf(document)).render(
  createElement(MainWindow, { mail: createMailWindow(macmail, localStorage) }),
);
