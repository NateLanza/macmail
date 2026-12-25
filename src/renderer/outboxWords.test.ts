import { expect, test } from 'vitest';
import type { OutboxHistory, OutboxMessage, OutboxRecipient } from '../shared/outbox.ts';
import {
  bounceText,
  canUndo,
  choicesFor,
  deletingText,
  doneText,
  failedText,
  historyLines,
  quote,
  recipientText,
  secondsUntil,
  stateAnnouncement,
  stateText,
  whatHappened,
} from './outboxWords.ts';

const now = new Date(2026, 2, 11, 14, 0).getTime();
const minute = 60_000;

const person = (name: string, changes: Partial<OutboxRecipient> = {}): OutboxRecipient => ({
  ...{ name, address: `${name.toLowerCase()}@example.com`, kind: 'to', state: 'open' },
  ...{ words: null, bounce: null },
  ...changes,
});

const message = (changes: Partial<OutboxMessage>): OutboxMessage => ({
  ...{ id: 1, account: 'a', messageId: '<1@example.com>', subject: 'Plans', state: 'waiting' },
  from: { name: '', address: 'alex@example.com' },
  recipients: [person('Kim'), person('Sam')],
  ...{ savedAt: now, nextAt: null, reason: null, isSignInRefused: false, needsAnswer: false },
  ...{ acceptedAt: null, confirmedAt: null, bouncedAt: null, hasNewBounce: false },
  ...changes,
});

const taken = person('Kim', { state: 'accepted' });
const refused = person('Sam', { state: 'refused', words: '550 No' });
const gone = person('Sam', {
  state: 'accepted',
  bounce: { at: now, words: '550 Gone', status: '5.1.1' },
});

test('seconds count down to zero and no further', () => {
  expect([9_001, 1, 0, -5_000].map((rest) => secondsUntil(now + rest, now))).toEqual([10, 1, 0, 0]);
  const at = (rest: number) => stateText(message({ nextAt: now + rest }), now);
  expect(at(8_000)).toBe('Sending in 8 seconds');
  expect(at(900)).toBe('Sending in 1 second');
  expect(at(-900)).toBe('Sending in 0 seconds');
  // Somebody has chosen a time, and does not need to hurry.
  expect(at(5 * minute)).toMatch(/^Sending at 0?2:05/);
  expect(at(24 * 60 * minute)).toMatch(/^Sending at Mar 12, 2026/);
  expect(canUndo(message({ nextAt: now + 5 * minute }), now)).toBe(false);
  expect(canUndo(message({ state: 'retrying', nextAt: now + 1_000 }), now)).toBe(false);
});

test('each state has its words and only what the engine allows', () => {
  const cases: [Partial<OutboxMessage>, RegExp, RegExp, string[]][] = [
    [
      { nextAt: now + 8_000 },
      /^Sending in 8 seconds$/,
      /^This message is sent in 8 seconds\. Until then you can take it back\.$/,
      ['Send Now', 'Edit', 'Delete…'],
    ],
    [{ state: 'sending' }, /^Sending…$/, /being sent/, []],
    [
      { state: 'retrying', nextAt: now + 5 * minute, reason: 'The server did not answer in time.' },
      /^Trying again at .*05.*: the server did not answer in time$/,
      /is not sent yet\. MacMail tries again at /,
      ['Send Now', 'Edit', 'Delete…'],
    ],
    [
      { state: 'retrying', nextAt: now, reason: '450 Later', recipients: [taken, person('Sam')] },
      /^Trying again now: “450 Later”$/,
      /^This message was sent to Kim, but not to Sam yet\. MacMail tries again now\.$/,
      ['Send to the Others Again', 'Edit', 'Delete…'],
    ],
    [{ state: 'unclear' }, /^Looking whether it was sent$/, /is looking in Sent/, []],
    [
      { state: 'unclear', needsAnswer: true },
      /^Needs your answer: did it arrive\?$/,
      /please say what to do/,
      ['Send Again', 'Mark as Sent', 'Delete…'],
    ],
    [
      { state: 'needs-attention', reason: '550 No', recipients: [taken, refused] },
      /^Needs your attention: “550 No”$/,
      /^This message was sent to Kim, but not to Sam\.$/,
      ['Send to the Others Again', 'Edit', 'Delete…'],
    ],
    [
      { state: 'needs-attention', isSignInRefused: true },
      /the sign-in was refused$/,
      /refused the name or password/,
      ['Send Now', 'Edit', 'Delete…'],
    ],
    [{ state: 'accepted', recipients: [taken] }, /^Sent$/, /no copy of it in Sent so far/, []],
    [{ state: 'confirmed', recipients: [taken] }, /^Sent$/, /^This message was sent\.$/, []],
    [
      { state: 'confirmed', recipients: [taken, gone] },
      /^Not delivered to Sam$/,
      /but a report came back: not delivered to Sam\.$/,
      [],
    ],
    [
      { state: 'given-up', recipients: [taken, refused] },
      /^Not sent to Sam$/,
      /You decided not to send it to Sam\.$/,
      [],
    ],
  ];
  for (const [changes, state, sentence, labels] of cases) {
    const one = message(changes);
    expect(stateText(one, now)).toMatch(state);
    expect(whatHappened(one, now)).toMatch(sentence);
    expect(choicesFor(one).map(({ label }) => label)).toEqual(labels);
    // Nothing that a screen reader is told changes with the time alone, and "unclear" is our word.
    expect(stateAnnouncement(one)).not.toMatch(/second|\d:\d/);
    expect(`${stateText(one, now)} ${whatHappened(one, now)}`).not.toMatch(/unclear/i);
  }
});

