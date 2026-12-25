import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CallFailure } from '../shared/callError.ts';
import type { DraftFields, Quote } from '../shared/drafts.ts';
import { defaultPasting } from '../shared/pasting.ts';
import { noSignatures } from '../shared/signatures.ts';
import type { WritingBridge, WritingEvent } from '../shared/writing.ts';
import { createWritingWindow, type MessageText } from './writingWindow.ts';

const failure = (code: string, message: string) => ({ code, message }) as CallFailure;

const fields: DraftFields = {
  account: 'a',
  from: { name: 'Me', address: 'me@example.com' },
  to: [{ name: '', address: 'kim@example.com' }],
  cc: [],
  bcc: [],
  subject: 'Plans',
  html: '<p>old</p>',
  text: 'old',
  inReplyTo: null,
  references: [],
};

/** A file that a forwarded message brings along. */
const original = {
  ...{ id: 9, name: 'original.txt', type: 'text/plain', content: new Uint8Array(3) },
  contentId: null,
};

/** A main process that notes what it is asked, and fails or waits when a test wants it to. */
function setUp(changes: Partial<DraftFields> = {}, isForward = false) {
  const calls: string[] = [];
  const saved: DraftFields[] = [];
  const failures = new Map<string, CallFailure>();
  const held = new Map<string, Promise<void>>();
  /** The calls after whose work the engine stops, so that the answer never comes. */
  const lost = new Set<string>();
  /** What the draft has, by the key that the window gave it, and what it was sent with. */
  const inDraft = new Map<string, { id: number; name: string }>();
  const sentWith: string[][] = [];
  let tell: (event: WritingEvent) => void = () => {};
  let nextFile = 1;
  const does = async <T>(name: string, result: T, said = ''): Promise<T> => {
    calls.push(name + said);
    await held.get(name);
    const wrong = failures.get(name);
    if (wrong) throw wrong;
    return result;
  };
  const account = (id: string) => ({ id, name: `Account ${id}`, address: `${id}@example.com` });
  const macmail: WritingBridge = {
    startWriting: async () => ({
      draft: { id: 1, fields: { ...fields, ...changes }, files: isForward ? [original] : [] },
      answer: isForward ? { kind: 'forward', quote: {} as Quote } : null,
      accounts: [account('a'), account('b')],
      pasting: defaultPasting,
      isNew: false,
      link: null,
      signatures: noSignatures,
      checksSpelling: true,
    }),
    saveDraft: async (fields) => {
      await does('saveDraft', undefined, ` ${fields.text}`);
      saved.push(fields);
    },
    addDraftFile: async ({ name }, key) => {
      await does('addDraftFile', undefined, ` ${name}`);
      const file = inDraft.get(key) ?? { id: nextFile++, name };
      inDraft.set(key, file);
      if (lost.has('addDraftFile')) throw failure('engine-stopped', 'The engine stopped.');
      return file.id;
    },
    removeDraftFile: async (id) => {
      await does('removeDraftFile', undefined, ` ${id}`);
      for (const [key, file] of inDraft) if (file.id === id) inDraft.delete(key);
    },
    replaceDraft: async (fields, files) => {
      await does('replaceDraft', undefined, ` ${fields.text}`);
      inDraft.clear();
      return files.map(({ name }) => {
        const id = nextFile++;
        inDraft.set(`${id}`, { id, name });
        return id;
      });
    },
    sendDraft: async () => {
      await does('sendDraft', undefined);
      sentWith.push([...inDraft.values()].map(({ name }) => name));
    },
    sendDraftLater: (at) => does('sendDraftLater', undefined, ` ${at}`),
    deleteDraft: () => does('deleteDraft', undefined),
    suggestPeople: async () => [],
    forgetPerson: (address) => does('forgetPerson', undefined, ` ${address}`),
    paste: () => does('paste', undefined),
    finishSaving: (isSaved) => does('finishSaving', undefined, ` ${isSaved}`),
    writingAccent: async () => '',
    onWritingEvent: (listener) => {
      tell = listener;
      return () => {};
    },
  };
  let words = 'old';
  let used: string[] = [];
  const text: MessageText = {
    load: () => {},
    setComposing: () => {},
    signature: () => '',
    setSignature: () => {},
    read: () => ({ html: `<p>${words}</p>`, text: words, used: new Set(used) }),
    run: vi.fn(),
    focus: () => {},
    insertPicture: async ({ contentId }) => {
      used.push(contentId);
      return true;
    },
  };
  const writing = createWritingWindow(macmail);
  writing.listen();
  return {
    ...{ calls, failures, held, lost, inDraft, sentWith, saved, text, writing },
    /** The next answers of this call wait until what this returns is called. */
    hold(name: string) {
      const { promise, resolve } = Promise.withResolvers<void>();
      held.set(name, promise);
      return () => {
        held.delete(name);
        resolve();
      };
    },
    /** Takes out what the window shows under this name, as its button does. */
    takeOut(name: string) {
      const shown = writing.use.getState().files.find((one) => one.name === name);
      if (!shown) throw new Error(`The window shows no ${name}`);
      writing.removeFile(shown.key);
    },
    start: () => writing.start(text),
    type(more: string) {
      words = more;
      writing.changed();
    },
    removePictures() {
      used = [];
    },
    tell: (event: WritingEvent) => tell(event),
    state: () => writing.use.getState(),
    /** Answers the question that is open. */
    async answer(isYes: boolean) {
      await vi.waitFor(() => expect(writing.use.getState().question).toBeDefined());
      const { question } = writing.use.getState();
      question?.answer(isYes);
      return question?.kind;
    },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const pass = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds);
const file = (name: string, size = 3, type = 'text/plain') =>
  new File([new Uint8Array(size)], name, { type });

test('a change is saved within two seconds, also while the user goes on typing', async () => {
  const { calls, start, type } = setUp();
  await start();
  await pass(10_000);
  expect(calls).toEqual([]);
  for (let count = 0; count < 40; count += 1) {
    type('x'.repeat(count + 1));
    await pass(100);
  }
  const lengths = calls.map((call) => call.replace('saveDraft ', '').length);
  expect(lengths.length).toBeGreaterThanOrEqual(3);
  for (const [index, length] of lengths.entries()) {
    expect(length - (lengths[index - 1] ?? 0)).toBeLessThan(20);
  }
  await pass(2_000);
  expect(calls.at(-1)).toBe(`saveDraft ${'x'.repeat(40)}`);
});

test('a draft that cannot be saved is tried again, and the window says so until then', async () => {
  const { calls, failures, start, state, type } = setUp();
  await start();
  failures.set('saveDraft', failure('failed', 'The disk is full.'));
  type('new');
  await pass(2_000);
  expect(state().unsaved).toBe('The disk is full.');
  failures.clear();
  await pass(3_000);
  expect(state().unsaved).toBe('');
  expect(calls).toEqual(['saveDraft new', 'saveDraft new']);
});

test('nothing is saved twice, and what was undone is saved as nothing', async () => {
  const { calls, start, tell, type } = setUp();
  await start();
  type('new');
  type('old');
  await pass(2_000);
  tell({ type: 'save', isClosing: true });
  await pass(0);
  expect(calls).toEqual(['finishSaving true']);
});

test('closing waits for what is being saved, and says whether all of it is', async () => {
  const { calls, failures, held, start, state, tell, type } = setUp();
  await start();
  let goOn = () => {};
  held.set(
    'saveDraft',
    new Promise((resolve) => {
      goOn = resolve;
    }),
  );
  type('first');
  await pass(1_500);
  type('second');
  tell({ type: 'save', isClosing: true });
  await pass(100);
  expect(calls).toEqual(['saveDraft first']);
  goOn();
  await pass(100);
  expect(calls).toEqual(['saveDraft first', 'saveDraft second', 'finishSaving true']);

  const other = setUp();
  await other.start();
  other.failures.set('saveDraft', failure('failed', 'The disk is full.'));
  other.type('new');
  other.tell({ type: 'save', isClosing: true });
  await pass(0);
  expect(other.calls.at(-1)).toBe('finishSaving false');
  expect(other.state()).toMatchObject({ isBusy: false });
  expect(other.state().problem).toContain(
    'kept open, because its draft is not saved. The disk is full.',
  );
  expect(failures.size).toBe(0);
  expect(state().problem).toBe('');
});

test('a draft that is gone is made anew with its text and its files', async () => {
  const { calls, start, state, tell, type, writing } = setUp();
  await start();
  writing.take([file('a.txt')], false);
  await pass(100);
  type('new');
  tell({ type: 'gone' });
  await pass(100);
  expect(calls).toEqual(['addDraftFile a.txt', 'replaceDraft new']);
  expect(state().problem).toContain('kept, as a new draft');
  // From now on it is a draft like any other, and the file has the id that it has there.
  writing.removeFile(state().files[0]?.key ?? 0);
  type('newer');
  await pass(2_000);
  expect(calls.slice(2)).toEqual(['removeDraftFile 2', 'saveDraft newer']);
});

test('a draft that is gone again while it is made anew is not taken for saved', async () => {
  const { calls, failures, hold, start, state, tell, type } = setUp();
  await start();
  type('new');
  failures.set('saveDraft', failure('message-gone', 'It is gone.'));
  const goOn = hold('replaceDraft');
  tell({ type: 'save', isClosing: true });
  await pass(10);
  type('newer');
  goOn();
  await pass(10);
  expect(calls).toContain('finishSaving false');
  expect(state().unsaved).toBe('Its draft was deleted meanwhile.');
  failures.clear();
  await pass(10_000);
  expect(state().unsaved).toBe('');
  expect(calls.at(-1)).toBe('replaceDraft newer');
});

test('files are saved at once, and in their order', async () => {
  const { calls, start, state, writing } = setUp();
  await start();
  writing.take([file('a.txt', 200_000), file('b.txt')], false);
  await pass(10);
  expect(calls).toEqual(['addDraftFile a.txt', 'addDraftFile b.txt']);
  expect(state().files.map(({ name, size }) => [name, size])).toEqual([
    ['a.txt', 200_000],
    ['b.txt', 3],
  ]);
});

test('a picture for the text goes into it, and is dropped when the text has it no more', async () => {
  const { calls, removePictures, start, state, tell, writing } = setUp();
  await start();
  writing.take([file('dot.png', 3, 'image/png'), file('a.txt')], true);
  writing.take([file('beside.png', 3, 'image/png')], false);
  await pass(10);
  const inText = state().files.map(({ name, contentId }) => [name, contentId !== null]);
  expect(inText).toEqual([
    ['dot.png', true],
    ['a.txt', false],
    ['beside.png', false],
  ]);
  removePictures();
  // Undo can bring it back as long as the window is open.
  tell({ type: 'save', isClosing: false });
  await pass(10);
  expect(calls).not.toContain('removeDraftFile 1');
  tell({ type: 'save', isClosing: true });
  await pass(10);
  expect(calls).toContain('removeDraftFile 1');
});

test('a file that is taken out while it is being saved is not sent', async () => {
  const { hold, inDraft, sentWith, start, state, takeOut, writing } = setUp();
  await start();
  const goOn = hold('addDraftFile');
  writing.take([file('private.pdf'), file('b.txt')], false);
  await pass(10);
  takeOut('private.pdf');
  expect(state().files.map(({ name }) => name)).toEqual(['b.txt']);
  // At once, while the file is still on its way.
  writing.carryOut('send');
  await pass(10);
  goOn();
  await pass(10);
  expect(sentWith).toEqual([['b.txt']]);
  expect(inDraft.size).toBe(1);
});

test('without a further change it is taken out of the draft too', async () => {
  const { hold, inDraft, start, takeOut, writing } = setUp();
  await start();
  const goOn = hold('addDraftFile');
  writing.take([file('private.pdf')], false);
  await pass(10);
  takeOut('private.pdf');
  goOn();
  await pass(10);
  expect([...inDraft.values()]).toEqual([]);
});

test.each(['saveDraft', 'removeDraftFile', 'addDraftFile', 'replaceDraft'])(
  'files that come and go during %s: what the window shows is sent, and nothing else',
  async (name) => {
    const { calls, hold, sentWith, start, state, takeOut, tell, type, writing } = setUp();
    await start();
    writing.take([file('stays.txt'), file('goes.txt'), file('went.txt')], false);
    await pass(10);
    const goOn = hold(name);
    type('new');
    takeOut('went.txt');
    writing.take([file('early.txt')], false);
    if (name === 'replaceDraft') tell({ type: 'gone' });
    await pass(2_000);
    expect(calls.at(-1)).toMatch(new RegExp(`^${name}`));
    takeOut('goes.txt');
    writing.take([file('late.txt')], false);
    await pass(10);
    writing.carryOut('send');
    await pass(10);
    goOn();
    await pass(10);
    const shown = state().files.map(({ name }) => name);
    expect(shown).toEqual(['stays.txt', 'early.txt', 'late.txt']);
    expect(sentWith).toEqual([shown]);
  },
);

test('nothing is sent while a file cannot be taken out of the draft, and it is tried again', async () => {
  const { failures, inDraft, sentWith, start, state, takeOut, writing } = setUp();
  await start();
  writing.take([file('private.pdf')], false);
  await pass(10);
  failures.set('removeDraftFile', failure('failed', 'The disk is full.'));
  takeOut('private.pdf');
  writing.carryOut('send');
  await pass(10);
  expect(state().problem).toBe('The message was not sent. The disk is full.');
  expect(sentWith).toEqual([]);
  failures.clear();
  await pass(3_000);
  expect(state().unsaved).toBe('');
  expect(inDraft.size).toBe(0);
  writing.carryOut('send');
  await pass(10);
  expect(sentWith).toEqual([[]]);
});

test('a picture that is deleted from the text while it is being saved is not sent', async () => {
  const { hold, removePictures, sentWith, start, writing } = setUp();
  await start();
  const goOn = hold('addDraftFile');
  writing.take([file('dot.png', 3, 'image/png')], true);
  await pass(10);
  removePictures();
  writing.carryOut('send');
  await pass(10);
  goOn();
  await pass(10);
  expect(sentWith).toEqual([[]]);
});

test('when the answer for a file is lost, it is in the draft once, or not when it was taken out', async () => {
  const { calls, inDraft, lost, sentWith, start, state, takeOut, writing } = setUp();
  await start();
  lost.add('addDraftFile');
  writing.take([file('a.txt')], false);
  await pass(10);
  expect(state().unsaved).toBe('Mail is not available right now.');
  lost.clear();
  await pass(3_000);
  expect(state().unsaved).toBe('');
  expect(calls).toEqual(['addDraftFile a.txt', 'addDraftFile a.txt']);
  expect(inDraft.size).toBe(1);

  lost.add('addDraftFile');
  writing.take([file('private.pdf')], false);
  await pass(10);
  takeOut('private.pdf');
  lost.clear();
  writing.carryOut('send');
  await pass(10);
  expect(sentWith).toEqual([['a.txt']]);
});

test('while nobody knows whether a file that was taken out is in the draft, nothing is sent', async () => {
  const { failures, lost, sentWith, start, state, takeOut, writing } = setUp();
  await start();
  lost.add('addDraftFile');
  writing.take([file('private.pdf')], false);
  await pass(10);
  takeOut('private.pdf');
  lost.clear();
  // This says nothing about the first time.
  failures.set('addDraftFile', failure('not-saved', 'The disk is full.'));
  for (let count = 0; count < 2; count += 1) {
    writing.carryOut('send');
    await pass(10);
    expect(state().problem).toBe('The message was not sent. The disk is full.');
  }
  failures.clear();
  writing.carryOut('send');
  await pass(10);
  expect(sentWith).toEqual([[]]);
});

test('a file for which there is no room can be taken out, and the rest is saved', async () => {
  const { calls, failures, start, state, takeOut, type, writing } = setUp();
  await start();
  failures.set('addDraftFile', failure('not-saved', 'The draft could not be saved on this Mac.'));
  writing.take([file('huge.bin')], false);
  type('new');
  await pass(10);
  expect(state().unsaved).toContain('could not be saved');
  takeOut('huge.bin');
  await pass(3_000);
  expect(state().unsaved).toBe('');
  expect(calls).toEqual(['addDraftFile huge.bin', 'saveDraft new']);
});

test('to take a file out of a new answer keeps its quote', async () => {
  const { calls, start, state, takeOut } = setUp({}, true);
  await start();
  expect(state().files.map(({ name }) => name)).toEqual(['original.txt']);
  takeOut('original.txt');
  await pass(2_000);
  expect(calls).toEqual(['removeDraftFile 9', 'saveDraft old']);
});

test('questions come once each, before anything is sent', async () => {
  const { answer, calls, start, state, type, writing } = setUp({ subject: ' ' });
  await start();
  type('See the attached file.\n> quote');
  writing.carryOut('send');
  expect(await answer(true)).toBe('no-subject');
  expect(await answer(false)).toBe('no-files');
  await pass(0);
  expect(state().isBusy).toBe(false);
  expect(calls).not.toContain('sendDraft');
  writing.carryOut('send');
  expect(await answer(true)).toBe('no-files');
  await pass(0);
  expect(calls.at(-2)).toMatch(/^saveDraft See/);
  expect(calls.at(-1)).toBe('sendDraft');

  const other = setUp();
  await other.start();
  other.type('my reply\n> the attached file');
  other.writing.carryOut('send');
  await pass(0);
  expect(other.calls.at(-1)).toBe('sendDraft');
});

test('what is sent is always saved first, also when nobody has changed anything', async () => {
  const { calls, failures, start, state, writing } = setUp();
  await start();
  failures.set('saveDraft', failure('failed', 'The disk is full.'));
  writing.carryOut('send');
  await pass(0);
  expect(calls).toEqual(['saveDraft old']);
  expect(state().problem).toBe('The message was not sent. The disk is full.');
  failures.clear();
  failures.set('sendDraft', failure('failed', 'The outbox is full.'));
  writing.carryOut('send');
  // A second click does nothing.
  writing.carryOut('send');
  await pass(0);
  expect(calls.slice(1)).toEqual(['saveDraft old', 'sendDraft']);
  expect(state()).toMatchObject({
    problem: 'The message was not sent. The outbox is full.',
    isBusy: false,
    subject: 'Plans',
  });
});

test('a recipient that is no address is named, and nothing is sent', async () => {
  const { calls, start, state, writing } = setUp();
  await start();
  writing.setTyped('cc', 'Robin, sam@example.com');
  writing.carryOut('send');
  await pass(0);
  expect(state().problem).toBe('“Robin” is not a mail address.');
  // What was typed has become labels.
  expect(state().recipients.cc.map(({ address }) => address)).toEqual(['Robin', 'sam@example.com']);
  writing.finishTyping('bcc', 'a, b, c, d');
  writing.carryOut('send');
  await pass(0);
  expect(state().problem).toBe('“Robin”, “a”, “b” and 2 more are not mail addresses.');
  for (const kind of ['to', 'cc', 'bcc'] as const) {
    while (state().recipients[kind].length > 0) writing.removeRecipient(kind, 0);
  }
  writing.carryOut('send');
  await pass(0);
  expect(state().problem).toBe('The message has no recipient yet.');
  expect(calls).not.toContain('sendDraft');
});

test('what is only typed is in the draft, and Cc cannot be hidden while it is filled', async () => {
  const { saved, start, state, writing } = setUp({ cc: [{ name: '', address: 'a@example.com' }] });
  await start();
  expect(state().shown).toEqual({ cc: true, bcc: false });
  writing.carryOut('cc');
  expect(state().shown.cc).toBe(true);
  writing.removeRecipient('cc', 0);
  writing.carryOut('cc');
  expect(state().shown.cc).toBe(false);
  writing.setTyped('to', 'half');
  writing.setAccount('b');
  await pass(2_000);
  expect(saved.at(-1)).toMatchObject({
    account: 'b',
    from: { name: 'Account b', address: 'b@example.com' },
    to: [
      { name: '', address: 'kim@example.com' },
      { name: '', address: 'half' },
    ],
  });
});

test('a draft is deleted after a question, and is saved before, because Trash gets it', async () => {
  const { answer, calls, start, type, writing } = setUp();
  await start();
  type('new');
  writing.carryOut('delete-draft');
  expect(await answer(false)).toBe('delete');
  await pass(0);
  expect(calls).toEqual([]);
  writing.carryOut('delete-draft');
  expect(await answer(true)).toBe('delete');
  await pass(0);
  expect(calls).toEqual(['saveDraft new', 'deleteDraft']);
});

test('the settings for pasting are those of now', async () => {
  const { start, tell, writing } = setUp();
  await start();
  expect(writing.pasting()).toEqual(defaultPasting);
  tell({ type: 'pasting', pasting: { ...defaultPasting, bold: true } });
  expect(writing.pasting().bold).toBe(true);
});

test('a window that does not close after all can be written in again', async () => {
  const { calls, start, state, tell, type, writing } = setUp();
  await start();
  type('new');
  tell({ type: 'save', isClosing: true });
  await pass(0);
  expect(calls).toEqual(['saveDraft new', 'finishSaving true']);
  expect(state().isClosing).toBe(true);
  writing.carryOut('send');
  await pass(0);
  expect(calls).toHaveLength(2);
  tell({ type: 'stay' });
  expect(state().isClosing).toBe(false);
  // Both at once: the last word counts, although the first takes longer.
  tell({ type: 'save', isClosing: true });
  tell({ type: 'stay' });
  await pass(0);
  expect(state().isClosing).toBe(false);
  writing.carryOut('send');
  await pass(0);
  expect(calls.at(-1)).toBe('sendDraft');
});

test('when the account is removed, the window keeps the text until another is chosen', async () => {
  const { calls, failures, saved, start, state, tell, type, writing } = setUp();
  await start();
  failures.set('replaceDraft', failure('no-such-account', 'There is no such account.'));
  tell({ type: 'gone' });
  tell({ type: 'accounts', accounts: [{ id: 'b', name: '', address: 'b@example.com' }] });
  await pass(0);
  expect(state().problem).toContain('The account of this draft was removed.');
  // Nothing is gained by asking again and again.
  const { length } = calls;
  await pass(60_000);
  expect(calls).toHaveLength(length);
  // It is not closed as if everything was saved.
  tell({ type: 'save', isClosing: true });
  await pass(0);
  expect(calls.at(-1)).toBe('finishSaving false');
  expect(state()).toMatchObject({ isClosing: false, unsaved: 'Its account was removed.' });

  failures.clear();
  writing.setAccount('b');
  type('new');
  await pass(2_000);
  expect(calls.at(-1)).toBe('replaceDraft new');
  expect(state()).toMatchObject({ problem: '', unsaved: '' });
  type('newer');
  await pass(2_000);
  expect(saved.at(-1)).toMatchObject({
    account: 'b',
    from: { name: '', address: 'b@example.com' },
    text: 'newer',
  });
});

test('a message has the name that the user has now, unless it is from another address', async () => {
  const accounts = [{ id: 'a', name: 'New Name', address: 'me@example.com' }];
  const usual = setUp();
  await usual.start();
  usual.tell({ type: 'accounts', accounts });
  usual.writing.carryOut('send');
  await pass(0);
  expect(usual.saved.at(-1)?.from).toEqual({ name: 'New Name', address: 'me@example.com' });
  const from = { name: 'Team', address: 'team@example.com' };
  const other = setUp({ from });
  await other.start();
  other.tell({ type: 'accounts', accounts });
  other.writing.carryOut('send');
  await pass(0);
  expect(other.saved.at(-1)?.from).toEqual(from);
});

test('the notice that a window stays open goes when the draft is saved', async () => {
  const { failures, start, state, tell, type } = setUp();
  await start();
  failures.set('saveDraft', failure('failed', 'The disk is full.'));
  type('new');
  tell({ type: 'save', isClosing: true });
  await pass(0);
  expect(state().problem).toMatch(/^This window was kept open, because its draft is not saved\./);
  failures.clear();
  await pass(3_000);
  expect(state()).toMatchObject({ problem: '', unsaved: '' });
});

test('another address of the account is in From, and when it is removed the usual one is', async () => {
  const usual = { id: 'a', name: 'Me', address: 'me@example.com' };
  const team = { id: 'a', name: 'Team', address: 'team@example.com' };
  const { saved, start, state, tell, writing } = setUp();
  await start();
  tell({ type: 'accounts', accounts: [usual, team] });
  writing.setAccount('a', 'team@example.com');
  await pass(2_000);
  expect(saved.at(-1)?.from).toEqual({ name: 'Team', address: 'team@example.com' });
  expect(state().problem).toBe('');

  tell({ type: 'accounts', accounts: [usual] });
  expect(state().problem).toBe(
    'The address team@example.com was removed. This message is from me@example.com now.',
  );
  await pass(2_000);
  expect(saved.at(-1)?.from).toEqual({ name: 'Me', address: 'me@example.com' });
});
