import { type KeyboardEvent, useId } from 'react';
import type { Settings } from '../shared/settings.ts';
import { Accounts } from './Accounts.tsx';
import { Composing } from './Composing.tsx';
import { Switch, Time } from './Fields.tsx';
import { Icon } from './icons.tsx';
import { Pasting } from './Pasting.tsx';
import { Signatures } from './Signatures.tsx';
import { type Section, type SettingsStore, sections } from './settingsWindow.ts';

const names = Object.keys(sections) as Section[];

export function SettingsWindow({ settings }: { settings: SettingsStore }) {
  const section = settings.use((state) => state.section);
  const view = settings.use((state) => state.view);
  const problem = settings.use((state) => state.problem);
  const id = useId();

  function onKeyDown(event: KeyboardEvent): void {
    const at = names.indexOf(section);
    const next = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : Number.NaN;
    const name = names[next];
    if (!name) return;
    event.preventDefault();
    settings.goTo(name);
    document.getElementById(`${id}-${name}`)?.focus();
  }

  return (
    <div className="settings">
      <div
        className="sections"
        role="tablist"
        aria-label="Settings"
        aria-orientation="vertical"
        onKeyDown={onKeyDown}
      >
        {names.map((name) => (
          <button
            key={name}
            id={`${id}-${name}`}
            type="button"
            role="tab"
            aria-selected={name === section}
            aria-controls={`${id}-panel`}
            tabIndex={name === section ? 0 : -1}
            onClick={() => settings.goTo(name)}
          >
            {sections[name]}
          </button>
        ))}
      </div>
      <div
        id={`${id}-panel`}
        className="panel"
        role="tabpanel"
        aria-labelledby={`${id}-${section}`}
      >
        <div role="alert">
          {problem && (
            <p className="problem">
              <Icon name="warning" />
              {problem}
            </p>
          )}
        </div>
        {view && section === 'accounts' && <Accounts settings={settings} view={view} />}
        {view && section === 'checking' && (
          <CheckingMail settings={settings} values={view.settings} />
        )}
        {view && section === 'writing' && <Writing settings={settings} values={view.settings} />}
        {view && section === 'composing' && <Composing settings={settings} view={view} />}
        {view && section === 'signatures' && <Signatures settings={settings} view={view} />}
        {view && section === 'pasting' && (
          <Pasting settings={settings} choices={view.settings.pasting} />
        )}
      </div>
    </div>
  );
}

interface SectionProps {
  settings: SettingsStore;
  values: Settings;
}

function CheckingMail({ settings, values }: SectionProps) {
  return (
    <section className="scrolls">
      <h1>{sections.checking}</h1>
      <Time
        label="Check for mail every"
        value={values.checkEvery}
        choices={[15, 30, 60, 120, 300, 600]}
        onChange={(checkEvery) => void settings.change({ checkEvery })}
      >
        Most servers announce new mail in the Inbox at once. MacMail looks at everything else this
        often.
      </Time>
    </section>
  );
}

function Writing({ settings, values }: SectionProps) {
  return (
    <section className="scrolls">
      <h1>{sections.writing}</h1>
      <Time
        label="Time to undo sending"
        value={values.undoSending}
        choices={[0, 5, 10, 20, 30, 60]}
        onChange={(undoSending) => void settings.change({ undoSending })}
      >
        A message waits this long after you send it, and until then you can take it back.
      </Time>
      <Switch
        label="Allow deleting forever"
        isOn={values.allowsDeletingForever}
        onChange={(allowsDeletingForever) => void settings.change({ allowsDeletingForever })}
      >
        Messages in Trash and Junk can then be deleted forever, on the server too. This is about
        your own accounts. In the demo it is always allowed.
      </Switch>
    </section>
  );
}
