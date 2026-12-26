import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { CallFailure } from '../shared/callError.ts';
import type { ConversationMessage } from '../shared/lists.ts';
import type {
  Address,
  AttachmentInfo,
  MessageDetails,
  MessageSummary,
  ReadableMessage,
} from '../shared/mail.ts';
import { Conversation } from './Conversation.tsx';
import { Icon } from './icons.tsx';
import { messagesOf } from './listRows.ts';
import { MessageButtons } from './MessageButtons.tsx';
import { focusList } from './MessageList.tsx';
import { type MailWindow, menuState, type OpenMessage } from './mailWindow.ts';
import { followHeight } from './measuring.ts';
import { cleanMessage, frameMessage } from './messageFrame.ts';
import type { MessagePictures } from './messagePictures.ts';
import { BounceMark } from './OutboxPane.tsx';
import type { OutboxWindow } from './outboxWindow.ts';
import { fileSize, fullDate, messages, nameOf, number, oneLine, subjectOf } from './words.ts';

/** More of a source than anyone reads, and as much as the window can lay out quickly. */
const longestSource = 1_000_000;

export function MessagePane({ mail, outbox }: { mail: MailWindow; outbox: OutboxWindow }) {
  const open = mail.use((state) => state.open);
  const thread = mail.use((state) => state.thread);
  const count = mail.use(({ list }) => (list ? messagesOf(list, [...list.selected]).length : 0));
  const summary = mail.use(({ list }) => (open && list?.rows.get(open.id)) ?? open?.summary);
  const [link, setLink] = useState('');
  const zoom = mail.use((state) => state.layout.zoom);
  const isDraft = mail.use(
    (state) => open !== undefined && menuState(state, [open.id]).enabled.includes('edit-draft'),
  );
  useEffect(() => mail.macmail.onLinkTarget(setLink), [mail]);
  return (
    <main className="pane" aria-label="Message" style={{ '--zoom': zoom / 100 } as CSSProperties}>
      {thread && <Conversation key={thread.key} mail={mail} outbox={outbox} thread={thread} />}
      {!thread && open && (
        <OpenedMessage {...{ mail, outbox, open, summary, isDraft }} key={open.id} />
      )}
      {!thread && !open && (
        <p className="empty">{count > 1 ? `${messages(count)} selected` : 'No Message Selected'}</p>
      )}
      <p className={link ? 'link' : 'link is-hidden'}>{link}</p>
    </main>
  );
}

interface OpenedProps {
  mail: MailWindow;
  outbox: OutboxWindow;
  open: OpenMessage;
  summary: MessageSummary | undefined;
  isDraft: boolean;
  /** What a conversation has in the head of each message. The subject is above them all there. */
  headButtons?: ReactNode;
  /** The message as the conversation has it. */
  inThread?: ConversationMessage;
}

/** One message with everything about it. */
export function OpenedMessage(props: OpenedProps) {
  const { mail, outbox, open, summary, isDraft, headButtons, inThread } = props;
  const place = useRef<HTMLDivElement>(null);
  const { id, body } = open;
  const pictures = open.pictures?.loaded ?? noPictures;
  const isDark = mail.use((state) => state.isDark) && !open.isOnLight && body?.html !== null;
  const message = useMemo(
    () => body && cleanMessage(body, pictures, isDark),
    [body, pictures, isDark],
  );
  /** The one that was in sight. In other colors it is still the same. */
  const seen = useRef<ReadableMessage>(undefined);
  const isInConversation = headButtons !== undefined;

  useEffect(() => {
    const wanted = new AbortController();
    const { signal } = wanted;
    let shown: HTMLIFrameElement | undefined;
    if (message) {
      frameMessage(mail.macmail, message, signal).then(
        (element) => {
          if (!element || signal.aborted) return;
          shown = element;
          place.current?.append(element);
          mail.picturesFound(id, message.addresses);
          if (seen.current !== body) mail.messageShown(id);
          seen.current = body;
        },
        (failure: CallFailure) => !signal.aborted && mail.tell(failure),
      );
    }
    return () => {
      wanted.abort();
      shown?.remove();
    };
  }, [mail, id, message, body]);

  // In a conversation the whole pane scrolls, and each message is as high as it is.
  useEffect(() => {
    const frame = place.current;
    if (!message || !frame || !isInConversation) return undefined;
    return followHeight(frame, message, (height) => setHeight(frame, height));
  }, [message, isInConversation]);

  const head = open.details ?? summary;
  return (
    <>
      {head && <MessageHead mail={mail} open={open} head={head} buttons={headButtons} />}
      {head && <MessageButtons mail={mail} message={inThread} />}
      {isDraft && (
        <p className="remote">
          This is a draft.
          <button type="button" onClick={() => void mail.macmail.editMessage(id).catch(mail.tell)}>
            Edit Draft
          </button>
        </p>
      )}
      {summary?.sending && <BounceMark message={summary.sending} outbox={outbox} />}
      {message && message.remotePictures > 0 && !open.isSource && (
        <RemotePictures {...{ mail, id }} count={message.remotePictures} pictures={open.pictures} />
      )}
      {open.hasAllHeaders && body && (
        <TextBox className="headers" label="All headers" text={body.headers} />
      )}
      {open.isSource && <Source text={open.source} />}
      <div className={open.isSource || !body ? 'message is-hidden' : 'message'} ref={place} />
      {!body && !open.isSource && <Waiting mail={mail} id={id} failure={open.failure} />}
    </>
  );
}

