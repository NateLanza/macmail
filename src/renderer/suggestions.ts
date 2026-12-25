import { useRef, useState } from 'react';
import type { Address } from '../shared/mail.ts';
import type { RecipientKind, WritingWindow } from './writingWindow.ts';

/** The people who are offered below one field for recipients, and which of them is marked. */
export function useSuggestions(writing: WritingWindow, kind: RecipientKind) {
  const [people, setPeople] = useState<readonly Address[]>([]);
  /** -1 while none is marked. */
  const [at, setAt] = useState(-1);
  /** What was asked for last. An answer to anything before it comes too late. */
  const asked = useRef('');

  function close(): void {
    asked.current = '';
    setPeople([]);
    setAt(-1);
  }

  async function ask(typed: string): Promise<void> {
    if (!typed.trim()) {
      close();
      return;
    }
    asked.current = typed;
    const found = await writing.suggestPeople(typed);
    if (asked.current !== typed) return;
    setPeople(found);
    setAt(-1);
  }

  function choose(one: Address | undefined): void {
    if (one) writing.addRecipient(kind, one);
    close();
  }

  async function forget(one: Address | undefined): Promise<void> {
    if (!one) return;
    const typed = asked.current;
    await writing.forgetPerson(one.address);
    await ask(typed);
  }

  /** Returns whether the key was for the list. */
  function pressed(key: string): boolean {
    if (people.length === 0) return false;
    if (key === 'ArrowDown') setAt(at + 1 < people.length ? at + 1 : -1);
    else if (key === 'ArrowUp') setAt(at < 0 ? people.length - 1 : at - 1);
    else if (key === 'Escape') close();
    else if (at < 0) return false;
    else if (key === 'Enter' || key === 'Tab') choose(people[at]);
    else if (key === 'Delete') void forget(people[at]);
    else return false;
    return true;
  }

  return { people, at, ask, close, choose, forget, pressed };
}
