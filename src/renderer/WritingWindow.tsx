import { type DragEvent, useEffect, useId, useRef, useState } from 'react';
import { mostBytes, sizeWhenSent } from '../shared/messageSize.ts';
import { writingCommands } from '../shared/writing.ts';
import { FormatBar, hintOf } from './FormatBar.tsx';
import { Icon } from './icons.tsx';
import { readLink } from './links.ts';
import { createMessageText } from './messageText.ts';
import { isMac } from './page.ts';
import { Modal, Question } from './Question.tsx';
import { Recipients } from './Recipients.tsx';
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
        <FormatBar writing={writing} />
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
  const shown = writing.use((state) => state.shown);
  const subject = writing.use((state) => state.subject);
  const id = useId();
  const isThere = accounts.some((one) => one.id === account);
  return (
    <div className="fields">
      {(accounts.length > 1 || (accounts.length > 0 && !isThere)) && (
        <div className="field">
          <label htmlFor={`${id}-from`}>From:</label>
          <select
            id={`${id}-from`}
            value={account}
            onChange={({ target }) => writing.setAccount(target.value)}
          >
            {!isThere && (
              <option value={account} disabled>
                Choose an account
              </option>
            )}
            {accounts.map(({ id, name, address }) => (
              <option key={id} value={id}>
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
          spellCheck
          value={subject}
          onChange={({ target }) => writing.setSubject(target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            writing.focusText();
          }}
        />
      </div>
    </div>
  );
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
  return isLinkAsked ? <LinkQuestion writing={writing} /> : null;
}

function LinkQuestion({ writing }: { writing: Writing }) {
  const [link] = useState(() => writing.use.getState().format.link);
  const [typed, setTyped] = useState(link.replace(/^mailto:/i, ''));
  const [isWrong, setIsWrong] = useState(false);
  const id = useId();
  const finish = () => {
    const address = readLink(typed);
    if (address) writing.carryOut('link', address);
    else setIsWrong(true);
  };
  return (
    <Modal
      role="dialog"
      className="question"
      onCancel={writing.closeLinkQuestion}
      afterClosing={writing.focusText}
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
              <button
                type="button"
                className="other-answer"
                onClick={() => writing.carryOut('link', '')}
              >
                Remove Link
              </button>
            )}
            <button type="button" onClick={writing.closeLinkQuestion}>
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
