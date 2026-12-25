import { type DragEvent, useEffect, useId, useRef } from 'react';
import { mostBytes, sizeWhenSent } from '../shared/messageSize.ts';
import { editedSignature } from '../shared/signatures.ts';
import { writingCommands } from '../shared/writing.ts';
import { FormatBar, hintOf } from './FormatBar.tsx';
import { Icon } from './icons.tsx';
import { LaterDialog } from './LaterDialog.tsx';
import { LinkQuestion } from './LinkQuestion.tsx';
import { createMessageText } from './messageText.ts';
import { isMac } from './page.ts';
import { Question } from './Question.tsx';
import { Recipients } from './Recipients.tsx';
import { SendMenu } from './SendMenu.tsx';
import { laterChoices } from './sendLater.ts';
import { isShortcut } from './shortcuts.ts';
import { fileSize } from './words.ts';
import { type ListedFile, recipientKinds, type WritingWindow as Writing } from './writingWindow.ts';

export function WritingWindow({ writing }: { writing: Writing }) {
  const isReady = writing.use((state) => state.accounts !== undefined);
  const isBusy = writing.use((state) => state.isBusy || state.isClosing);
  // What is typed before the draft is there would be written over by it.
  const isWaiting = !isReady || isBusy;
  const hasQuestion = writing.use((state) => state.question !== undefined);
  const subject = writing.use((state) => state.subject);
  const isDone = useRef(true);

  useEffect(() => {
    document.title = subject.trim() || 'New Message';
  }, [subject]);

  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      // In a field, the keys for the look of the text have nothing to work on.
      const isInField = event.target instanceof HTMLInputElement;
      const command = writingCommands.find(
        (one) =>
          'shortcut' in one &&
          isShortcut(event, one.shortcut, isMac) &&
          !(isInField && one.menu === 'Format'),
      );
      if (!command) return;
      event.preventDefault();
      writing.carryOut(command.name);
    };
    addEventListener('keydown', pressed);
    return () => removeEventListener('keydown', pressed);
  }, [writing]);

  // Meanwhile nothing in the window can have the keyboard.
  useEffect(() => {
    if (!isWaiting && !isDone.current && document.activeElement === document.body) {
      writing.focusText();
    }
    isDone.current = !isWaiting;
  }, [isWaiting, writing]);

  return (
    <>
      <main
        className="writing"
        inert={isWaiting || hasQuestion}
        aria-busy={isWaiting}
        onDragOver={(event) => {
          if (hasFiles(event)) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          writing.take([...event.dataTransfer.files], false);
        }}
      >
        <Actions writing={writing} />
        <Fields writing={writing} />
        <Format writing={writing} />
        <Notices writing={writing} />
        <Text writing={writing} />
        <Files writing={writing} />
      </main>
      <Questions writing={writing} />
    </>
  );
}

const hasFiles = ({ dataTransfer }: DragEvent) => dataTransfer.types.includes('Files');

function Actions({ writing }: { writing: Writing }) {
  const isBusy = writing.use((state) => state.isBusy);
  return (
    <header className="actions" role="toolbar" aria-label="Message">
      <button
        type="button"
        className="send"
        title={hintOf('send', 'Send')}
        aria-disabled={isBusy}
        onClick={() => writing.carryOut('send')}
      >
        <Icon name="send" />
        {isBusy ? 'Sending…' : 'Send'}
      </button>
      <SendMenu writing={writing} />
      <button
        type="button"
        title={hintOf('attach', 'Attach Files')}
        onClick={() => writing.carryOut('attach')}
      >
        <Icon name="attachment" />
        Attach…
      </button>
      <button type="button" className="last" onClick={() => writing.carryOut('delete-draft')}>
        <Icon name="trash" />
        Delete Draft…
      </button>
    </header>
  );
}

function Fields({ writing }: { writing: Writing }) {
  const accounts = writing.use((state) => state.accounts) ?? [];
  const account = writing.use((state) => state.account);
  const from = writing.use((state) => state.from);
  const shown = writing.use((state) => state.shown);
  const subject = writing.use((state) => state.subject);
  const checksSpelling = writing.use((state) => state.checksSpelling);
  const id = useId();
  const isThere = accounts.some((one) => one.id === account);
  const chosen = accounts.findIndex(
    (one) => one.id === account && one.address.toLowerCase() === from.toLowerCase(),
  );
  return (
    <div className="fields">
      {(accounts.length > 1 || (accounts.length > 0 && chosen === -1)) && (
        <div className="field">
          <label htmlFor={`${id}-from`}>From:</label>
          <select
            id={`${id}-from`}
            value={chosen}
            onChange={({ target }) => {
              const one = accounts[Number(target.value)];
              if (one) writing.setAccount(one.id, one.address);
            }}
          >
            {chosen === -1 && (
              <option value={-1} disabled>
                {isThere ? from : 'Choose an account'}
              </option>
            )}
            {accounts.map(({ id, name, address }, index) => (
              <option key={`${id} ${address}`} value={index}>
                {name ? `${name} <${address}>` : address}
              </option>
            ))}
          </select>
        </div>
      )}
      {recipientKinds.map((kind) => {
        if (kind !== 'to' && !shown[kind]) return null;
        return (
          <div className="field" key={kind}>
            <Recipients writing={writing} kind={kind} />
            {kind === 'to' && (
              <span className="more">
                {!shown.cc && (
                  <button type="button" onClick={() => writing.carryOut('cc')}>
                    Cc
                  </button>
                )}
                {!shown.bcc && (
                  <button type="button" onClick={() => writing.carryOut('bcc')}>
                    Bcc
                  </button>
                )}
              </span>
            )}
          </div>
        );
      })}
      <div className="field">
        <label htmlFor={`${id}-subject`}>Subject:</label>
        <input
          id={`${id}-subject`}
          type="text"
          autoComplete="off"
          spellCheck={checksSpelling}
          value={subject}
          onChange={({ target }) => writing.setSubject(target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            writing.focusText();
          }}
        />
        <SignatureChoice writing={writing} />
      </div>
    </div>
  );
}