const noPictures: ReadonlyMap<string, string> = new Map();

/**
 * What the user is reading stays where it is when the message that begins above it gets another
 * height. Where it is in the message can only be guessed from how far that is scrolled.
 */
function setHeight(frame: HTMLElement, height: number): void {
  const thread = frame.closest('.thread');
  const before = frame.getBoundingClientRect();
  const above = thread ? thread.getBoundingClientRect().top - before.top : 0;
  frame.style.setProperty('--height', `${height}px`);
  if (!thread || above <= 0 || above >= before.height) return;
  thread.scrollTop += above * (height / before.height - 1);
}

interface RemotePicturesProps {
  mail: MailWindow;
  id: number;
  /** With style sheets and fonts, which are never loaded. */
  count: number;
  pictures: MessagePictures | undefined;
}

function RemotePictures({ mail, id, count, pictures }: RemotePicturesProps) {
  const { state = 'blocked', sender = null, problem = '' } = pictures ?? {};
  if (state === 'done' && !problem) return null;
  const isLoading = state === 'loading';
  const blocked =
    count === 1
      ? '1 remote picture was not loaded.'
      : `${number(count)} remote pictures were not loaded.`;
  return (
    <div className="remote">
      <p role="status">{isLoading ? 'Loading pictures…' : problem || blocked}</p>
      {pictures && !isLoading && (
        <span className="remote-buttons">
          <button type="button" onClick={() => mail.loadPictures(id)}>
            {problem ? 'Try Again' : 'Load Pictures'}
          </button>
          {sender && !problem && (
            <button type="button" onClick={() => mail.loadPicturesAlways(id)}>
              Always for <bdi>{sender}</bdi>
            </button>
          )}
        </span>
      )}
    </div>
  );
}

interface WaitingProps {
  mail: MailWindow;
  id: number;
  failure: CallFailure | undefined;
}

function Waiting({ mail, id, failure }: WaitingProps) {
  if (!failure) {
    return (
      <p className="empty is-late" role="status">
        Downloading the message…
      </p>
    );
  }
  return (
    <div className="empty" role="alert">
      <p>
        {failure.code === 'engine-stopped'
          ? 'Mail is not available at the moment.'
          : failure.message}
      </p>
      {failure.code === 'unreadable-message' ? (
        <button type="button" onClick={() => void mail.carryOut('source').then(() => focusList())}>
          Show Raw Source
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            // The button is gone as soon as the message is asked for.
            focusList();
            mail.readAgain(id);
          }}
        >
          Try Again
        </button>
      )}
    </div>
  );
}

function Source({ text }: { text: string | undefined }) {
  if (text === undefined) return <p className="empty is-late">Downloading the message…</p>;
  return (
    <>
      <TextBox className="source" label="Source" text={text.slice(0, longestSource)} />
      {text.length > longestSource && (
        <p className="remote">
          Only the first {fileSize(longestSource)} of {fileSize(text.length)} are shown.
        </p>
      )}
    </>
  );
}

