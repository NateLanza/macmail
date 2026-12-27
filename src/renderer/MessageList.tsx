import { useVirtualizer } from '@tanstack/react-virtual';
import { type KeyboardEvent, type MouseEvent, memo, useLayoutEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ListRow } from '../shared/lists.ts';
import type { Account, MailFolder } from '../shared/mail.ts';
import { placeNames } from './folders.ts';
import { Icon } from './icons.tsx';
import { FilterBar, ServerSearchEnd } from './ListEnds.tsx';
import {
  draftsOnlyHere,
  folderOf,
  isMixed as isMixedView,
  type MessageList as List,
  type MailWindow,
  saysPlace,
} from './mailWindow.ts';
import { bounceText } from './outboxWords.ts';
import { isMac } from './page.ts';
import { extendTo, newTop, only, step, toggle } from './selection.ts';
import { accountName, listDate, messages, nameOf, number, oneLine, subjectOf } from './words.ts';

/** Of the list of a folder, and of the Outbox in its place. */
export const listId = 'messages';
const rowId = (id: number) => `message-${id}`;

/** The keyboard belongs here when nothing else has it. A ring is for someone who uses the keys. */
export const focusList = (hasRing = true) =>
  document.getElementById(listId)?.focus(hasRing ? {} : { focusVisible: false });

/** From the search field into the results. */
export function goToResults(mail: MailWindow): void {
  const { list } = mail.use.getState();
  const [first] = list?.order ?? [];
  if (list?.selected.size === 0 && first !== undefined) mail.select(only(first), true);
  focusList();
}

/** Every row is as high as the others, in pixels. One that says where it is has a line more. */
const rowHeights = { usual: 54, withPlace: 72 } as const;

