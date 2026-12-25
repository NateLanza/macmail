import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { accountKindLabels } from '../shared/accountCheck.ts';
import type { Address } from '../shared/mail.ts';
import {
  type AccountKind,
  accountKinds,
  type MailServer,
  type OwnAccount,
  type SignInProblem,
  whyNotAddresses,
} from '../shared/settings.ts';
import { Switch } from './Fields.tsx';
import { Icon } from './icons.tsx';
import { OtherAddresses } from './OtherAddresses.tsx';
import { passwordHelp, type Servers, serversOf, type ZohoRegion, zohoRegions } from './servers.ts';
import type { AccountPage, SettingsStore } from './settingsWindow.ts';

interface AccountFormProps {
  settings: SettingsStore;
  /** Undefined for a new account. */
  own: OwnAccount | undefined;
  page?: Extract<AccountPage, { kind: 'change' }>;
  isRefused?: boolean;
}

const serverNames = { incoming: 'Server for Reading', outgoing: 'Server for Sending' } as const;

/** Adds an account, or changes one. */
export function AccountForm({ settings, own, page, isRefused }: AccountFormProps) {
  const [kind, setKind] = useState<AccountKind>(own?.kind ?? 'gmail');
  const [zoho, setZoho] = useState<{ region: ZohoRegion; isPaid: boolean }>({
    region: 'com',
    isPaid: false,
  });
  const [servers, setServers] = useState<Servers>(own ?? serversOf(kind, zoho));
  const [isOpen, setIsOpen] = useState(false);
  const [address, setAddress] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState(own?.name ?? '');
  const [senderName, setSenderName] = useState(own?.senderName ?? '');
  const [others, setOthers] = useState<Address[]>(own?.otherAddresses ?? []);
  const [wrongAddress, setWrongAddress] = useState('');
  const [problems, setProblems] = useState<SignInProblem[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const help = passwordHelp[kind];

  useEffect(() => {
    if (page?.isAtPassword) passwordField.current?.focus();
    else form.current?.querySelector<HTMLElement>('input:checked, input[type="text"]')?.focus();
  }, [page]);

  const choose = (kind: AccountKind, changed: Partial<typeof zoho> = {}) => {
    const wanted = { ...zoho, ...changed };
    setKind(kind);
    setZoho(wanted);
    setServers(serversOf(kind, wanted));
    if (kind === 'other') setIsOpen(true);
  };

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (isBusy) return;
    const otherAddresses = others
      .map((one) => ({ name: one.name.trim(), address: one.address.trim() }))
      .filter((one) => one.name || one.address);
    const wrong = whyNotAddresses(own?.address ?? address.trim(), otherAddresses);
    setWrongAddress(wrong);
    if (wrong) return;
    setIsBusy(true);
    setProblems([]);
    const trimmed = (server: MailServer) => ({ ...server, host: server.host.trim() });
    const details = {
      name: name.trim() || own?.address || address.trim(),
      senderName: senderName.trim(),
      // It is left out where there never was one.
      ...(otherAddresses.length > 0 || own?.otherAddresses ? { otherAddresses } : {}),
      incoming: trimmed(servers.incoming),
      outgoing: trimmed(servers.outgoing),
    };
    const found = own
      ? await settings.changeAccount(own.id, details, password || null)
      : await settings.addAccount({ kind, address: address.trim(), ...details }, password);
    setProblems(found);
    setIsBusy(false);
    if (found.some((one) => one.kind === 'wrong-password')) passwordField.current?.select();
  }

  return (
    <form
      ref={form}
      className="scrolls"
      onSubmit={(event) => void save(event)}
      onKeyDown={({ key }) => {
        if (key === 'Escape') settings.open({ kind: 'list' });
      }}
    >
      <h1>{own ? 'Change Account' : 'Add Account'}</h1>
      {own ? (
        <Field label="Address">
          {(id) => (
            <output id={id}>
              <bdi>{own.address}</bdi>
            </output>
          )}
        </Field>
      ) : (
        <div className="field">
          <span id="kind">Type</span>
          <div role="radiogroup" aria-labelledby="kind" className="kinds">
            {accountKinds.map((one) => (
              <label key={one}>
                <input
                  type="radio"
                  name="kind"
                  checked={one === kind}
                  onChange={() => choose(one)}
                />
                {accountKindLabels[one]}
              </label>
            ))}
          </div>
        </div>
      )}
      {!own && kind === 'zoho' && (
        <>
          <Field label="Region">
            {(id) => (
              <select
                id={id}
                value={zoho.region}
                onChange={({ target }) => choose(kind, { region: target.value as ZohoRegion })}
              >
                {Object.entries(zohoRegions).map(([region, label]) => (
                  <option key={region} value={region}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Switch
            label="Paid account of an organization"
            isOn={zoho.isPaid}
            onChange={(isPaid) => choose(kind, { isPaid })}
          />
        </>
      )}
      {!own && (
        <Field label="Address">
          {(id) => (
            <input
              id={id}
              type="text"
              inputMode="email"
              required
              pattern="[^\s@]+@[^\s@]+"
              title="An address such as name@example.com"
              autoComplete="off"
              spellCheck={false}
              value={address}
              onChange={({ target }) => setAddress(target.value)}
            />
          )}
        </Field>
      )}
      <Field
        label={help ? 'App password' : 'Password'}
        note={
          help && (
            <>
              {help.text}{' '}
              <a href={help.address} target="_blank" rel="noreferrer">
                {help.link}
              </a>
            </>
          )
        }
      >
        {(id) => (
          <input
            ref={passwordField}
            id={id}
            type="password"
            required={!own}
            autoComplete="off"
            aria-describedby={`${id}-note`}
            placeholder={own ? 'Unchanged' : ''}
            value={password}
            onChange={({ target }) => setPassword(target.value)}
          />
        )}
      </Field>
      {isRefused && problems.length === 0 && !isBusy && (
        <p className="problem">
          <Icon name="warning" />
          The server refused the password. Enter a new one.
        </p>
      )}
      <Field label="Your name" note="Recipients see it next to your address.">
        {(id) => (
          <input
            id={id}
            type="text"
            maxLength={200}
            autoComplete="off"
            aria-describedby={`${id}-note`}
            value={senderName}
            onChange={({ target }) => setSenderName(target.value)}
          />
        )}
      </Field>
      <OtherAddresses addresses={others} onChange={setOthers} />
      <Field label="Name" note="For the sidebar, such as Work. Only you see it.">
        {(id) => (
          <input
            id={id}
            type="text"
            maxLength={200}
            autoComplete="off"
            aria-describedby={`${id}-note`}
            placeholder={own?.address ?? address.trim()}
            value={name}
            onChange={({ target }) => setName(target.value)}
          />
        )}
      </Field>
      <details open={isOpen} onToggle={({ currentTarget }) => setIsOpen(currentTarget.open)}>
        <summary>Servers</summary>
        {(['incoming', 'outgoing'] as const).map((which) => (
          <Server
            key={which}
            label={serverNames[which]}
            server={servers[which]}
            onChange={(server) => setServers({ ...servers, [which]: server })}
          />
        ))}
      </details>
      <div role="alert">
        {wrongAddress && (
          <p className="problem">
            <Icon name="warning" />
            {wrongAddress}
          </p>
        )}
        {problems.map(({ server, message }) => (
          <p key={server} className="problem">
            <Icon name="warning" />
            <span>
              <strong>{serverNames[server]}:</strong> {message}
            </span>
          </p>
        ))}
      </div>
      <div className="answers">
        <span role="status">{isBusy && 'Signing in to both servers…'}</span>
        <button type="button" onClick={() => settings.open({ kind: 'list' })}>
          Cancel
        </button>
        <button type="submit" className="main-answer" aria-disabled={isBusy}>
          {own ? 'Save' : 'Add Account'}
        </button>
      </div>
    </form>
  );
}

interface FieldProps {
  label: string;
  note?: ReactNode;
  children(id: string): ReactNode;
}

function Field({ label, note, children }: FieldProps) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {note && (
        <p id={`${id}-note`} className="note">
          {note}
        </p>
      )}
    </div>
  );
}

const encryptionNames: Record<MailServer['encryption'], string> = {
  immediate: 'From the start (TLS)',
  starttls: 'STARTTLS',
  none: 'None, only on this computer',
};

interface ServerProps {
  label: string;
  server: MailServer;
  onChange(server: MailServer): void;
}

function Server({ label, server, onChange }: ServerProps) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <Field label="Host">
        {(id) => (
          <input
            id={id}
            type="text"
            required
            pattern="\s*[\w.:\-]+\s*"
            title="A name such as mail.example.com"
            autoComplete="off"
            spellCheck={false}
            value={server.host}
            onChange={({ target }) => onChange({ ...server, host: target.value })}
          />
        )}
      </Field>
      <Field label="Port">
        {(id) => (
          <input
            id={id}
            type="number"
            required
            min={1}
            max={65_535}
            value={server.port || ''}
            onChange={({ target }) => onChange({ ...server, port: target.valueAsNumber || 0 })}
          />
        )}
      </Field>
      <Field label="Encryption">
        {(id) => (
          <select
            id={id}
            value={server.encryption}
            onChange={({ target }) =>
              onChange({ ...server, encryption: target.value as MailServer['encryption'] })
            }
          >
            {Object.entries(encryptionNames).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        )}
      </Field>
    </fieldset>
  );
}