/** Which signature the message has. The menu is there when the user has made some. */
function SignatureChoice({ writing }: { writing: Writing }) {
  const { list } = writing.use((state) => state.signatures);
  const signature = writing.use((state) => state.signature);
  const id = useId();
  if (list.length === 0) return null;
  return (
    <span className="signature-choice">
      <label htmlFor={id}>Signature:</label>
      <select
        id={id}
        value={signature}
        onChange={({ target }) => writing.setSignature(target.value)}
      >
        <option value="">None</option>
        {signature === editedSignature && (
          <option value={editedSignature} disabled>
            Edited
          </option>
        )}
        {list.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
          </option>
        ))}
      </select>
    </span>
  );
}

function Format({ writing }: { writing: Writing }) {
  const format = writing.use((state) => state.format);
  return <FormatBar format={format} carryOut={writing.carryOut} />;
}

function Notices({ writing }: { writing: Writing }) {
  const problem = writing.use((state) => state.problem);
  const unsaved = writing.use((state) => state.unsaved);
  return (
    <>
      <div role="alert">
        {problem && (
          <p className="notice">
            <Icon name="warning" />
            <span>{problem}</span>
            <button
              type="button"
              className="quiet"
              aria-label="Dismiss"
              onClick={() => writing.say('')}
            >
              <Icon name="close" />
            </button>
          </p>
        )}
      </div>
      <div role="status">
        {unsaved && !problem && (
          <p className="notice is-quiet">
            <span>The draft is not saved yet. {unsaved}</span>
          </p>
        )}
      </div>
    </>
  );
}

function Text({ writing }: { writing: Writing }) {
  const isStarted = useRef(false);
  return (
    // No script runs in there. The page around it does the editing.
    <iframe
      className="text"
      title="Message text"
      sandbox="allow-same-origin"
      src="writing-text.html"
      onLoad={({ currentTarget }) => {
        // It is loaded once. The address inside a new frame counts as loaded too.
        if (isStarted.current || !currentTarget.contentDocument?.getElementById('text')) return;
        isStarted.current = true;
        void writing.start(createMessageText(currentTarget, writing));
      }}
    />
  );
}

function Files({ writing }: { writing: Writing }) {
  const files = writing.use((state) => state.files);
  const attached = files.filter(({ contentId }) => contentId === null);
  const size = sizeWhenSent(files, 0);
  const isTooLarge = size > mostBytes;
  if (attached.length === 0 && !isTooLarge) return null;
  return (
    <section className="files" aria-label="Attachments">
      {isTooLarge && (
        <p className="too-large" role="alert">
          <Icon name="warning" />
          <span>
            With these files and pictures the message has {fileSize(size)}. The most that can be
            sent is {fileSize(mostBytes)}.
          </span>
        </p>
      )}
      <ul>
        {attached.map((file) => (
          <FileRow key={file.key} file={file} onRemove={() => writing.removeFile(file.key)} />
        ))}
      </ul>
    </section>
  );
}

function FileRow({ file: { name, size }, onRemove }: { file: ListedFile; onRemove(): void }) {
  return (
    <li>
      <Icon name="attachment" />
      <bdi title={name}>{name || 'Attachment'}</bdi>
      <span className="size">{fileSize(size)}</span>
      <button
        type="button"
        className="quiet"
        aria-label={`Remove ${name || 'Attachment'}`}
        onClick={onRemove}
      >
        <Icon name="close" />
      </button>
    </li>
  );
}

const questions = {
  'no-subject': {
    title: 'Send without a subject?',
    text: 'The message has no subject.',
    yes: 'Send',
  },
  'no-files': {
    title: 'Send without an attachment?',
    text: 'Your text speaks of an attachment, but nothing is attached.',
    yes: 'Send',
  },
  delete: {
    title: 'Delete this draft?',
    text: 'It goes to Trash.',
    yes: 'Delete Draft',
  },
} as const;

function Questions({ writing }: { writing: Writing }) {
  const question = writing.use((state) => state.question);
  const isLinkAsked = writing.use((state) => state.isLinkAsked);
  const isLaterAsked = writing.use((state) => state.isLaterAsked);
  if (question) {
    return (
      <Question
        key={question.kind}
        {...questions[question.kind]}
        isDangerous={question.kind === 'delete'}
        answer={question.answer}
        afterClosing={writing.focusText}
      />
    );
  }
  if (isLaterAsked) {
    return (
      <LaterDialog
        title="Send Later"
        time={laterChoices(Date.now()).at(-1)?.at ?? Date.now()}
        yes="Send Later"
        onChoose={writing.sendAt}
        onCancel={writing.closeLaterQuestion}
        afterClosing={writing.focusText}
      />
    );
  }
  if (!isLinkAsked) return null;
  return (
    <LinkQuestion
      link={writing.use.getState().format.link}
      onAnswer={(address) => writing.carryOut('link', address)}
      onCancel={writing.closeLinkQuestion}
      afterClosing={writing.focusText}
    />
  );
}