export function MessageList({ mail, list, now }: { mail: MailWindow; list: List; now: number }) {
  const { view, order, rows, selected, cursor, reveal } = list;
  const role = mail.use((state) => folderOf(state)?.role);
  const folders = mail.use((state) => state.folders);
  const accounts = mail.use((state) => state.accounts);
  const pointed = mail.use((state) => state.pointed);
  const isDragging = mail.use((state) => state.dragged !== undefined);
  const box = useRef<HTMLDivElement>(null);
  const dragImage = useRef<HTMLDivElement>(null);
  const hasPlace = saysPlace(view);
  const isMixed = isMixedView(view);
  const height = hasPlace ? rowHeights.withPlace : rowHeights.usual;
  const virtualizer = useVirtualizer({
    count: order.length,
    getScrollElement: () => box.current,
    estimateSize: () => height,
    overscan: 12,
    initialOffset: view.scrollTop,
  });

  // The order of these effects matters: first what the user looks at goes back to its place, and
  // then a message that has to be seen is brought into sight.
  const drawn = useRef(order);
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = order;
    const element = box.current;
    if (!element || before === order || element.scrollTop === 0) return;
    const top = Math.floor(element.scrollTop / height);
    element.scrollTop += (newTop(before, order, top) - top) * height;
  }, [order, height]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each new `reveal`.
  useLayoutEffect(() => {
    const element = box.current;
    const index = reveal ? order.indexOf(reveal.id) : -1;
    if (!element || index === -1) return;
    const top = index * height;
    if (top < element.scrollTop) element.scrollTop = top;
    const bottom = top + height - element.clientHeight;
    if (bottom > element.scrollTop) element.scrollTop = bottom;
  }, [reveal]);
  useLayoutEffect(() => {
    if (!box.current) return;
    const { scrollTop, clientHeight } = box.current;
    view.scrollTop = scrollTop;
    const first = Math.floor(scrollTop / height);
    const last = Math.ceil((scrollTop + clientHeight) / height);
    if (first !== view.first || last !== view.last) mail.showRows(view, first, last);
  });

  const idUnder = ({ target }: MouseEvent | React.DragEvent) => {
    const row = target instanceof Element ? target.closest('[data-id]') : null;
    return row instanceof HTMLElement ? Number(row.dataset.id) : undefined;
  };
  /** A press on one of several selected messages can be the beginning of a drag. */
  const isWaiting = useRef(false);

  function onMouseDown(event: MouseEvent): void {
    const id = idUnder(event);
    isWaiting.current = false;
    if (id === undefined || event.button !== 0 || (isMac && event.ctrlKey)) return;
    if (event.shiftKey) mail.select(extendTo(list, order, id));
    else if (isMac ? event.metaKey : event.ctrlKey) mail.select(toggle(list, id));
    else if (selected.has(id) && selected.size > 1) isWaiting.current = true;
    else mail.select(only(id));
  }

  function onClick(event: MouseEvent): void {
    const id = idUnder(event);
    if (isWaiting.current && id !== undefined) mail.select(only(id));
    isWaiting.current = false;
  }

  function onKeyDown(event: KeyboardEvent): void {
    const { key, altKey, shiftKey } = event;
    const isCommand = event.metaKey || event.ctrlKey;
    // Control and Command together with A is for archiving, and the menu bar's.
    const isOne = event.metaKey !== event.ctrlKey;
    if (isOne && !altKey && !shiftKey && key.toLowerCase() === 'a') {
      void mail.carryOut('select-all');
    } else if (isCommand || altKey) {
      return;
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      // The list as it is now, because keys can come faster than it is drawn.
      const now = mail.use.getState().list;
      if (now) mail.select(step(now, now.order, key === 'ArrowDown' ? 1 : -1, shiftKey), true);
    } else if ((key === 'Backspace' || key === 'Delete') && !shiftKey) {
      void mail.carryOut('delete');
    } else if (key === 'Enter' && !shiftKey) {
      void mail.carryOut('edit-draft');
    } else if (key === 'Escape' && mail.use.getState().searchText) {
      mail.endSearch();
      focusList();
    } else {
      return;
    }
    event.preventDefault();
  }

  function onDragStart(event: React.DragEvent): void {
    const id = idUnder(event);
    if (id === undefined || !dragImage.current) return;
    const count = mail.startDragging(id);
    // Without any data there is no drag. No other program can do anything with this.
    event.dataTransfer.setData('application/x-macmail', '');
    event.dataTransfer.effectAllowed = 'move';
    dragImage.current.textContent = messages(count);
    event.dataTransfer.setDragImage(dragImage.current, -12, -4);
  }

  const items = virtualizer.getVirtualItems();
  const isCursorDrawn = items.some(({ index }) => order[index] === cursor);
  const isOwn = role === 'sent' || role === 'drafts';
  return (
    <>
      <FilterBar mail={mail} />
      <DraftsHere mail={mail} />
      <div
        id={listId}
        ref={box}
        className={isDragging ? 'list is-dragging' : 'list'}
        role="listbox"
        aria-label="Messages"
        aria-multiselectable
        aria-activedescendant={isCursorDrawn && cursor !== undefined ? rowId(cursor) : undefined}
        tabIndex={0}
        onMouseDown={onMouseDown}
        onClick={onClick}
        onDoubleClick={(event) => {
          const id = idUnder(event);
          if (id !== undefined) void mail.carryOut('edit-draft', [id]);
        }}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => {
          event.preventDefault();
          const id = idUnder(event) ?? cursor;
          if (id !== undefined) void mail.openMenu(id);
        }}
        onDragStart={onDragStart}
        onDragEnd={mail.stopDragging}
      >
        <div className="rows" role="presentation" style={{ height: virtualizer.getTotalSize() }}>
          {items.map(({ index, start }) => {
            const id = order[index];
            if (id === undefined) return null;
            const message = rows.get(id);
            return (
              <Row
                key={id}
                id={id}
                message={message}
                index={index}
                count={order.length}
                top={start}
                height={height}
                now={now}
                isSelected={selected.has(id)}
                isCursor={id === cursor}
                isPointed={id === pointed}
                isOwn={isOwn || (hasPlace && message ? isSentOnly(message, folders) : false)}
                place={message && hasPlace ? placeText(message, folders, accounts, isMixed) : ''}
              />
            );
          })}
        </div>
      </div>
      <div className="drag-image" ref={dragImage} aria-hidden />
      {list.isRead && order.length === 0 && <p className="empty">{emptyText(view)}</p>}
      <ServerSearchEnd mail={mail} />
    </>
  );
}

function emptyText({ search, filters }: List['view']): string {
  if (search) return 'No Messages Found';
  return filters.length > 0 ? 'No Messages for This Filter' : 'No Messages';
}

