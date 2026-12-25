import { type KeyboardEvent, useEffect, useId, useReducer, useRef } from 'react';
import { needsUser, type OutboxMessage } from '../shared/outbox.ts';
import { namesOf } from '../shared/text.ts';
import { Icon } from './icons.tsx';
import { listId } from './MessageList.tsx';
import { type OutboxWindow, parts } from './outboxWindow.ts';
import { canUndo, stateText } from './outboxWords.ts';
import { listDate, subjectOf } from './words.ts';

/** The time, drawn again and again while something on the page counts down. */
export function useNow(isCounting: boolean): number {
  const [, draw] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!isCounting) return;
    const timer = setInterval(draw, 250);
    return () => clearInterval(timer);
  }, [isCounting]);
  return Date.now();
}

/** Stands where the messages of a folder are. */
export function OutboxList({ outbox }: { outbox: OutboxWindow }) {
  const messages = outbox.use((state) => state.messages);
  const selected = outbox.use((state) => state.selected);
  const now = useNow(messages.some((message) => canUndo(message, Date.now())));
  const { unsent, sent } = parts(messages);
  const titles = useId();
  const rowId = (id: number) => `unsent-${id}`;

  function onKeyDown(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === 'ArrowDown') outbox.selectNext(1);
    else if (event.key === 'ArrowUp') outbox.selectNext(-1);
    else if (event.key === 'Backspace' || event.key === 'Delete') outbox.removeSelected();
    else return;
    event.preventDefault();
  }

  const part = (title: string, rows: readonly OutboxMessage[]) =>
    rows.length > 0 && (
      // biome-ignore lint/a11y/useSemanticElements: a field set is for forms, and not a part of a list.
      <div role="group" aria-labelledby={titles + title} className="outbox-part">
        <h2 id={titles + title}>{title}</h2>
        {rows.map((message) => (
          <OutboxRow
            key={message.id}
            id={rowId(message.id)}
            message={message}
            now={now}
            isSelected={message.id === selected}
            onSelect={() => outbox.select(message.id)}
          />
        ))}
      </div>
    );

  return (
    <>
      <div
        id={listId}
        className="list"
        role="listbox"
        aria-label="Outbox"
        aria-activedescendant={selected === undefined ? undefined : rowId(selected)}
        tabIndex={0}
        onKeyDown={onKeyDown}
      >
        {part('Not Sent', unsent)}
        {part('Sent in the Last 30 Days', sent)}
      </div>
      {messages.length === 0 && <p className="empty">No Messages</p>}
    </>
  );
}

interface RowProps {
  id: string;
  message: OutboxMessage;
  now: number;
  isSelected: boolean;
  onSelect(): void;
}

function OutboxRow({ id, message, now, isSelected, onSelect }: RowProps) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isSelected) element.current?.scrollIntoView({ block: 'nearest' });
  }, [isSelected]);
  const { recipients, subject, acceptedAt, savedAt } = message;
  const state = stateText(message, now);
  const isBad = needsUser(message) || state.startsWith('Not ');
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the list has the focus and names its active row.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the keys go to the list.
    <div
      ref={element}
      id={id}
      role="option"
      aria-selected={isSelected}
      className={isSelected ? 'outbox-row is-selected' : 'outbox-row'}
      onClick={onSelect}
    >
      <span className="row-top">
        <span className="who">{namesOf(recipients, 4)}</span>
        <time>{listDate(acceptedAt ?? savedAt, now)}</time>
      </span>
      <bdi className="subject">{subjectOf(subject)}</bdi>
      <span className={isBad ? 'outbox-state is-bad' : 'outbox-state'} title={state}>
        {isBad && <Icon name="warning" />}
        <span>{state}</span>
      </span>
    </div>
  );
}
