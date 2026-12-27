import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ConversationMessage } from '../shared/lists.ts';
import { Icon } from './icons.tsx';
import { OpenedMessage } from './MessagePane.tsx';
import { type MailWindow, paneMenuState, type Thread } from './mailWindow.ts';
import type { OutboxWindow } from './outboxWindow.ts';
import { fullDate, listDate, messages, nameOf, number, subjectOf } from './words.ts';

/** How many messages of a long conversation are drawn at first, and with each press more. */
const drawnAtOnce = 100;

interface ConversationProps {
  mail: MailWindow;
  outbox: OutboxWindow;
  thread: Thread;
}

/** All messages of a conversation, oldest first. Each is a line until it is opened. */
export function Conversation({ mail, outbox, thread }: ConversationProps) {
  const box = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(drawnAtOnce);
  const shown = thread.messages.slice(-drawn);
  const older = thread.messages.length - shown.length;
  const newest = thread.messages.at(-1);

  // The first that is open comes into sight, however many lines are above it.
  useLayoutEffect(() => {
    box.current?.querySelector('article')?.scrollIntoView({ block: 'nearest' });
  }, []);

  // Reply is for the message that has the keyboard, also when that is inside its frame, of which
  // the page only hears that the window has lost it.
  useEffect(() => {
    const look = () => {
      const { activeElement } = document;
      const message = box.current?.contains(activeElement) && activeElement?.closest('article');
      mail.focusMessage(message ? Number(message.dataset.message) : undefined);
    };
    const lookSoon = () => setTimeout(look);
    document.addEventListener('focusin', look);
    addEventListener('blur', lookSoon);
    return () => {
      document.removeEventListener('focusin', look);
      removeEventListener('blur', lookSoon);
    };
  }, [mail]);

  return (
    <>
      <header className="thread-head">
        <h2 className="thread-title">
          <bdi>{subjectOf(newest?.subject ?? '')}</bdi>
        </h2>
        <p>{messages(thread.messages.length)}</p>
      </header>
      {/* biome-ignore lint/a11y/useSemanticElements: a list of messages would be read as text only. */}
      <div className="thread" role="group" aria-label="Conversation" ref={box}>
        {older > 0 && (
          <button
            type="button"
            className="quiet older"
            onClick={() => setDrawn(drawn + drawnAtOnce)}
          >
            Show {number(Math.min(older, drawnAtOnce))} older
          </button>
        )}
        {shown.map((message) => (
          <ThreadMessage key={message.id} {...{ mail, outbox, thread, message }} />
        ))}
      </div>
    </>
  );
}

function ThreadMessage(props: ConversationProps & { message: ConversationMessage }) {
  const { mail, outbox, thread, message } = props;
  const { id, isContext } = message;
  const open = thread.opened.get(id);
  const line = useRef<HTMLButtonElement>(null);
  /** The keyboard goes from the line to the open message and back. */
  const [isMoved, setIsMoved] = useState(false);
  useLayoutEffect(() => {
    if (isMoved) line.current?.focus();
    setIsMoved(false);
  }, [isMoved]);
  const isDraft = mail.use((state) => paneMenuState(state, message).enabled.includes('edit-draft'));
  const who = nameOf(message.from[0] ?? { name: '', address: '' }) || 'No Sender';
  const openMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    void mail.openPaneMenu(message);
  };
  if (!open) {
    return (
      <button
        type="button"
        ref={line}
        className={message.unread ? 'folded is-unread' : 'folded'}
        aria-expanded={false}
        onClick={() => {
          mail.unfold(id);
          setIsMoved(true);
        }}
        onContextMenu={openMenu}
      >
        <span className="marks">
          {message.unread && <span className="unread-dot" role="img" aria-label="Unread" />}
        </span>
        <bdi className="who">{who}</bdi>
        {isContext && <span className="sent-mark">Sent</span>}
        <bdi className="subject">{subjectOf(message.subject)}</bdi>
        {message.hasAttachments && <Icon name="attachment" label="Has attachments" />}
        {message.flagged && <Icon name="flagged" label="Flagged" />}
        <time title={fullDate(message.date)}>{listDate(message.date, Date.now())}</time>
      </button>
    );
  }
  const buttons = (
    <span className="message-buttons">
      {isContext && <span className="sent-mark">Sent</span>}
      {message.flagged && <Icon name="flagged" label="Flagged" />}
      <button
        type="button"
        className="quiet"
        aria-label="Actions for this message"
        title="Actions for this message"
        aria-haspopup="menu"
        onClick={openMenu}
      >
        <Icon name="more" />
      </button>
      <button
        type="button"
        ref={line}
        className="quiet"
        aria-label="Fold this message"
        title="Fold this message"
        aria-expanded
        onClick={() => {
          mail.fold(id);
          setIsMoved(true);
        }}
      >
        <Icon name="chevron" />
      </button>
    </span>
  );
  return (
    <article
      className="opened-message"
      data-message={id}
      aria-label={`Message from ${who}`}
      onContextMenu={openMenu}
    >
      <OpenedMessage
        {...{ mail, outbox, open, isDraft }}
        summary={message}
        headButtons={buttons}
        inThread={message}
      />
    </article>
  );
}
