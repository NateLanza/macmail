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
