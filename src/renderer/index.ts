import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Bridge } from '../shared/bridge.ts';
import { MainWindow } from './MainWindow.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('The page has no #root');
const { macmail } = window as unknown as { macmail: Bridge };
createRoot(root).render(createElement(MainWindow, { macmail }));
