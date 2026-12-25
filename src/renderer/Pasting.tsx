import { type ClipboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PastingChoices } from '../shared/pasting.ts';
import { cleanPaste } from './cleanPaste.ts';
import { Switch } from './Fields.tsx';
import { pastingSample } from './pastingSample.ts';
import { textToHtml } from './plainText.ts';
import { type SettingsStore, sections } from './settingsWindow.ts';

type Kind = keyof PastingChoices;

const labels: Record<Kind, string> = {
  links: 'Links',
  bulletedLists: 'Bulleted lists',
  numberedLists: 'Numbered lists',
  bold: 'Bold',
  italic: 'Italic',
  underline: 'Underline',
  strikethrough: 'Strikethrough',
  headings: 'Headings',
  quotes: 'Quotes',
  tables: 'Tables',
  pictures: 'Pictures in the text',
  textColor: 'Text color',
  highlight: 'Highlight',
  font: 'Font',
  fontSize: 'Font size',
  spacing: 'Spacing of lines',
  alignment: 'Alignment',
};

const groups: [string, Kind[]][] = [
  ['Links and Lists', ['links', 'bulletedLists', 'numberedLists']],
  ['Letters', ['bold', 'italic', 'underline', 'strikethrough']],
  ['Parts of a Text', ['headings', 'quotes', 'tables', 'pictures']],
  ['Look', ['textColor', 'highlight', 'font', 'fontSize', 'spacing', 'alignment']],
];

interface PastingProps {
  settings: SettingsStore;
  choices: PastingChoices;
}

export function Pasting({ settings, choices }: PastingProps) {
  const [isSaved, setIsSaved] = useState(false);
  return (
    <section className="pasting">
      <div className="columns">
        <div className="scrolls">
          <h1>{sections.pasting}</h1>
          <p className="note">What pasted text keeps. Everything else becomes plain text.</p>
          {groups.map(([name, kinds]) => (
            <fieldset key={name}>
              <legend>{name}</legend>
              {kinds.map((kind) => (
                <Switch
                  key={kind}
                  label={labels[kind]}
                  isOn={choices[kind]}
                  onChange={(isOn) => void settings.change({ pasting: { [kind]: isOn } })}
                />
              ))}
            </fieldset>
          ))}
        </div>
        <Sample choices={choices} />
      </div>
      <div className="actions">
        <button type="button" onClick={() => void settings.resetPasting()}>
          Use Defaults
        </button>
        <span role="status">{isSaved && 'Saved'}</span>
        <button
          type="button"
          onClick={async () => {
            setIsSaved(false);
            setIsSaved(await settings.saveClipboard());
          }}
        >
          Save Clipboard as a Sample…
        </button>
      </div>
    </section>
  );
}

/** Shows what a paste becomes. A cursor can stand in it, because only then can one paste into it. */
function Sample({ choices }: { choices: PastingChoices }) {
  const [own, setOwn] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.replaceChildren(cleanPaste(own ?? pastingSample, choices));
  }, [own, choices]);
  // React's own event of this name does not come for everything that would change the text.
  useEffect(() => {
    const { current } = box;
    const refuse = (event: Event) => event.preventDefault();
    current?.addEventListener('beforeinput', refuse);
    return () => current?.removeEventListener('beforeinput', refuse);
  }, []);

  function onPaste(event: ClipboardEvent): void {
    event.preventDefault();
    const { clipboardData } = event;
    const html = clipboardData.getData('text/html');
    const text = clipboardData.getData('text/plain');
    if (html || text) setOwn(html || textToHtml(text));
  }

  return (
    <div className="sample">
      <p className="sample-head">
        <span>{own === undefined ? 'A sample as it would be pasted' : 'What you pasted'}</span>
        {own !== undefined && (
          <button type="button" className="quiet" onClick={() => setOwn(undefined)}>
            Show the Sample
          </button>
        )}
      </p>
      {/* biome-ignore lint/a11y/useSemanticElements: a text area cannot show formatted text. */}
      <div
        ref={box}
        className="sample-text"
        role="textbox"
        aria-label="How pasted text looks"
        aria-multiline
        aria-readonly
        tabIndex={0}
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        onPaste={onPaste}
      />
      <p className="note">Paste something of your own here to see what becomes of it.</p>
    </div>
  );
}
