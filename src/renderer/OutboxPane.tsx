import { useEffect, useState } from 'react';
import type { OutboxHistory, OutboxMessage } from '../shared/outbox.ts';
import { nameOf, oneLine } from '../shared/text.ts';
import { Icon } from './icons.tsx';
import { focusList } from './MessageList.tsx';
import { useNow } from './OutboxList.tsx';
import type { OutboxWindow } from './outboxWindow.ts';
import {
  bounceText,
  canUndo,
  choicesFor,
  historyLines,
  quote,
  recipientText,
  stateAnnouncement,
  whatHappened,
} from './outboxWords.ts';
import { Modal } from './Question.tsx';
import { fullDate, subjectOf } from './words.ts';

/** Stands where mail is read, for the message that is chosen in the Outbox. */
export function OutboxPane({ outbox }: { outbox: OutboxWindow }) {
  const message = outbox.use(({ messages, selected }) =>
    messages.find(({ id }) => id === selected),
  );
  return (
    <main className="pane" aria-label="Message">
      {/* It stays on the page, so that a screen reader hears of each change. */}
      <p className="for-screen-readers" role="status">
        {message && stateAnnouncement(message)}
      </p>
      {message ? (
        <Chosen key={message.id} message={message} outbox={outbox} />
      ) : (
        <p className="empty">No Message Selected</p>
      )}
    </main>
  );
}

function Chosen({ message, outbox }: { message: OutboxMessage; outbox: OutboxWindow }) {
  const now = useNow(canUndo(message, Date.now()));
  useLooking(message, outbox);
  const { subject, from, recipients, savedAt, reason } = message;
  const choices = choicesFor(message);
  return (
    <div className="outbox-message">
      <h2>
        <bdi>{subjectOf(subject)}</bdi>
      </h2>
      <p className="soft">
        From <bdi>{oneLine(from.address)}</bdi>, {fullDate(savedAt)}
      </p>
      <p className="what-happened">{whatHappened(message, now)}</p>
      {reason && <p className="server-words">{quote(reason)}</p>}
      {choices.length > 0 && (
        <ul className="choices-now" aria-label="What you can do">
          {choices.map(({ action, label, risk }) => (
            <li key={action}>
              <button
                type="button"
                onClick={() => {
                  if (action === 'delete') outbox.remove(message);
                  else if (action === 'send-later') outbox.chooseTime(message);
                  else void outbox.act(message.id, action).then(() => focusLost());
                }}
              >
                {label}
              </button>
              {risk && <span>{risk}</span>}
            </li>
          ))}
        </ul>
      )}
      <h3>Recipients</h3>
      <ul className="outbox-recipients" aria-label="Recipients">
        {recipients.map((person) => {
          const words = person.bounce?.words ?? person.words;
          return (
            <li key={person.address}>
              <span className="outbox-recipient">
                <bdi title={person.address}>{nameOf(person)}</bdi>
                <span className={person.bounce || person.state === 'refused' ? 'is-bad' : 'soft'}>
                  {recipientText(person, message)}
                </span>
              </span>
              {words && <span className="server-words">{quote(words)}</span>}
            </li>
          );
        })}
      </ul>
      <h3>History</h3>
      <History id={message.id} message={message} outbox={outbox} />
    </div>
  );
}

/** When the button that had the keyboard is gone. */
function focusLost(): void {
  if (document.activeElement === document.body) focusList();
}

/** The report about a message counts as looked at when the window with it is in front. */
function useLooking({ id, hasNewBounce }: OutboxMessage, outbox: OutboxWindow): void {
  useEffect(() => {
    if (!hasNewBounce) return;
    const look = () => {
      if (document.hasFocus()) outbox.look(id);
    };
    look();
    addEventListener('focus', look);
    return () => removeEventListener('focus', look);
  }, [id, hasNewBounce, outbox]);
}

/** Over a message in Sent. Nothing when no report came back. */
export function BounceMark(props: { message: OutboxMessage; outbox: OutboxWindow }) {
  useLooking(props.message, props.outbox);
  const text = bounceText(props.message);
  if (!text) return null;
  return (
    <p className="bounce-line">
      <Icon name="warning" />
      <span>{text}</span>
    </p>
  );
}

interface HistoryProps {
  id: number;
  /** A new one says that something has happened since. */
  message?: OutboxMessage | undefined;
  outbox: OutboxWindow;
}

function History({ id, message, outbox }: HistoryProps) {
  const [history, setHistory] = useState<OutboxHistory | null>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again for each new `message`.
  useEffect(() => {
    let isWanted = true;
    outbox.history(id).then(
      (read) => isWanted && setHistory(read),
      () => {},
    );
    return () => {
      isWanted = false;
    };
  }, [id, message, outbox]);
  if (history === undefined) return null;
  if (!history) return <p className="soft">There is no history of this message any more.</p>;
  return (
    <ol className="history" aria-label="History">
      {historyLines(history).map(({ at, text, words, recipients }, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines are only added.
        <li key={index}>
          <time dateTime={new Date(at).toISOString()}>{exactTime(at)}</time>
          <div>
            <p>{text}</p>
            {recipients.map((one) => (
              <p key={one.address} className="soft">
                <bdi>{oneLine(one.address)}</bdi>: {one.text}
                {one.words && one.words !== words && `. ${quote(one.words)}`}
              </p>
            ))}
            {words && <p className="server-words">{quote(words)}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** With seconds, because the first attempts follow each other quickly. */
const exactTime = (time: number) =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

/** For a message in Sent. */
export function HistoryDialog(props: { id: number; outbox: OutboxWindow; onClose(): void }) {
  const { id, outbox, onClose } = props;
  return (
    <Modal role="dialog" className="history-dialog" onCancel={onClose} afterClosing={focusList}>
      {(titleId) => (
        <>
          <h2 className="dialog-title" id={titleId}>
            Sending History
          </h2>
          <History id={id} outbox={outbox} />
          <div className="answers">
            <button type="button" className="main-answer" data-first onClick={onClose}>
              Close
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