test('each recipient has what the server said about them', () => {
  const sending = message({ state: 'needs-attention' });
  expect([taken, refused, gone, person('Lee')].map((one) => recipientText(one, sending))).toEqual([
    ...['Taken by the server', 'Refused by the server', 'Not delivered', 'Not sent yet'],
  ]);
  expect(recipientText(person('Lee'), message({ state: 'unclear' }))).toBe('Not known');
  expect(bounceText(message({ bouncedAt: now }))).toBe('Not delivered to everybody');
  expect(bounceText(message({}))).toBeUndefined();
});

test('the words of a server are quoted, on one line and not longer than a sentence', () => {
  expect(quote('550-5.1.1 No\r\n550 such person')).toBe(
    'The server said: “550-5.1.1 No 550 such person”',
  );
  expect(quote(`450 ${'x'.repeat(5_000)}`).length).toBeLessThan(330);
  // A sign that turns the writing around ends with the words.
  expect(quote('550 \u202eabc')).toBe('The server said: “\u2068550 \u202eabc\u2069”');
  expect(quote('The connection to the server was lost.')).toBe(
    'The connection to the server was lost.',
  );
});

test('the history has attempts and later events in the order in which they happened', () => {
  const history: OutboxHistory = {
    message: message({
      ...{ state: 'confirmed', savedAt: now, confirmedAt: now + 30, bouncedAt: now + 50 },
      recipients: [taken, { ...gone, bounce: { at: now + 40, words: '550 Gone', status: null } }],
    }),
    attempts: [
      {
        ...{ startedAt: now + 10, endedAt: now + 11, reached: 'connecting', result: 'failed' },
        ...{ recipients: [], words: 'No network.' },
      },
      {
        ...{ startedAt: now + 20, endedAt: now + 21, reached: 'answered', result: 'accepted' },
        recipients: [
          { address: 'kim@example.com', answer: 'taken', words: null },
          { address: 'sam@example.com', answer: null, words: null },
        ],
        words: '250 OK',
      },
    ],
  };
  const lines = historyLines(history);
  expect(lines.map(({ at, text, words }) => [at - now, text, words])).toEqual([
    [0, 'You pressed Send', null],
    [10, 'The server could not be reached', 'No network.'],
    [20, 'The server took the message for some', '250 OK'],
    [30, 'A copy is in Sent', null],
    [40, 'A report came back: not delivered to Sam', '550 Gone'],
    [50, 'A report came back: the message was not delivered to everybody', null],
  ]);
  expect(lines[2]?.recipients).toEqual([
    { address: 'kim@example.com', text: 'address accepted', words: null },
  ]);
});

test('a message for later says when it goes, can get another time, and is not undone', () => {
  const at = new Date(2026, 2, 12, 8, 0).getTime();
  const later = message({ nextAt: at, plannedAt: at });
  expect(stateText(later, now)).toMatch(/^Sending on Thursday at 0?8:00/);
  expect(whatHappened(later, now)).toContain('only while the Mac is awake and MacMail is open');
  expect(choicesFor(later).map(({ label }) => label)).toEqual([
    'Send Now',
    'Choose Another Time…',
    'Edit',
    'Delete…',
  ]);
  expect(canUndo(later, at - 1_000)).toBe(false);
  // Once it was tried, it is as every other message.
  const tried = { ...later, state: 'retrying' as const };
  expect(choicesFor(tried).map(({ action }) => action)).not.toContain('send-later');
});

test('nobody is told that a message was not sent when an earlier try may have arrived', () => {
  const open = person('Sam');
  const nobody = {};
  const some = { recipients: [taken, open] };
  const states: Partial<OutboxMessage>[] = [
    { state: 'retrying', nextAt: now, reason: 'The server did not answer in time.' },
    { state: 'needs-attention', reason: '550 No' },
    { state: 'needs-attention', isSignInRefused: true },
    { state: 'given-up' },
  ];
  for (const state of states) {
    for (const who of [nobody, some]) {
      const one = message({ ...state, ...who, mayHaveArrived: true });
      expect(whatHappened(one, now)).toMatch(
        /An earlier try may have arrived, but its answer is missing\.$/,
      );
      const all = [stateText(one, now), whatHappened(one, now), stateAnnouncement(one)];
      all.push(failedText(one), recipientText(open, one), deletingText(one));
      all.push(doneText('edit', one) ?? '');
      expect(all.join('\n')).not.toMatch(/not sent|not send it to|could not be sent|will not get/i);
      expect(recipientText(open, one)).toBe('Not known');
      expect(deletingText(one)).toMatch(/An earlier try may have/);
      const risky = choicesFor(one).filter(({ risk }) => risk);
      expect(risky.map(({ action }) => action)).toEqual(
        state.state === 'given-up' ? [] : ['send-now', 'edit'],
      );
    }
  }
  const [retrying] = states;
  const again = { ...retrying, mayHaveArrived: true } as const;
  expect(whatHappened(message({ ...again, ...some }), now)).toMatch(
    /^This message was sent to Kim\. MacMail tries again now to send it to Sam\. An earlier/,
  );
  expect(deletingText(message({ ...again, ...some }))).toBe(
    'It was sent to Kim already. An earlier try may have reached Sam too. MacMail does not send it again.',
  );
  expect(deletingText(message(again))).toBe(
    'An earlier try may have arrived. MacMail does not send it again. A copy goes to Trash.',
  );

  // And of every other one it is still said.
  const plain = message({ ...retrying });
  expect(deletingText(plain)).toBe('It is not sent to anybody. A copy goes to Trash.');
  expect(deletingText(message({ ...retrying, ...some }))).toBe(
    'It was sent to Kim already. Sam will not get it.',
  );
  expect(doneText('edit', plain)).toBe('Not sent. The message is a draft again.');
  expect(failedText(plain)).toBe('Not sent to Kim and Sam yet. It is in the Outbox.');
});
