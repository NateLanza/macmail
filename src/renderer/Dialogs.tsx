import { type KeyboardEvent, useId, useState } from 'react';
import { FolderDialogs } from './FolderDialogs.tsx';
import { folderChoices } from './folders.ts';
import { Icon } from './icons.tsx';
import { LaterDialog } from './LaterDialog.tsx';
import { focusList } from './MessageList.tsx';
import type { Dialog, MailWindow } from './mailWindow.ts';
import { HistoryDialog } from './OutboxPane.tsx';
import type { OutboxWindow } from './outboxWindow.ts';
import { deletingText } from './outboxWords.ts';
import { Modal, Question } from './Question.tsx';
import { accountName, inside, messages } from './words.ts';

export function Dialogs({ mail, outbox }: { mail: MailWindow; outbox: OutboxWindow }) {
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
        afterClosing={focusList}
      />
    );
  }
  if (dialog?.kind === 'deleting-forever-off') {
    return (
      <Question
        key="deleting-forever-off"
        title="Deleting forever is turned off"
        text="Nothing was deleted. You can allow it in Settings, under Reading."
        yes="Open Settings…"
        answer={dialog.answer}
        afterClosing={focusList}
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
        afterClosing={focusList}
      />
    );
  }
  if (dialog?.kind === 'delete-unsent') {
    return (
      <Question
        key="delete-unsent"
        title="Delete this message?"
        text={deletingText(dialog.message)}
        yes="Delete"
        isDangerous
        answer={dialog.answer}
        afterClosing={focusList}
      />
    );
  }
  if (dialog?.kind === 'sending-history') {
    return <HistoryDialog id={dialog.id} outbox={outbox} onClose={mail.closeDialog} />;
  }
  if (dialog?.kind === 'send-later') {
    const { id, nextAt } = dialog.message;
    return (
      <LaterDialog
        title="Choose Another Time"
        time={nextAt ?? Date.now()}
        yes="Change Time"
        onChoose={(at) => {
          mail.closeDialog();
          void outbox.sendLater(id, at);
        }}
        onCancel={mail.closeDialog}
        afterClosing={focusList}
      />
    );
  }
  if (dialog?.kind === 'move') return <MoveDialog mail={mail} dialog={dialog} />;
  if (!dialog) return null;
  return <FolderDialogs mail={mail} dialog={dialog} />;
}

type Moving = Extract<Dialog, { kind: 'move' }>;

function MoveDialog({ mail, dialog: { account, places } }: { mail: MailWindow; dialog: Moving }) {
  const folders = mail.use((state) => state.folders[account] ?? []);
  const [text, setText] = useState('');
  /** None until the user has typed or pressed an arrow key, so that Return alone moves nothing. */
  const [chosen, setChosen] = useState(-1);
  const listId = useId();
  const [first, another] = places;
  const from = another ? undefined : first?.folder;
  const count = places.reduce((sum, { ids }) => sum + ids.length, 0);
  const targets = folderChoices(folders, from, text);
  const at = Math.min(chosen, targets.length - 1);

  function onKeyDown(event: KeyboardEvent): void {
    const target = targets[at];
    if (event.key === 'ArrowDown') setChosen(Math.min(at + 1, targets.length - 1));
    else if (event.key === 'ArrowUp') setChosen(Math.max(at - 1, 0));
    else if (event.key === 'Enter' && target) void mail.moveInto(account, target.folder, places);
    else return;
    event.preventDefault();
  }

  return (
    <Modal role="dialog" className="move" onCancel={mail.closeDialog} afterClosing={focusList}>
      {(titleId) => (
        <>
          <h2 className="dialog-title" id={titleId}>
            Move {messages(count)} to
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
                onClick={() => void mail.moveInto(account, folder, places)}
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
