import type { SettingsView } from '../shared/settings.ts';
import { Choice, Switch } from './Fields.tsx';
import { type SettingsStore, sections } from './settingsWindow.ts';
import { oneLine } from './words.ts';

interface NotificationsProps {
  settings: SettingsStore;
  view: SettingsView;
}

export function Notifications({
  settings,
  view: { settings: values, accounts },
}: NotificationsProps) {
  const about = values.notifiesAbout ?? 'all';
  const some = typeof about === 'string' ? undefined : about;
  const ids = accounts.map(({ id }) => id);
  return (
    <section className="scrolls">
      <h1>{sections.notifications}</h1>
      <Choice
        label="Notify me of new mail"
        value={some ? 'some' : (about as 'all' | 'none')}
        choices={[
          ['all', 'In all accounts'],
          ['some', 'In these accounts'],
          ['none', 'Never'],
        ]}
        onChange={(chosen) =>
          void settings.change({ notifiesAbout: chosen === 'some' ? ids : chosen })
        }
      >
        This is about mail in the Inbox. Whether macOS shows notifications, and how, is in its own
        settings.
      </Choice>
      {some && (
        <div className="chosen-accounts">
          {accounts.map(({ id, name }) => (
            <Switch
              key={id}
              label={oneLine(name)}
              isOn={some.includes(id)}
              onChange={(isOn) => {
                const others = some.filter((one) => one !== id);
                void settings.change({ notifiesAbout: isOn ? [...others, id] : others });
              }}
            />
          ))}
        </div>
      )}
      <Switch
        label="Show the number of unread messages in the Dock"
        isOn={values.showsUnreadCount ?? true}
        onChange={(showsUnreadCount) => void settings.change({ showsUnreadCount })}
      >
        It counts the Inboxes of all accounts.
      </Switch>
    </section>
  );
}
