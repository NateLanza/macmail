import { useId, useState } from 'react';
import { readLink } from './links.ts';
import { Modal } from './Question.tsx';

interface LinkQuestionProps {
  /** The address of the link that is there, or an empty text. */
  link: string;
  /** An empty text takes the link away. */
  onAnswer(address: string): void;
  onCancel(): void;
  afterClosing(): void;
}

export function LinkQuestion(props: LinkQuestionProps) {
  const [link] = useState(props.link);
  const [typed, setTyped] = useState(link.replace(/^mailto:/i, ''));
  const [isWrong, setIsWrong] = useState(false);
  const id = useId();
  const finish = () => {
    const address = readLink(typed);
    if (address) props.onAnswer(address);
    else setIsWrong(true);
  };
  return (
    <Modal
      role="dialog"
      className="question"
      onCancel={props.onCancel}
      afterClosing={props.afterClosing}
    >
      {(titleId) => (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            finish();
          }}
        >
          <h2 className="dialog-title" id={titleId}>
            {link ? 'Change Link' : 'Add Link'}
          </h2>
          <input
            data-first
            type="text"
            aria-label="Address"
            aria-invalid={isWrong}
            aria-describedby={isWrong ? id : undefined}
            placeholder="https://example.com"
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onFocus={({ target }) => target.select()}
            onChange={({ target }) => {
              setTyped(target.value);
              setIsWrong(false);
            }}
          />
          {isWrong && (
            <p className="error" id={id} role="alert">
              This is not the address of a website or a mail address.
            </p>
          )}
          <div className="answers">
            {link && (
              <button type="button" className="other-answer" onClick={() => props.onAnswer('')}>
                Remove Link
              </button>
            )}
            <button type="button" onClick={props.onCancel}>
              Cancel
            </button>
            <button type="submit" className="main-answer">
              {link ? 'Change' : 'Add'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
