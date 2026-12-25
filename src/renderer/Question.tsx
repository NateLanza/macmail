import { type ReactNode, useId, useLayoutEffect, useRef } from 'react';

/** The browser keeps the keyboard inside, and gives it back where it was when the dialog closes. */
export function Modal(props: {
  role: 'dialog' | 'alertdialog';
  className: string;
  onCancel(): void;
  /** Finds a place for the keyboard when the one it had is gone. */
  afterClosing(): void;
  children: (titleId: string) => ReactNode;
}) {
  const element = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { afterClosing } = props;
  useLayoutEffect(() => {
    const dialog = element.current;
    dialog?.showModal();
    dialog?.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => {
      dialog?.close();
      if (document.activeElement === document.body) afterClosing();
    };
  }, [afterClosing]);
  return (
    <dialog
      ref={element}
      role={props.role}
      className={props.className}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        props.onCancel();
      }}
    >
      {props.children(titleId)}
    </dialog>
  );
}

interface QuestionProps {
  title: string;
  text: string;
  yes: string;
  isDangerous?: boolean;
  isBusy?: boolean;
  error?: string;
  answer(isYes: boolean): void;
  afterClosing(): void;
}

export function Question(props: QuestionProps) {
  const { title, text, yes, isDangerous, isBusy, error, answer, afterClosing } = props;
  return (
    <Modal
      role="alertdialog"
      className="question"
      onCancel={() => answer(false)}
      afterClosing={afterClosing}
    >
      {(titleId) => (
        <>
          <h2 className="dialog-title" id={titleId}>
            {title}
          </h2>
          <p>{text}</p>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="answers">
            <button type="button" data-first={isDangerous} onClick={() => answer(false)}>
              Cancel
            </button>
            <button
              type="button"
              className={isDangerous ? 'dangerous' : 'main-answer'}
              data-first={isDangerous ? undefined : true}
              aria-disabled={isBusy}
              onClick={() => {
                if (!isBusy) answer(true);
              }}
            >
              {yes}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
