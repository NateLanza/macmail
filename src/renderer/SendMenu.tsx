import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import { laterChoices, laterNote, laterWords } from './sendLater.ts';
import type { WritingWindow } from './writingWindow.ts';

/** Beside Send: the times at which the message can go. */
export function SendMenu({ writing }: { writing: WritingWindow }) {
  /** When it was opened. The times that it offers are those of then. */
  const [openedAt, setOpenedAt] = useState<number>();
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const note = useId();
  const isOpen = openedAt !== undefined;
  useEffect(() => {
    if (isOpen) menu.current?.querySelector('button')?.focus();
  }, [isOpen]);

  const close = () => setOpenedAt(undefined);
  const choose = (work: () => void) => () => {
    button.current?.focus();
    close();
    work();
  };

  function onKeyDown(event: KeyboardEvent): void {
    const items = [...(menu.current?.querySelectorAll('button') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') items[(at + 1) % items.length]?.focus();
    else if (event.key === 'ArrowUp') items.at(at <= 0 ? -1 : at - 1)?.focus();
    else if (event.key === 'Escape') choose(() => {})();
    else return;
    event.preventDefault();
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only notices that the keyboard has gone elsewhere.
    <span
      className="send-times"
      onBlur={({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget)) close();
      }}
    >
      <button
        ref={button}
        type="button"
        className="send"
        aria-label="Send Later"
        title="Send Later"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setOpenedAt(isOpen ? undefined : Date.now())}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown') return;
          event.preventDefault();
          setOpenedAt(Date.now());
        }}
      >
        <Icon name="chevron" />
      </button>
      {isOpen && (
        <div
          ref={menu}
          className="menu"
          role="menu"
          aria-label="Send Later"
          aria-describedby={note}
          tabIndex={-1}
          onKeyDown={onKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={choose(() => writing.carryOut('send'))}
          >
            Send Now
          </button>
          {laterChoices(openedAt).map(({ label, at }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={choose(() => writing.sendAt(at))}
            >
              {label}
              <span className="when">{laterWords(at, openedAt)}</span>
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={choose(() => writing.carryOut('send-later'))}
          >
            Other…
          </button>
          <p id={note}>{laterNote}</p>
        </div>
      )}
    </span>
  );
}
