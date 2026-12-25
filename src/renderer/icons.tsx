import type { ReactNode } from 'react';

/** Simple line drawings of our own, 20 by 20. Apple's symbols may not be copied into an app. */
const drawings = {
  inbox: (
    <>
      <path d="M3 11.5 5.2 4.5h9.6L17 11.5v4H3z" />
      <path d="M3 11.5h4l1 2h4l1-2h4" />
    </>
  ),
  flagged: <path d="M5 17.5v-14c3-1.6 6 1.6 10 0v8c-4 1.6-7-1.6-10 0" />,
  drafts: (
    <>
      <path d="M11 3H5v14h10V9" />
      <path d="m9 11 .4-2.4L15.3 2.7l2 2L11.4 10.6z" />
    </>
  ),
  sent: <path d="M17 3 2.5 9l5.5 2.5L11 17zM17 3 8 11.5" />,
  outbox: (
    <>
      <path d="M3 11.5h4l1 2h4l1-2h4v4.5H3z" />
      <path d="M10 10V3M7.2 5.6 10 2.8l2.8 2.8" />
    </>
  ),
  archive: (
    <>
      <path d="M2.5 4h15v3.5h-15z" />
      <path d="M4 7.5V16h12V7.5M8 10.5h4" />
    </>
  ),
  all: (
    <>
      <path d="M3 9h14v7.5H3z" />
      <path d="M4.5 6.3h11M6 3.5h8" />
    </>
  ),
  junk: (
    <>
      <path d="M7 2.8h6L17.2 7v6L13 17.2H7L2.8 13V7z" />
      <path d="M7.5 7.5l5 5M12.5 7.5l-5 5" />
    </>
  ),
  trash: (
    <>
      <path d="M3.5 5.5h13M8 5.5v-2h4v2M5 5.5l.8 11.5h8.4L15 5.5" />
      <path d="M8.3 8.5l.3 5.5M11.7 8.5l-.3 5.5" />
    </>
  ),
  folder: <path d="M2.5 15.5v-11H8L9.5 6.5h8v9z" />,
  move: (
    <>
      <path d="M2.5 15.5v-11H8L9.5 6.5h8v9z" />
      <path d="M7 11h6M10.8 8.8 13 11l-2.2 2.2" />
    </>
  ),
  unread: (
    <>
      <path d="M2.5 5h15v10.5h-15z" />
      <path d="m2.5 5.5 7.5 6 7.5-6" />
    </>
  ),
  read: (
    <>
      <path d="M2.5 8 10 3l7.5 5v8.5h-15z" />
      <path d="M2.5 8.5 10 13l7.5-4.5" />
    </>
  ),
  write: (
    <>
      <path d="M10.5 4H3.5v12.5H16V9.5" />
      <path d="m8.3 11.8.4-2.4 6.6-6.6 2 2-6.6 6.6z" />
    </>
  ),
  reply: <path d="M8 4 2.8 9 8 14v-3c4.5 0 7 1 9.2 5C17 10.5 13.5 7.2 8 7z" />,
  replyAll: (
    <>
      <path d="M10.5 4 5.8 9l4.7 5v-3c3.5 0 5.5 1 7.2 5-.2-5.5-2.7-8.8-7.2-9z" />
      <path d="M6.5 5 2.5 9l4 4" />
    </>
  ),
  forward: <path d="M12 4l5.2 5L12 14v-3c-4.5 0-7 1-9.2 5C3 10.5 6.5 7.2 12 7z" />,
  send: <path d="M17 3 2.5 9l5.5 2.5L11 17zM17 3 8 11.5" />,
  bold: <path d="M6 3.5h4.8a3.2 3.2 0 0 1 0 6.4H6zM6 9.9h5.6a3.4 3.4 0 0 1 0 6.6H6z" />,
  italic: <path d="M8.5 3.5h6M5.5 16.5h6M11.7 3.5l-3.4 13" />,
  underline: <path d="M5.5 3v6a4.5 4.5 0 0 0 9 0V3M4.5 17h11" />,
  strikethrough: (
    <path d="M14 6c-.4-1.7-1.9-2.7-4-2.7-2.4 0-4.1 1.2-4.1 3.1 0 1.6 1.2 2.5 3 3.1M6 13.6c.4 1.9 2 3.1 4.2 3.1 2.4 0 4.2-1.3 4.2-3.3 0-1-.4-1.8-1-2.4M3 10h14" />
  ),
  color: <path d="M5.5 13.5 10 3l4.5 10.5M7 10h6" />,
  highlight: <path d="m6 11 6-7.5 4 3.2-6 7.5zM6 11l-1.5 3 3 1.7 2.5-1.5" />,
  alignLeft: <path d="M3 4.5h14M3 8.2h8.5M3 11.8h14M3 15.5h8.5" />,
  alignCenter: <path d="M3 4.5h14M5.8 8.2h8.4M3 11.8h14M5.8 15.5h8.4" />,
  alignRight: <path d="M3 4.5h14M8.5 8.2H17M3 11.8h14M8.5 15.5H17" />,
  bulleted: <path d="M8 5h9M8 10h9M8 15h9M3.8 5h.4M3.8 10h.4M3.8 15h.4" />,
  numbered: (
    <path d="M8.5 5H17M8.5 10H17M8.5 15H17M3 4l1.4-1v4.2M3 11.4c0-1.6 2.6-1.6 2.6-.1 0 .9-1.6 1.7-2.6 3.3h2.8" />
  ),
  indent: <path d="M3 4h14M9.5 8h7.5M9.5 12h7.5M3 16h14M3 7.7 5.8 10 3 12.3" />,
  outdent: <path d="M3 4h14M9.5 8h7.5M9.5 12h7.5M3 16h14M5.8 7.7 3 10l2.8 2.3" />,
  quote: <path d="M4 3.5v13M8 5.5h9M8 10h9M8 14.5h6" />,
  link: (
    <>
      <path d="M8.7 11.3a3 3 0 0 0 4.2 0l3-3A3 3 0 0 0 11.7 4l-1.2 1.2" />
      <path d="M11.3 8.7a3 3 0 0 0-4.2 0l-3 3A3 3 0 0 0 8.3 16l1.2-1.2" />
    </>
  ),
  picture: (
    <>
      <path d="M3 4h14v12H3z" />
      <path d="m3 13.5 4-4 3.5 3.5 2.5-2.5 4 4M13 7.300v.2" />
    </>
  ),
  clear: <path d="M4 4h11M9.5 4 7.5 13M4 16.500h5M12.5 12l4 4M16.5 12l-4 4" />,
  undo: <path d="M6.5 4 3 7.5 6.5 11M3 7.500h8.500a4.5 4.5 0 0 1 0 9H8" />,
  redo: <path d="M13.5 4 17 7.5 13.5 11M17 7.500H8.500a4.5 4.5 0 0 0 0 9H12" />,
  answered: <path d="M8 4.5 3.5 9 8 13.5V11c4 0 6.5 1 8.5 4.5C16 10.5 13 7.2 8 7z" />,
  attachment: (
    <path d="m15.5 9.5-5.7 5.7a3.2 3.2 0 0 1-4.6-4.6l6.2-6.2a2.2 2.2 0 0 1 3.1 3.1l-6 6a1.1 1.1 0 0 1-1.6-1.6l5.3-5.3" />
  ),
  search: (
    <>
      <circle cx="8.5" cy="8.5" r="5" />
      <path d="m12.2 12.2 4.8 4.8" />
    </>
  ),
  check: (
    <>
      <path d="M16.5 10a6.5 6.5 0 1 1-2-4.7" />
      <path d="M14.8 2.5v3.3h-3.3" />
    </>
  ),
  hourglass: <path d="M5 3h10M5 17h10M6.5 3c0 5 7 9 7 14M13.5 3c0 5-7 9-7 14" />,
  more: <path d="M5 10h.2M10 10h.2M15 10h.2" strokeWidth="2.4" />,
  chevron: <path d="m7.5 5 5 5-5 5" />,
  close: <path d="m5.5 5.5 9 9M14.5 5.5l-9 9" />,
  warning: (
    <>
      <path d="M10 3 2.5 16.5h15z" />
      <path d="M10 8v4M10 14.3v.2" />
    </>
  ),
  offline: (
    <>
      <path d="M6 15.5a3.5 3.5 0 0 1-.3-7A4.8 4.8 0 0 1 15 9.3a3.2 3.2 0 0 1 .3 6.2z" />
      <path d="m4 3.5 12.5 14" />
    </>
  ),
  paused: <path d="M7.5 5v10M12.5 5v10" />,
} as const;

export type IconName = keyof typeof drawings;

/** `label` is for a drawing that says something no text beside it says. */
export function Icon({ name, label }: { name: IconName; label?: string }): ReactNode {
  const className = `icon icon-${name}`;
  if (!label) {
    return (
      <svg className={className} viewBox="0 0 20 20" aria-hidden>
        {drawings[name]}
      </svg>
    );
  }
  return (
    <svg className={className} viewBox="0 0 20 20" role="img" aria-label={label}>
      {drawings[name]}
    </svg>
  );
}
