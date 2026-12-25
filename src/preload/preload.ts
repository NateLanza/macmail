import { contextBridge, ipcRenderer } from 'electron';
import {
  type Bridge,
  type CallAnswer,
  callPrefix,
  eventChannels,
  type LinkTarget,
  mailCallNames,
  type OutboxCalls,
  outboxCallNames,
  pages,
  type SelfTestCalls,
  type SettingsBridge,
  selfTestCallNames,
  settingsCallNames,
  writingCallNames,
} from '../shared/bridge.ts';
import type { WritingBridge } from '../shared/writing.ts';

function callers(names: readonly string[]): unknown {
  return Object.fromEntries(
    names.map((name) => [
      name,
      async (...values: unknown[]) => {
        const answer: CallAnswer = await ipcRenderer.invoke(callPrefix + name, ...values);
        if (answer.ok) return answer.result;
        // A plain object, because an Error that goes to the page from here keeps only its message.
        return Promise.reject(answer.failure);
      },
    ]),
  );
}

function listen<T>(channel: string): (listener: (value: T) => void) => () => void {
  return (listener) => {
    // The page gets the value alone, and nothing of Electron's event.
    const pass = (_: unknown, value: T) => listener(value);
    ipcRenderer.on(channel, pass);
    return () => ipcRenderer.off(channel, pass);
  };
}

/**
 * Chromium says when the mouse comes to a link or leaves it inside the message. It says nothing when
 * the mouse goes straight from a link to the page around the message, or comes back from there. So
 * while there is a link, the main process also says where the mouse is, and the address shows only
 * when that is in the message.
 */
const listenToLinks: Bridge['onLinkTarget'] = (listener) => {
  let link = '';
  return listen<LinkTarget>(eventChannels.onLinkTarget)((target) => {
    if (typeof target === 'string') link = target;
    const isOutside =
      typeof target !== 'string' &&
      !(document.elementFromPoint(target.x, target.y) instanceof HTMLIFrameElement);
    listener(isOutside ? '' : link);
  });
};

if (location.pathname === `/${pages.main}`) {
  contextBridge.exposeInMainWorld('macmail', {
    ...(callers(mailCallNames) as Pick<Bridge, (typeof mailCallNames)[number]>),
    onMailEvent: listen(eventChannels.onMailEvent),
    onCommand: listen(eventChannels.onCommand),
    onLinkTarget: listenToLinks,
    onReadingSettings: listen(eventChannels.onReadingSettings),
    onNewMailChosen: listen(eventChannels.onNewMailChosen),
    ...(callers(outboxCallNames) as OutboxCalls),
    onOutboxEvent: listen(eventChannels.onOutboxEvent),
  } satisfies Bridge);
} else if (location.pathname === `/${pages.selfTest}`) {
  contextBridge.exposeInMainWorld('macmail', callers(selfTestCallNames) as SelfTestCalls);
} else if (location.pathname === `/${pages.settings}`) {
  contextBridge.exposeInMainWorld('macmail', {
    ...(callers(settingsCallNames) as Pick<SettingsBridge, (typeof settingsCallNames)[number]>),
    onSettingsEvent: listen(eventChannels.onSettingsEvent),
    onCheckLine: listen(eventChannels.onCheckLine),
  } satisfies SettingsBridge);
} else if (location.pathname === `/${pages.writing}`) {
  contextBridge.exposeInMainWorld('macmail', {
    ...(callers(writingCallNames) as Pick<WritingBridge, (typeof writingCallNames)[number]>),
    onWritingEvent: listen(eventChannels.onWritingEvent),
  } satisfies WritingBridge);
}
