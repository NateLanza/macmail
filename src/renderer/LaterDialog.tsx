import { useId, useState } from 'react';
import { Modal } from './Question.tsx';
import { laterNote, laterWords, passedText, readFields, toFields } from './sendLater.ts';

interface LaterProps {
  title: string;
  /** The time that the fields begin with. */
  time: number;
  yes: string;
  onChoose(at: number): void;
  onCancel(): void;
  afterClosing(): void;
}

/** Asks for a day and a time, and says in words what they mean. */
export function LaterDialog(props: LaterProps) {
  const [{ day, clock }, setFields] = useState(() => toFields(props.time));
  const [isPassed, setIsPassed] = useState(false);
  const id = useId();
  const at = readFields(day, clock);
  const change = (fields: { day?: string; clock?: string }) => {
    setFields({ day, clock, ...fields });
    setIsPassed(false);
  };
  return (
    <Modal
      role="dialog"
      className="question later"
      onCancel={props.onCancel}
      afterClosing={props.afterClosing}
    >
      {(titleId) => (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (at !== undefined && at > Date.now()) props.onChoose(at);
            else setIsPassed(true);
          }}
        >
          <h2 className="dialog-title" id={titleId}>
            {props.title}
          </h2>
          <p className="later-fields">
            <label>
              Day
              <input
                type="date"
                data-first
                aria-describedby={id}
                min={toFields(Date.now()).day}
                max="9999-12-31"
                value={day}
                onChange={({ target }) => change({ day: target.value })}
              />
            </label>
            <label>
              Time
              <input
                type="time"
                aria-describedby={id}
                value={clock}
                onChange={({ target }) => change({ clock: target.value })}
              />
            </label>
          </p>
          <div id={id}>
            <p role="status">
              {at === undefined
                ? 'Choose a day and a time.'
                : `The message goes ${laterWords(at, Date.now())}.`}
            </p>
            <p className="soft">{laterNote}</p>
          </div>
          {isPassed && (
            <p className="error" role="alert">
              {at === undefined ? 'The day or the time is missing.' : passedText}
            </p>
          )}
          <div className="answers">
            <button type="button" onClick={props.onCancel}>
              Cancel
            </button>
            <button type="submit" className="main-answer">
              {props.yes}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
