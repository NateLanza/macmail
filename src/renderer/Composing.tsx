import { useEffect, useId } from 'react';
import type { SettingsView } from '../shared/settings.ts';
import { Switch, Time } from './Fields.tsx';
import { type SettingsStore, sections } from './settingsWindow.ts';
import { oneLine } from './words.ts';

interface ComposingProps {
  settings: SettingsStore;
  view: SettingsView;
}

export function Composing({ settings, view: { settings: values, accounts } }: ComposingProps) {
  const opensMailLinks = settings.use((state) => state.opensMailLinks);
  const id = useId();
  // The answer can change in the settings of the system, or in the question that the system asks.
  useEffect(() => {
    const look = () => void settings.lookAtMailLinks();
    look();
    addEventListener('focus', look);
    return () => removeEventListener('focus', look);
  }, [settings]);
  const chosen = accounts.find((one) => one.id === values.newMessagesFrom)?.id ?? '';
  return (
    <section className="scrolls">
      <h1>{sections.composing}</h1>
      <div className="setting">
        <label htmlFor={`${id}-from`}>New messages come from</label>
        <select
          id={`${id}-from`}
          aria-describedby={`${id}-from-note`}
          value={chosen}
          onChange={({ target }) => void settings.change({ newMessagesFrom: target.value })}
        >
          <option value="">The first account</option>
          {accounts.map((one) => (
            <option key={one.id} value={one.id}>
              {oneLine(one.name)}
            </option>
          ))}
        </select>
        <p id={`${id}-from-note`} className="note">
          This counts where no account is shown. Otherwise they come from the one that is shown.
        </p>
      </div>
      <Time
        label="Time to undo sending"
        value={values.undoSending}
        choices={[0, 5, 10, 20, 30, 60]}
        onChange={(undoSending) => void settings.change({ undoSending })}
      >
        A message waits this long after you send it, and until then you can take it back.
      </Time>
      <Switch
        label="Check spelling while typing"
        isOn={values.checksSpelling ?? true}
        onChange={(checksSpelling) => void settings.change({ checksSpelling })}
      >
        macOS does this, in the languages of its own settings.
      </Switch>
      <div className="setting">
        <span id={`${id}-links`}>Mail links</span>
        <button
          type="button"
          aria-describedby={`${id}-links-note`}
          aria-disabled={opensMailLinks === true}
          onClick={() => {
            if (!opensMailLinks) void settings.takeMailLinks();
          }}
        >
          Use MacMail for Mail Links
        </button>
        <p id={`${id}-links-note`} className="note" role="status">
          {opensMailLinks === undefined
            ? ''
            : opensMailLinks
              ? 'MacMail opens the mail links of websites and other apps.'
              : 'Another app opens the mail links of websites and other apps.'}
        </p>
      </div>
    </section>
  );
}
