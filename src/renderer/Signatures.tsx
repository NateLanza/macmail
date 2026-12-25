import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { SettingsView } from '../shared/settings.ts';
import {
  type Signatures as Saved,
  type Signature,
  type SignatureChoice,
  signatureFor,
  signatureLimits,
  withoutSignature,
} from '../shared/signatures.ts';
import { Question } from './Question.tsx';
import { SignatureEditor } from './SignatureEditor.tsx';
import { type SettingsStore, sections } from './settingsWindow.ts';
import { inside } from './words.ts';

interface SignaturesProps {
  settings: SettingsStore;
  view: SettingsView;
}

/** The user's signatures, and which of them the messages from each address begin with. */
export function Signatures({ settings, view }: SignaturesProps) {
  const signatures = settings.use((state) => state.signatures);
  const [open, setOpen] = useState<Signature>();
  const [removing, setRemoving] = useState<Signature>();
  const title = useRef<HTMLHeadingElement>(null);
  const focusTitle = useCallback(() => title.current?.focus(), []);
  if (!signatures) return null;
  const { list, chosen } = signatures;

  if (open) {
    const isNew = !list.some(({ id }) => id === open.id);
    return (
      <SignatureEditor
        settings={settings}
        signature={open}
        isNew={isNew}
        onSave={(saved) => {
          const changed = isNew
            ? [...list, saved]
            : list.map((one) => (one.id === saved.id ? saved : one));
          void settings.saveSignatures({ list: changed, chosen }).then((isSaved) => {
            if (isSaved) setOpen(undefined);
          });
        }}
        onCancel={() => setOpen(undefined)}
      />
    );
  }

  const addresses = view.accounts.flatMap(({ address, own }) => [
    address,
    ...(own?.otherAddresses ?? []).map((other) => other.address),
  ]);
  return (
    <section className="scrolls">
      <Title focus={title} />
      {list.length === 0 && (
        <p className="note">A signature stands below the text of your messages. There is none.</p>
      )}
      <ul className="accounts">
        {list.map((one) => (
          <li key={one.id} aria-label={one.name}>
            <div className="account-text">
              <h2>
                <bdi>{one.name}</bdi>
              </h2>
            </div>
            <div className="account-buttons">
              <button type="button" onClick={() => setOpen(one)}>
                Change…
              </button>
              <button type="button" onClick={() => setRemoving(one)}>
                Remove…
              </button>
            </div>
          </li>
        ))}
      </ul>
      {list.length < signatureLimits.count && (
        <button
          type="button"
          onClick={() => setOpen({ id: crypto.randomUUID(), name: '', html: '' })}
        >
          Add Signature…
        </button>
      )}
      {list.length > 0 && addresses.length > 0 && (
        <table className="chosen-signatures">
          <thead>
            <tr>
              <th scope="col">From</th>
              <th scope="col">New messages</th>
              <th scope="col">Answers and forwarded</th>
            </tr>
          </thead>
          <tbody>
            {addresses.map((address) => (
              <Row
                key={address}
                address={address}
                signatures={signatures}
                onChoose={(choice) =>
                  void settings.saveSignatures({
                    list,
                    chosen: { ...chosen, [address.toLowerCase()]: choice },
                  })
                }
              />
            ))}
          </tbody>
        </table>
      )}
      {removing && (
        <Question
          title={`Remove the signature “${inside(removing.name)}”?`}
          text="Messages that have it already keep it."
          yes="Remove Signature"
          answer={(isYes) => {
            setRemoving(undefined);
            if (isYes) void settings.saveSignatures(withoutSignature(signatures, removing.id));
          }}
          afterClosing={focusTitle}
        />
      )}
    </section>
  );
}

/** Takes the keyboard when the page before had it and is gone. */
function Title({ focus }: { focus: RefObject<HTMLHeadingElement | null> }) {
  useEffect(() => {
    if (document.activeElement === document.body) focus.current?.focus();
  }, [focus]);
  return (
    <h1 ref={focus} tabIndex={-1}>
      {sections.signatures}
    </h1>
  );
}

const uses = [
  ['new', 'Signature for new messages from'],
  ['answer', 'Signature for answers from'],
] as const;

interface RowProps {
  address: string;
  signatures: Saved;
  onChoose(choice: SignatureChoice): void;
}

function Row({ address, signatures, onChoose }: RowProps) {
  const choice = signatures.chosen[address.toLowerCase()] ?? {};
  return (
    <tr>
      <th scope="row">
        <bdi>{address}</bdi>
      </th>
      {uses.map(([use, label]) => (
        <td key={use}>
          <select
            aria-label={`${label} ${address}`}
            value={signatureFor(signatures, address, use)}
            onChange={({ target }) => {
              const { [use]: _, ...other } = choice;
              onChoose(target.value ? { ...other, [use]: target.value } : other);
            }}
          >
            <option value="">None</option>
            {signatures.list.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </td>
      ))}
    </tr>
  );
}
