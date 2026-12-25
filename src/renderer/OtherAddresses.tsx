import { useEffect, useId, useRef } from 'react';
import type { Address } from '../shared/mail.ts';
import { Icon } from './icons.tsx';

interface OtherAddressesProps {
  addresses: readonly Address[];
  onChange(addresses: Address[]): void;
}

/** More addresses that the user writes from with one account, each with a name of its own. */
export function OtherAddresses({ addresses, onChange }: OtherAddressesProps) {
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  const known = useRef(addresses.length);
  useEffect(() => {
    // The one that was just added is to be filled in.
    if (addresses.length > known.current) {
      list.current?.querySelector<HTMLElement>('li:last-child input')?.focus();
    }
    known.current = addresses.length;
  }, [addresses.length]);
  const change = (at: number, changed: Partial<Address>) =>
    onChange(addresses.map((one, index) => (index === at ? { ...one, ...changed } : one)));
  return (
    <div className="field">
      <span id={id}>Other addresses</span>
      <div className="other-addresses">
        {addresses.length > 0 && (
          <ul ref={list} aria-labelledby={id}>
            {addresses.map(({ name, address }, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two of them can be the same while the user types.
              <li key={at}>
                <input
                  type="text"
                  inputMode="email"
                  aria-label={`Other address ${at + 1}`}
                  placeholder="name@example.com"
                  autoComplete="off"
                  spellCheck={false}
                  value={address}
                  onChange={({ target }) => change(at, { address: target.value })}
                />
                <input
                  type="text"
                  aria-label={`Your name with address ${at + 1}`}
                  placeholder="Your name"
                  maxLength={200}
                  autoComplete="off"
                  value={name}
                  onChange={({ target }) => change(at, { name: target.value })}
                />
                <button
                  type="button"
                  className="quiet"
                  aria-label={`Remove ${address || `address ${at + 1}`}`}
                  onClick={() => onChange(addresses.toSpliced(at, 1))}
                >
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <button type="button" onClick={() => onChange([...addresses, { name: '', address: '' }])}>
          Add Address
        </button>
      </div>
      <p className="note">
        You can choose them in From. The server decides whether it sends mail from them.
      </p>
    </div>
  );
}
