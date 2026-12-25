import { useCallback, useEffect, useRef, useState } from 'react';
import type { PastingChoices } from '../shared/pasting.ts';
import { isPictureData } from '../shared/pictures.ts';
import { type Signature, signatureLimits } from '../shared/signatures.ts';
import type { WritingCommandName } from '../shared/writing.ts';
import { FormatBar } from './FormatBar.tsx';
import { type Format, plainFormat } from './format.ts';
import { Icon } from './icons.tsx';
import { LinkQuestion } from './LinkQuestion.tsx';
import { askForFiles, readPicture } from './pictures.ts';
import { Quotes } from './quotes.ts';
import type { SettingsStore } from './settingsWindow.ts';
import { readSignature } from './signatureText.ts';
import { TextEditor } from './textEditor.ts';
import { writeMessage } from './writtenHtml.ts';

interface SignatureEditorProps {
  settings: SettingsStore;
  /** What there is so far. */
  signature: Signature;
  isNew: boolean;
  onSave(signature: Signature): void;
  onCancel(): void;
}

const tooLarge =
  'The signature is too large, because every message carries all of it. Use a smaller picture, or a link to one.';

/** A form with the same editor as a message. A picture stays inside the signature. */
export function SignatureEditor(props: SignatureEditorProps) {
  const { settings, signature, isNew, onSave, onCancel } = props;
  const [name, setName] = useState(signature.name);
  const [problem, setProblem] = useState('');
  const [format, setFormat] = useState<Format>(plainFormat);
  const [isLinkAsked, setIsLinkAsked] = useState(false);
  const editor = useRef<TextEditor>(undefined);
  const nameField = useRef<HTMLInputElement>(null);
  const focusText = useCallback(() => editor.current?.focus(), []);

  useEffect(() => nameField.current?.focus(), []);
  // The menu item for undo is for the text while the text has the keyboard.
  useEffect(() => settings.onEdit((edit) => editor.current?.run(edit)), [settings]);

  function start(frame: HTMLIFrameElement): void {
    const text = new TextEditor(frame, {
      pasting: () => settings.use.getState().view?.settings.pasting as PastingChoices,
      onChanged: () => setProblem(''),
      onFormat: setFormat,
      onCommand: (command) => carryOut(command),
      onFiles: (files) => void insert(files),
      keepPicture: (data) => (isPictureData(data) ? data : undefined),
    });
    text.root.ariaLabel = 'Signature';
    text.root.spellcheck = settings.use.getState().view?.settings.checksSpelling ?? true;
    text.load(readSignature(signature.html));
    editor.current = text;
  }

  async function insert(files: readonly File[]): Promise<void> {
    for (const file of files) {
      const picture = file.size < signatureLimits.html ? await readPicture(file) : undefined;
      if (picture) editor.current?.insertPictures([{ name: file.name, ...picture }]);
      else {
        const isTooLarge = file.size >= signatureLimits.html;
        setProblem(isTooLarge ? tooLarge : 'Only a picture can be a part of a signature.');
      }
    }
  }

  function carryOut(command: WritingCommandName, value?: string): void {
    if (command === 'link' && value === undefined) setIsLinkAsked(true);
    else if (command === 'picture') askForFiles(true, (files) => void insert(files));
    else editor.current?.run(command, value);
  }

  function save(): void {
    const { current } = editor;
    if (!current) return;
    const { html, text } = writeMessage(current.root, new Quotes());
    if (!name.trim()) {
      setProblem('The signature needs a name.');
      nameField.current?.focus();
    } else if (!text.trim() && !html.includes('<img')) setProblem('The signature is empty.');
    else if (html.length > signatureLimits.html) setProblem(tooLarge);
    else onSave({ id: signature.id, name: name.trim(), html });
  }

  return (
    <>
      <form
        className="signature-form"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        onKeyDown={({ key }) => {
          if (key === 'Escape') onCancel();
        }}
      >
        <h1>{isNew ? 'Add Signature' : 'Change Signature'}</h1>
        <label className="signature-name">
          Name
          <input
            ref={nameField}
            className="name-of-signature"
            type="text"
            maxLength={signatureLimits.name}
            autoComplete="off"
            value={name}
            onChange={({ target }) => setName(target.value)}
          />
        </label>
        <FormatBar format={format} carryOut={carryOut} />
        {/* As in a window for writing: no script runs in there. */}
        <iframe
          className="signature-text"
          title="Signature"
          sandbox="allow-same-origin"
          src="writing-text.html"
          onLoad={({ currentTarget }) => {
            const isThere = currentTarget.contentDocument?.getElementById('text');
            if (isThere && !editor.current) start(currentTarget);
          }}
        />
        <div role="alert">
          {problem && (
            <p className="problem">
              <Icon name="warning" />
              {problem}
            </p>
          )}
        </div>
        <div className="actions">
          <span />
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="main-answer">
            Save
          </button>
        </div>
      </form>
      {isLinkAsked && (
        <LinkQuestion
          link={format.link}
          onAnswer={(address) => {
            setIsLinkAsked(false);
            if (address || format.link) editor.current?.run('link', address);
          }}
          onCancel={() => setIsLinkAsked(false)}
          afterClosing={focusText}
        />
      )}
    </>
  );
}