function TextBox({ className, label, text }: { className: string; label: string; text: string }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, and the keyboard has to reach it.
    // biome-ignore lint/a11y/useSemanticElements: a section would lose the line breaks.
    <pre className={className} role="region" aria-label={label} tabIndex={0}>
      {text}
    </pre>
  );
}

interface HeadProps {
  mail: MailWindow;
  open: OpenMessage;
  head: Pick<MessageDetails, 'subject' | 'from' | 'to' | 'date'> &
    Partial<Pick<MessageDetails, 'cc' | 'bcc'>>;
  buttons: ReactNode;
}

function MessageHead({ mail, open: { body }, head, buttons }: HeadProps) {
  const { subject, from, to, cc = [], bcc = [], date } = head;
  return (
    <header className="message-head">
      <div className="message-title">
        {!buttons && (
          <h2>
            <bdi>{subjectOf(subject)}</bdi>
          </h2>
        )}
        <time dateTime={new Date(date).toISOString()}>{fullDate(date)}</time>
        {buttons}
      </div>
      <p className="sender">
        {from.length === 0 && 'No Sender'}
        {from.slice(0, 3).map((person, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the same person can be there twice.
          <Person key={at} person={person} isWhole />
        ))}
      </p>
      <Recipients label="To" people={to} />
      <Recipients label="Cc" people={cc} />
      <Recipients label="Bcc" people={bcc} />
      {body && body.attachments.length > 0 && (
        <Attachments mail={mail} id={body.id} attachments={body.attachments} />
      )}
    </header>
  );
}

/** Whole with the address, so that a false name does not hide who it is. */
function Person({ person, isWhole }: { person: Address; isWhole: boolean }) {
  const name = nameOf(person);
  const hasName = name !== person.address;
  return (
    <span className="person" title={person.address}>
      <bdi className={hasName ? 'person-name' : ''}>{name}</bdi>
      {isWhole && hasName && (
        <>
          {' '}
          <bdi className="address">&lt;{oneLine(person.address)}&gt;</bdi>
        </>
      )}
    </span>
  );
}

const shownFirst = 3;

function Recipients({ label, people }: { label: string; people: readonly Address[] }) {
  const [isWhole, setIsWhole] = useState(false);
  if (people.length === 0) return null;
  const shown = isWhole ? people : people.slice(0, shownFirst);
  const more = people.length - shownFirst;
  return (
    <p className="recipients">
      <span className="label">{label}: </span>
      {shown.map((person, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the same person can be there twice.
        <span key={at}>
          {at > 0 && ', '}
          <Person person={person} isWhole={isWhole} />
        </span>
      ))}{' '}
      {more > 0 && (
        <button
          type="button"
          className="quiet"
          aria-expanded={isWhole}
          onClick={() => setIsWhole(!isWhole)}
        >
          {isWhole ? 'Show less' : `and ${number(more)} more`}
        </button>
      )}
    </p>
  );
}

interface AttachmentsProps {
  mail: MailWindow;
  id: number;
  attachments: readonly AttachmentInfo[];
}

function Attachments({ mail, id, attachments }: AttachmentsProps) {
  const attempt = (work: Promise<unknown>) => void work.catch(mail.tell);
  return (
    <div className="attachments">
      <ul aria-label="Attachments">
        {attachments.map(({ index, name, size }) => (
          <li key={index}>
            <Icon name="attachment" />
            <bdi className="file-name" title={oneLine(name)}>
              {oneLine(name)}
            </bdi>
            <span className="file-size">{fileSize(size)}</span>
            <button
              type="button"
              onClick={() => attempt(mail.macmail.previewAttachment(id, index))}
            >
              Quick Look
            </button>
            <button type="button" onClick={() => attempt(mail.macmail.saveAttachment(id, index))}>
              Save
            </button>
          </li>
        ))}
      </ul>
      {attachments.length > 1 && (
        <button type="button" onClick={() => attempt(mail.macmail.saveAllAttachments(id))}>
          Save All
        </button>
      )}
    </div>
  );
}
