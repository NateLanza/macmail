import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Bridge } from '../shared/bridge.ts';
import { MainWindow } from './MainWindow.tsx';
import { createMailWindow } from './mailWindow.ts';
import { createOutboxWindow } from './outboxWindow.ts';
import { followAccentColor, rootOf } from './page.ts';

const { macmail } = window as unknown as { macmail: Bridge };

followAccentColor(macmail.accentColor);
const mail = createMailWindow(macmail, localStorage);
const darkness = matchMedia('(prefers-color-scheme: dark)');
mail.setDark(darkness.matches);
darkness.addEventListener('change', ({ matches }) => mail.setDark(matches));
const outbox = createOutboxWindow(macmail, mail);
createRoot(rootOf(document)).render(createElement(MainWindow, { mail, outbox }));