/** What the server has no copy of yet, so that it cannot be in the list. */
function DraftsHere({ mail }: { mail: MailWindow }) {
  const drafts = mail.use(useShallow(draftsOnlyHere));
  if (drafts.length === 0) return null;
  return (
    <section className="drafts-here" aria-label="Only on this computer">
      <h2>Only on This Computer</h2>
      <ul>
        {drafts.map(({ id, to, cc, bcc, subject }) => (
          <li key={id}>
            <button type="button" className="quiet" onClick={() => mail.editDraft(id)}>
              <bdi className="who">
                {[...to, ...cc, ...bcc].map(nameOf).join(', ') || 'No Recipient'}
              </bdi>
              <bdi className="subject">{subjectOf(subject)}</bdi>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Folders = Readonly<Record<string, readonly MailFolder[]>>;

/** In a mailbox with the same folder of all accounts, the account says it. */
function placeText(
  { account, folders: paths }: ListRow,
  folders: Folders,
  accounts: readonly Account[],
  isMixed: boolean,
): string {
  const name = oneLine(accountName(accounts, account));
  if (!isMixed) return name;
  return `${oneLine(placeNames(paths, folders[account] ?? []))} in ${name}`;
}

/** Whether the sender is the user, so that the recipients say more. */
const isSentOnly = ({ folders: paths, account }: ListRow, folders: Folders) =>
  (folders[account] ?? []).some(
    ({ path, role }) => (role === 'sent' || role === 'drafts') && paths.includes(path),
  );

interface RowProps {
  id: number;
  /** Undefined until it is read. */
  message: ListRow | undefined;
  index: number;
  count: number;
  top: number;
  height: number;
  now: number;
  isSelected: boolean;
  isCursor: boolean;
  isPointed: boolean;
  /** Written by the user: then the recipients are named. */
  isOwn: boolean;
  /** Empty where every row is of the same folder. */
  place: string;
}

const Row = memo(function Row(props: RowProps) {
  const { id, message, index, count, top, height, now, isOwn, place } = props;
  const classes = ['row'];
  if (props.isSelected) classes.push('is-selected');
  if (props.isCursor) classes.push('is-cursor');
  if (props.isPointed) classes.push('is-pointed');
  if (message?.unread) classes.push('is-unread');
  const people = message && (isOwn ? message.to : message.from);
  const bounce = message?.sending && bounceText(message.sending);
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the list has the focus and names its active row.
    <div
      id={rowId(id)}
      className={classes.join(' ')}
      role="option"
      aria-selected={props.isSelected}
      aria-setsize={count}
      aria-posinset={index + 1}
      aria-busy={message === undefined}
      data-id={id}
      draggable
      style={{ height, transform: `translateY(${top}px)` }}
    >
      {message && people && (
        <>
          <span className="marks">
            {message.unread && <span className="unread-dot" role="img" aria-label="Unread" />}
            {message.answered && <Icon name="answered" label="Replied" />}
          </span>
          <span className="row-top">
            <span
              className="who"
              title={people
                .map(({ address }) => address)
                .slice(0, 10)
                .join(', ')}
            >
              {people.slice(0, 5).map((person, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the same person can be there twice.
                <span key={at}>
                  {at > 0 && ', '}
                  <bdi>{nameOf(person)}</bdi>
                </span>
              ))}
              {people.length === 0 && (isOwn ? 'No Recipient' : 'No Sender')}
            </span>
            {message.count > 1 && (
              <span className="thread-count" title={messages(message.count)}>
                {number(message.count)}
                <span className="for-screen-readers"> messages</span>
              </span>
            )}
            <time>{listDate(message.date, now)}</time>
          </span>
          <span className="row-bottom">
            {/* A row has no room for a line more, and this matters more than the subject. */}
            {bounce && (
              <span className="bounce" title={bounce}>
                <Icon name="warning" />
                {bounce}
              </span>
            )}
            <bdi className="subject">{subjectOf(message.subject)}</bdi>
            {message.hasAttachments && <Icon name="attachment" label="Has attachments" />}
            {message.flagged && <Icon name="flagged" label="Flagged" />}
          </span>
          {place && <bdi className="place">{place}</bdi>}
        </>
      )}
    </div>
  );
});
