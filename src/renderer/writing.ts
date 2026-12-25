import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { WritingBridge } from '../shared/writing.ts';
import { followAccentColor, rootOf } from './page.ts';
import { WritingWindow } from './WritingWindow.tsx';
import { createWritingWindow } from './writingWindow.ts';

const { macmail } = window as unknown as { macmail: WritingBridge };

followAccentColor(macmail.writingAccent);
const writing = createWritingWindow(macmail);
// The main process can ask for the draft to be saved at any time.
writing.listen();
createRoot(rootOf(document)).render(createElement(WritingWindow, { writing }));
