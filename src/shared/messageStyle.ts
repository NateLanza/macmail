import type { MessageKind } from './bridge.ts';

const styles: Record<MessageKind, string> = {
  html: `
    html { background: white; color: black }
    html, body { color-scheme: only light !important }
    [data-remote-picture] { outline: 1px dashed #999; outline-offset: -1px }
    img[data-remote-picture] { min-width: 12px; min-height: 12px }`,
  text: ':root { color-scheme: light dark }',
};

/**
 * What stands before each message. A link asks for a new window, which the main process refuses
 * and opens in the browser. A second `base` in the message changes nothing.
 */
export const messageBeginning = (kind: MessageKind) =>
  `<!doctype html><meta charset="utf-8"><base target="_blank"><style>${messageStyle(kind)}</style>`;

/**
 * Also for the frame in which the window measures a message. A message is as high as what is in
 * it, and not as the frame, or its height would depend on itself.
 */
export const messageStyle = (kind: MessageKind) => `
    body { margin: 16px; font: 14px / 1.5 system-ui, sans-serif; overflow-wrap: anywhere }
    html, body { height: auto !important; min-height: 0 !important }${styles[kind]}`;
