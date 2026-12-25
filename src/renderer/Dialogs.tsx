import {
  type KeyboardEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { folderChoices } from './folders.ts';
import { Icon } from './icons.tsx';
import { focusList } from './MessageList.tsx';
import type { Dialog, MailWindow } from './mailWindow.ts';
import { accountName, inside, messages } from './words.ts';

export function Dialogs({ mail }: { mail: MailWindow }) {
  const dialog = mail.use((state) => state.dialog);
  const accounts = mail.use((state) => state.accounts);
  if (dialog?.kind === 'delete-forever') {
    return (
      <Question
        key="delete-forever"
        title={`Delete ${messages(dialog.count)} forever?`}
        text="They are deleted on the server too. This cannot be undone."
        yes="Delete Forever"
        isDangerous
        answer={dialog.answer}
      />
    );
  }
  if (dialog?.kind === 'create-archive') {
    return (
      <Question
        key="create-archive"
        title="Create an Archive folder?"
        text={`${inside(accountName(accounts, dialog.account))} has no folder for archived messages yet.`}
        yes={dialog.isBusy ? 'Creating…' : 'Create Folder'}
        isBusy={dialog.isBusy}
        error={dialog.error}
        answer={dialog.answer}
      />
    );
  }
  if (dialog?.kind === 'move') return <MoveDialog mail={mail} dialog={dialog} />;
  return null;
}

/** The browser keeps the keyboard inside, and gives it back where it was when the dialog closes. */
function Modal(props: {
  role: 'dialog' | 'alertdialog';
  className: string;
  onCancel(): void;
  children: (titleId: string) => ReactNode;
}) {
  const element = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = element.current;
    dialog?.showModal();
    dialog?.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => {
      dialog?.close();
      if (document.activeElement === document.body) focusList();
    };
  }, []);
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
}

function Question({ title, text, yes, isDangerous, isBusy, error, answer }: QuestionProps) {
  return (
    <Modal role="alertdialog" className="question" onCancel={() => answer(false)}>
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

type Moving = Extract<Dialog, { kind: 'move' }>;

function MoveDialog({ mail, dialog: { account, ids } }: { mail: MailWindow; dialog: Moving }) {
  const folders = mail.use((state) => state.folders[account] ?? []);
  const view = mail.use((state) => state.list?.view);
  const [text, setText] = useState('');
  /** None until the user has typed or pressed an arrow key, so that Return alone moves nothing. */
  const [chosen, setChosen] = useState(-1);
  const listId = useId();
  const from = view?.search ? undefined : view?.folder;
  const targets = folderChoices(folders, from, text);
  const at = Math.min(chosen, targets.length - 1);

  function onKeyDown(event: KeyboardEvent): void {
    const target = targets[at];
    if (event.key === 'ArrowDown') setChosen(Math.min(at + 1, targets.length - 1));
    else if (event.key === 'ArrowUp') setChosen(Math.max(at - 1, 0));
    else if (event.key === 'Enter' && target) void mail.moveInto(target.folder, ids);
    else return;
    event.preventDefault();
  }

  return (
    <Modal role="dialog" className="move" onCancel={mail.closeDialog}>
      {(titleId) => (
        <>
          <h2 className="dialog-title" id={titleId}>
            Move {messages(ids.length)} to
          </h2>
          <input
            data-first
            type="text"
            role="combobox"
            aria-label="Folder"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={targets[at] && `${listId}-${at}`}
            placeholder="Find a folder"
            value={text}
            onChange={({ target }) => {
              setText(target.value);
              setChosen(target.value.trim() ? 0 : -1);
            }}
            onKeyDown={onKeyDown}
          />
          <div id={listId} className="choices" role="listbox" aria-label="Folders">
            {targets.map(({ folder, name, above }, index) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the keys go to the field above.
              // biome-ignore lint/a11y/useFocusableInteractive: the field has the focus and names its active choice.
              <div
                key={folder.path}
                id={`${listId}-${index}`}
                className={index === at ? 'choice is-chosen' : 'choice'}
                role="option"
                aria-selected={index === at}
                ref={(element) => {
                  if (index === at) element?.scrollIntoView({ block: 'nearest' });
                }}
                onClick={() => void mail.moveInto(folder, ids)}
              >
                <Icon name={folder.role ?? 'folder'} />
                <bdi>{name}</bdi>
                {above && <bdi className="above">{above}</bdi>}
              </div>
            ))}
            {targets.length === 0 && <p className="empty">No Folders Found</p>}
          </div>
        </>
      )}
    </Modal>
  );
}
