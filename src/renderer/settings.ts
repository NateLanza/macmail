import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { SettingsBridge } from '../shared/bridge.ts';
import { followAccentColor, rootOf } from './page.ts';
import { SettingsWindow } from './SettingsWindow.tsx';
import { createSettingsWindow } from './settingsWindow.ts';

const { macmail } = window as unknown as { macmail: SettingsBridge };

followAccentColor(macmail.accent);
// It listens from now on, because the main process speaks as soon as the page has loaded.
const settings = createSettingsWindow(macmail);
createRoot(rootOf(document)).render(createElement(SettingsWindow, { settings }));
