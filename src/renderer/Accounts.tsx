import { useEffect, useRef } from 'react';
import type { ListedAccount, SettingsView } from '../shared/settings.ts';
import { AccountCheck } from './AccountCheck.tsx';
import { AccountForm } from './AccountForm.tsx';
import { Switch } from './Fields.tsx';
import { Icon } from './icons.tsx';
import { Question } from './Question.tsx';
import { type SettingsStore, sections } from './settingsWindow.ts';
import { oneLine, statusDetails } from './words.ts';

interface AccountsProps {
  settings: SettingsStore;
  view: SettingsView;
}

export function Accounts({ settings, view }: AccountsProps) {
  const page = settings.use((state) => state.page);
  const account = 'id' in page ? view.accounts.find((one) => one.id === page.id) : undefined;
  if (page.kind === 'add') return <AccountForm settings={settings} own={undefined} />;
  if (page.kind === 'change' && account?.own) {
    const { own, status } = account;
    return (
      <AccountForm
        // Asked for again, it goes to the password again.
        key={own.id}
        settings={settings}
        own={own}
        page={page}
        isRefused={status.state === 'sign-in-refused'}
      />
    );
  }
  if (page.kind === 'check' && account) {
    return <AccountCheck key={account.id} settings={settings} account={account} />;
  }
  return <AccountList settings={settings} view={view} />;
}

const states: Record<ListedAccount['status']['state'], string> = {
  connecting: 'Connecting…',
  offline: 'Offline',
  'sign-in-refused': 'Sign-in refused',
  downloading: 'Downloading mail',
  checking: 'Checking for mail',
  'up-to-date': 'Up to date',
};

/** With the reason when something is wrong. */
const stateOf = ({ status }: ListedAccount) =>
  status.state === 'offline' || status.state === 'sign-in-refused'
    ? statusDetails(status)
    : states[status.state];

function AccountList({ settings, view }: AccountsProps) {
  const { accounts, ownCount } = view;
  const { showsDemo } = view.settings;
  const removing = settings.use((state) => state.removing);
  const title = useRef<HTMLHeadingElement>(null);
  const focusTitle = () => title.current?.focus();
  // The page before had the keyboard, and it is gone.
  useEffect(() => {
    if (document.activeElement === document.body) title.current?.focus();
  }, []);
  const kept = ownCount === 1 ? 'Your account is' : `Your ${ownCount} accounts are`;
  return (
    <section className="scrolls">
      <h1 ref={title} tabIndex={-1}>
        {sections.accounts}
      </h1>
      {accounts.length === 0 && <p className="note">There are no accounts yet.</p>}
      <ul className="accounts">
        {accounts.map((account) => {
          const { id, name, address, status, own } = account;
          const isWrong = status.state === 'offline' || status.state === 'sign-in-refused';
          return (
            <li key={id} aria-label={oneLine(name)}>
              <div className="account-text">
                <h2>
                  <bdi>{oneLine(name)}</bdi>
                </h2>
                <p>
                  <bdi>{oneLine(address)}</bdi>
                </p>
                <p className="account-state">
                  {isWrong && <Icon name="warning" />}
                  {stateOf(account)}
                </p>
              </div>
              <div className="account-buttons">
                {own && (
                  <button
                    type="button"
                    onClick={() =>
                      settings.open({
                        kind: 'change',
                        id,
                        isAtPassword: status.state === 'sign-in-refused',
                      })
                    }
                  >
                    Change…
                  </button>
                )}
                <button type="button" onClick={() => settings.openCheck(id)}>
                  Check This Account…
                </button>
                {own && (
                  <button type="button" onClick={() => settings.askToRemove(account)}>
                    Remove…
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={() => settings.open({ kind: 'add' })}>
        Add Account…
      </button>
      <Switch
        label="Show the demo accounts"
        isOn={showsDemo}
        onChange={(showsDemo) => void settings.change({ showsDemo })}
      >
        Two invented accounts to try MacMail with. They are only on this computer.
        {showsDemo && ownCount > 0 && ` ${kept} kept, and shown again when this is off.`}
      </Switch>
      {removing && (
        <Question
          title={`Remove “${oneLine(removing.account.name)}”?`}
          text="Its mail and its password are deleted from this computer. Nothing changes on the server."
          yes={removing.isBusy ? 'Removing…' : 'Remove'}
          isDangerous
          isBusy={removing.isBusy}
          error={removing.error}
          answer={settings.answerRemoval}
          afterClosing={focusTitle}
        />
      )}
    </section>
  );
}
