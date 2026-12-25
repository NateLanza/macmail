import { type ClipboardEvent, type KeyboardEvent, useEffect, useId, useRef } from 'react';
import { flushSync } from 'react-dom';
import { isUnfinished, readRecipients, recipientText } from './recipients.ts';
import { useSuggestions } from './suggestions.ts';
import { nameOf, oneLine } from './words.ts';
import { kindNames, type RecipientKind, type WritingWindow } from './writingWindow.ts';

interface RecipientsProps {
  writing: WritingWindow;
  kind: RecipientKind;
}

/** One line of recipients: a label for each, and behind them the field for the next one. */
export function Recipients({ writing, kind }: RecipientsProps) {
  const recipients = writing.use((state) => state.recipients[kind]);
  const typed = writing.use((state) => state.typed[kind]);
  const isFirst = writing.use((state) => state.first === kind);
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const line = useRef<HTMLFieldSetElement>(null);
  const suggestions = useSuggestions(writing, kind);
  const { people } = suggestions;
  useEffect(() => {
    if (isFirst) field.current?.focus();
  }, [isFirst]);

  /** Puts the keyboard on a label, or into the field when there is none at this place. */
  function goTo(at: number): void {
    const labels = line.current?.querySelectorAll<HTMLElement>('.recipient-name') ?? [];
    (labels[Math.max(at, 0)] ?? field.current)?.focus();
  }

  function remove(at: number): void {
    // The label is gone after this, and the next one has its place. To wait for a frame instead would
    // take the keyboard away from where the user has gone meanwhile.
    flushSync(() => writing.removeRecipient(kind, at));
    goTo(at);
  }

  function edit(at: number): void {
    const one = recipients[at];
    if (!one) return;
    writing.finishTyping(kind);
    writing.removeRecipient(kind, at);
    writing.setTyped(kind, recipientText(one));
    field.current?.focus();
  }

  function pressedInField(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    const isPlain = !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey);
    if (isPlain && suggestions.pressed(event.key)) {
      event.preventDefault();
      return;
    }
    const { selectionStart, selectionEnd } = event.currentTarget;
    const isAtStart = selectionStart === 0 && selectionEnd === 0;
    const isInQuotes = typed.split('"').length % 2 === 0;
    if (event.key === 'Enter' || (/^[,;]$/.test(event.key) && !isInQuotes)) {
      suggestions.close();
      writing.finishTyping(kind);
    } else if (/^(?:Backspace|ArrowLeft)$/.test(event.key) && isAtStart && recipients.length > 0) {
      goTo(recipients.length - 1);
    } else return;
    event.preventDefault();
  }

  function pressedOnLabel(event: KeyboardEvent, at: number): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'ArrowLeft') goTo(at - 1);
    else if (event.key === 'ArrowRight') goTo(at + 1);
    else if (event.key === 'Backspace' || event.key === 'Delete') remove(at);
    else return;
    event.preventDefault();
  }

  /** Several addresses, or a whole one, become labels at once. */
  function pasted(event: ClipboardEvent<HTMLInputElement>): void {
    const text = event.clipboardData.getData('text/plain');
    const isWhole = readRecipients(text).every((one) => !isUnfinished(one));
    if (!/[,;\r\n]/.test(text.trim()) && !isWhole) return;
    event.preventDefault();
    const { selectionStart, selectionEnd } = event.currentTarget;
    const before = typed.slice(0, selectionStart ?? typed.length);
    writing.finishTyping(kind, before + text + typed.slice(selectionEnd ?? typed.length));
  }

  return (
    <fieldset
      ref={line}
      className="recipients"
      aria-labelledby={`${id}-label`}
      onMouseDown={(event) => {
        // The empty part of the line is a part of the field.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        field.current?.focus();
      }}
    >
      <label id={`${id}-label`} htmlFor={id}>
        {kindNames[kind]}:
      </label>
      {recipients.map((one, at) => {
        const isWrong = isUnfinished(one);
        const name = isWrong ? one.address : nameOf(one);
        return (
          <span
            // Two of them can be the same.
            // biome-ignore lint/suspicious/noArrayIndexKey: they have nothing else of their own.
            key={at}
            className={isWrong ? 'recipient is-wrong' : 'recipient'}
          >
            <button
              type="button"
              className="recipient-name"
              title={isWrong ? 'This is not a mail address' : one.address}
              aria-label={`${recipientText(one)}${isWrong ? ', not a mail address' : ''}, edit`}
              onClick={() => edit(at)}
              onKeyDown={(event) => pressedOnLabel(event, at)}
            >
              <bdi>{name}</bdi>
            </button>
            <button
              type="button"
              className="recipient-remove"
              aria-label={`Remove ${name}`}
              tabIndex={-1}
              onClick={() => remove(at)}
            >
              ×
            </button>
          </span>
        );
      })}
      <input
        ref={field}
        id={id}
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={typed}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={people.length > 0}
        aria-controls={`${id}-people`}
        aria-activedescendant={suggestions.at < 0 ? undefined : `${id}-person-${suggestions.at}`}
        onChange={({ target }) => {
          writing.setTyped(kind, target.value);
          void suggestions.ask(target.value);
        }}
        onBlur={() => {
          suggestions.close();
          writing.finishTyping(kind);
        }}
        onKeyDown={pressedInField}
        onPaste={pasted}
      />
      {people.length > 0 && (
        <div id={`${id}-people`} className="people" role="listbox" aria-label="People">
          {people.map((one, at) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the keys are pressed in the field.
            <div
              key={one.address}
              id={`${id}-person-${at}`}
              role="option"
              aria-selected={at === suggestions.at}
              // The field keeps the keyboard.
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => suggestions.choose(one)}
            >
              <bdi className="person">{oneLine(one.name) || one.address}</bdi>
              {one.name && <bdi className="address">{one.address}</bdi>}
              <button
                type="button"
                className="quiet"
                tabIndex={-1}
                aria-label={`Do not suggest ${one.address}`}
                title="Do not suggest (Delete)"
                onClick={(event) => {
                  event.stopPropagation();
                  void suggestions.forget(one);
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </fieldset>
  );
}
