import { useId, useRef } from 'react';
import { readingSettings, type Settings } from '../shared/settings.ts';
import { Choice, Switch } from './Fields.tsx';
import { type SettingsStore, sections } from './settingsWindow.ts';

interface ReadingProps {
  settings: SettingsStore;
  values: Settings;
}

export function Reading({ settings, values }: ReadingProps) {
  const { isByConversation, marksRead } = readingSettings(values);
  return (
    <section className="scrolls">
      <h1>{sections.reading}</h1>
      <Switch
        label="Organize by Conversation"
        isOn={isByConversation}
        onChange={(isByConversation) => void settings.change({ isByConversation })}
      >
        The messages of a conversation are one row in the list. The View menu has this too.
      </Switch>
      <Choice
        label="Mark a message as read"
        value={marksRead}
        choices={[
          ['at-once', 'At once'],
          ['after-a-second', 'After a second'],
          ['by-hand', 'Only by hand'],
        ]}
        onChange={(marksRead) => void settings.change({ marksRead })}
      >
        This is about a message that you open.
      </Choice>
      <Choice
        label="Load pictures from the internet"
        value={values.loadsPictures ? 'always' : 'never'}
        choices={[
          ['never', 'Never without asking'],
          ['always', 'Always'],
        ]}
        onChange={(chosen) => void settings.change({ loadsPictures: chosen === 'always' })}
      >
        A picture tells its sender that and when you read the message, and from where. In Junk
        MacMail always asks.
      </Choice>
      <Senders settings={settings} senders={values.picturesFrom ?? []} />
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

/** Those for whom the user has chosen "Always" at a message. */
function Senders({ settings, senders }: { settings: SettingsStore; senders: readonly string[] }) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <div className="senders">
      <h2 id={id} ref={heading} tabIndex={-1}>
        Pictures are always loaded from
      </h2>
      {senders.length === 0 ? (
        <p className="note">Nobody. You can choose “Always” at a message with pictures.</p>
      ) : (
        <ul aria-labelledby={id}>
          {senders.toSorted().map((sender) => (
            <li key={sender}>
              <bdi>{sender}</bdi>
              <button
                type="button"
                aria-label={`Remove ${sender}`}
                onClick={() => {
                  // The button is about to go, and the keyboard with it.
                  heading.current?.focus();
                  const others = senders.filter((one) => one !== sender);
                  void settings.change({ picturesFrom: others });
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
