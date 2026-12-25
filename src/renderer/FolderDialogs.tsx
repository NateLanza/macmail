import { useState } from 'react';
import type { Account } from '../shared/mail.ts';
import { type FolderDialog, holders } from './folderActions.ts';
import { focusList } from './MessageList.tsx';
import type { MailWindow } from './mailWindow.ts';
import { Modal, Question } from './Question.tsx';
import { accountName, inside, messages, oneLine } from './words.ts';

export function FolderDialogs({ mail, dialog }: { mail: MailWindow; dialog: FolderDialog }) {
  const accounts = mail.use((state) => state.accounts);
  const folders = mail.use((state) => state.folders);
  if (dialog.kind === 'name-folder') return <NameDialog mail={mail} dialog={dialog} />;
  if (dialog.kind === 'delete-folder') {
    const isGmail = folders[dialog.account]?.some(({ role }) => role === 'all') === true;
    return (
      <Question
        // Another one when the server has answered, so that the keyboard begins at Cancel.
        key={dialog.isBusy ? 'looking' : 'delete-folder'}
        title={`Delete the folder “${inside(dialog.folder.name)}”?`}
        text={deletingFolderText(dialog.contents?.count, isGmail)}
        yes="Delete Folder"
        isDangerous
        isBusy={dialog.isBusy}
        answer={dialog.answer}
        afterClosing={focusList}
      />
    );
  }
  return (
    <Question
      key="empty-folder"
      title={dialog.role === 'trash' ? 'Empty Trash?' : 'Empty Junk?'}
      text={emptyingText(dialog.count, dialog.account, accounts)}
      yes={dialog.role === 'trash' ? 'Empty Trash' : 'Empty Junk'}
      isDangerous
      answer={dialog.answer}
      afterClosing={focusList}
    />
  );
}

/** `count` is undefined until the server has said it. */
export function deletingFolderText(count: number | undefined, isGmail: boolean): string {
  if (count === undefined) return 'Asking the server what is in it…';
  if (count === 0) return 'There are no messages in it.';
  const them = count === 1 ? 'It' : 'They';
  const what = `There ${count === 1 ? 'is' : 'are'} ${messages(count)} in it.`;
  if (isGmail) return `${what} ${them} will stay in All Mail.`;
  return `${what} ${them} will be moved to Trash.`;
}

export function emptyingText(
  count: number,
  account: string | undefined,
  accounts: readonly Account[],
): string {
  const where = account === undefined ? 'all accounts' : inside(accountName(accounts, account));
  return `${messages(count)} in ${where} will be deleted forever, on the server too. This cannot be undone.`;
}

type Naming = Extract<FolderDialog, { kind: 'name-folder' }>;

/** Stands between the account and the path in the value of a choice. */
const separator = '\n';

function NameDialog({ mail, dialog }: { mail: MailWindow; dialog: Naming }) {
  const { renamed, isBusy, error } = dialog;
  const accounts = mail.use((state) => state.accounts);
  const folders = mail.use((state) => state.folders);
  const [name, setName] = useState(renamed ? renamed.name : '');
  const [place, setPlace] = useState(dialog.account + separator + dialog.parent);
  const save = () => {
    const [account = '', parent = ''] = place.split(separator);
    if (!isBusy) void mail.nameFolder({ renamed, account, parent }, name);
  };
  return (
    <Modal
      role="dialog"
      className="name-folder"
      onCancel={mail.closeDialog}
      afterClosing={focusList}
    >
      {(titleId) => (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <h2 className="dialog-title" id={titleId}>
            {renamed ? `Rename “${inside(renamed.name)}”` : 'New Folder'}
          </h2>
          <label>
            Name
            <input
              data-first
              type="text"
              value={name}
              autoComplete="off"
              spellCheck={false}
              onFocus={({ target }) => target.select()}
              onChange={({ target }) => setName(target.value)}
            />
          </label>
          {!renamed && (
            <label>
              Location
              <select value={place} onChange={({ target }) => setPlace(target.value)}>
                {accounts.map(({ id, name }) => (
                  <optgroup key={id} label={oneLine(name)}>
                    <option value={id + separator}>{oneLine(name)}</option>
                    {holders(folders[id] ?? []).map((folder) => (
                      <option key={folder.path} value={id + separator + folder.path}>
                        {folder.path.split(folder.delimiter).map(oneLine).join(' › ')}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="answers">
            <button type="button" onClick={mail.closeDialog}>
              Cancel
            </button>
            <button type="submit" className="main-answer" aria-disabled={isBusy}>
              {renamed ? (isBusy ? 'Renaming…' : 'Rename') : isBusy ? 'Creating…' : 'Create'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
