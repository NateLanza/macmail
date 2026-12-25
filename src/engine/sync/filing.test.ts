import { afterEach, beforeEach, expect, test } from 'vitest';
import { startGmailFake } from '../../fakes/gmail.ts';
import {
  type FakeMessage,
  type FakeOptions,
  type FakeServer,
  startServer,
} from '../../fakes/server.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import type { ChangeFailedEvent, MailAction } from '../../shared/mail.ts';
import { MissingFolderError } from '../mailEngine.ts';
import { Bench, commands, manyMails, rawMail, settle, startTime, until } from '../testing.ts';

let bench: Bench;
let fakes: FakeServer[];
let failures: ChangeFailedEvent[];
beforeEach(() => {
  bench = new Bench();
  fakes = [];
  failures = [];
  bench.engine.on('change-failed', (event) => failures.push(event));
});
afterEach(async () => {
  // Either would also remove what another mail program has marked as deleted.
  for (const fake of fakes) {
    const sent = commands(fake);
    expect(sent).not.toContain('EXPUNGE');
    expect(sent).not.toContain('CLOSE');
  }
  await bench.close();
});

const now = () => bench.clock.now();

const gmail = {
  kind: 'gmail',
  starting: startGmailFake,
  archive: '[Gmail]/All Mail',
  trash: '[Gmail]/Trash',
  junk: '[Gmail]/Spam',
} as const;
const zoho = {
  kind: 'zoho',
  starting: (options: FakeOptions) => startZohoFake({ ...options, archive: true }),
  archive: 'Archive',
  trash: 'Trash',
  junk: 'Spam',
} as const;
type Provider = typeof gmail | typeof zoho;
/** Folders for moving to that both have: a label on Gmail, and an ordinary folder on Zoho. */
const other = 'Templates';

const later = '$TAG NO [UNAVAILABLE] Later\r\n';

const mail = (subject: string, folders: string[], flags: string[] = ['\\Seen']): FakeMessage => ({
  folders,
  raw: rawMail(subject),
  date: startTime - 60_000,
  flags,
});

async function begin(provider: Provider, messages: FakeMessage[], port = 0): Promise<FakeServer> {
  const all = [mail('Stays', ['INBOX']), mail('Elsewhere', [other]), ...messages];
  const starting = provider.starting({ now, mail: all, idle: false, port });
  const fake = await bench.fake(starting);
  fakes.push(fake);
  bench.start(provider.kind, fake);
  await bench.upToDate(provider.kind);
  return fake;
}

const subjectOf = (raw: unknown) => /^Subject: (.*)$/m.exec(String(raw))?.[1]?.trim() ?? '';

type Everything = Record<string, string[]>;

/** Every message of every folder on the server, with the marks a user can see. */
function onServer(fake: FakeServer): Everything {
  const found: Everything = {};
  for (const { path, selectable } of fake.control.listMailboxes()) {
    if (!selectable) continue;
    const messages = fake.control
      .listMessages(path, { raw: true })
      .filter(({ flags }) => !flags.includes('\\Deleted'))
      .map(({ raw, flags }) =>
        describe(subjectOf(raw), !flags.includes('\\Seen'), flags.includes('\\Flagged')),
      );
    if (messages.length > 0) found[path] = messages.sort();
  }
  return found;
}

const describe = (subject: string, unread: boolean, flagged: boolean) =>
  `${subject}${unread ? ' unread' : ''}${flagged ? ' flagged' : ''}`;

/** The same as the user sees it. The counts have to agree with the messages. */
function inApp(kind: string): Everything {
  const found: Everything = {};
  for (const { path, total, unread, selectable } of bench.engine.folders(kind)) {
    if (!selectable) continue;
    const page = bench.engine.page(kind, path, 0, 1000);
    expect(page.total, path).toBe(page.messages.length);
    expect({ path, total, unread }).toEqual({
      path,
      total: page.messages.length,
      unread: page.messages.filter((message) => message.unread).length,
    });
    const messages = page.messages.map((message) =>
      describe(message.subject, message.unread, message.flagged),
    );
    if (messages.length > 0) found[path] = messages.sort();
  }
  return found;
}

/** The folders that hold a message, and how it is marked there. */
function placesOf(everything: Everything, subject: string): Record<string, string> {
  const places: Record<string, string> = {};
  for (const [path, messages] of Object.entries(everything)) {
    for (const message of messages) {
      if (message === subject || message.startsWith(`${subject} `)) {
        places[path] = message.slice(subject.length).trim();
      }
    }
  }
  return places;
}

function idsOf(kind: string, path: string, subjects?: string[]): number[] {
  return bench.engine
    .page(kind, path, 0, 1000)
    .messages.filter(({ subject }) => !subjects || subjects.includes(subject))
    .map(({ id }) => id);
}

function act(kind: string, path: string, subjects: string[], action: MailAction): string {
  const ids = idsOf(kind, path, subjects);
  expect(ids.length).toBeGreaterThanOrEqual(subjects.length);
  return bench.engine.act(kind, path, ids, action);
}

/** Every change is made, because changes come before a check, and the check has seen it. */
const carriedOut = (kind: string) => bench.nextCheck(kind);

async function restartFake(provider: Provider, fake: FakeServer, state = fake.snapshot()) {
  const again = provider.starting({ now, state, idle: false, port: fake.port });
  const started = await bench.fake(again);
  fakes.push(started);
  return started;
}

/** Lets the wait before the next attempt pass. */
async function reconnect(kind: string): Promise<void> {
  await until(() => {
    if (bench.state(kind) === 'offline') bench.clock.advance(300_000);
    return bench.state(kind) === 'up-to-date';
  });
}

/** Reads without a pause and notes every different answer. */
async function watch(kind: string, subject: string, work: () => Promise<void>): Promise<string[]> {
  const seen = new Set<string>();
  let isWatching = true;
  const look = () => {
    const counts = bench.engine
      .folders(kind)
      .map(({ path, total, unread }) => [
        path,
        total,
        unread,
        bench.engine.page(kind, path, 0, 1).total,
      ]);
    seen.add(JSON.stringify([placesOf(inApp(kind), subject), counts]));
  };
  look();
  const watching = (async () => {
    while (isWatching) {
      look();
      await new Promise((resolve) => setImmediate(resolve));
    }
  })();
  await Promise.all([watching, work().finally(() => (isWatching = false))]);
  return [...seen];
}

for (const provider of [gmail, zoho]) {
  const { kind, archive, trash, junk } = provider;
  const isGmail = kind === 'gmail';
  /** On Gmail a message outside Trash and Junk is in All Mail as well. */
  const inAll = (places: Record<string, string>, marks = '') =>
    isGmail
      ? {
          ...places,
          [archive]: marks,
          ...(marks.includes('flagged') ? { '[Gmail]/Starred': marks } : {}),
        }
      : places;

  const cases: [MailAction, string, Record<string, string>, string?][] = [
    [{ type: 'read' }, 'INBOX', inAll({ INBOX: '' })],
    [{ type: 'flag' }, 'INBOX', inAll({ INBOX: 'unread flagged' }, 'unread flagged')],
    [{ type: 'move', to: other }, 'INBOX', inAll({ [other]: 'unread' }, 'unread')],
    [{ type: 'archive' }, 'INBOX', { [archive]: 'unread' }],
    [{ type: 'trash' }, 'INBOX', { [trash]: 'unread' }],
    [{ type: 'junk' }, 'INBOX', { [junk]: 'unread' }],
    [{ type: 'not-junk' }, junk, inAll({ INBOX: 'unread' }, 'unread')],
  ];
  for (const [action, path, expected] of cases) {
    test(`${kind}: ${action.type} and its undo show at once and reach the server`, async () => {
      const fake = await begin(provider, [mail('One', [path], [])]);
      const before = onServer(fake);
      const [id = 0] = idsOf(kind, path, ['One']);
      const undo = act(kind, path, ['One'], action);
      expect(placesOf(inApp(kind), 'One')).toEqual(expected);
      await carriedOut(kind);
      expect(placesOf(onServer(fake), 'One')).toEqual(expected);
      expect(inApp(kind)).toEqual(onServer(fake));
      expect(bench.engine.message(id)).toMatchObject({ subject: 'One', downloaded: true });

      expect(bench.engine.undo(undo)).toBe(true);
      expect(inApp(kind)).toEqual(before);
      await carriedOut(kind);
      expect(onServer(fake)).toEqual(before);
      expect(inApp(kind)).toEqual(before);
      expect(bench.engine.message(id)).toMatchObject({ subject: 'One', downloaded: true });
      expect(bench.engine.undo(undo)).toBe(false);
      expect(failures).toEqual([]);
    });
  }

  test(`${kind}: unread and unflag reach the server`, async () => {
    const fake = await begin(provider, [mail('One', ['INBOX'], ['\\Seen', '\\Flagged'])]);
    act(kind, 'INBOX', ['One'], { type: 'unread' });
    act(kind, 'INBOX', ['One'], { type: 'unflag' });
    const expected = inAll({ INBOX: 'unread' }, 'unread');
    expect(placesOf(inApp(kind), 'One')).toEqual(expected);
    await carriedOut(kind);
    expect(placesOf(onServer(fake), 'One')).toEqual(expected);
    expect(inApp(kind)).toEqual(onServer(fake));
  });

  test(`${kind}: what is done without a connection survives a restart and is made later`, async () => {
    const names = ['Read', 'Flag', 'Move', 'Archive', 'Trash', 'Junk', 'Undone', 'Again'];
    const fake = await begin(
      provider,
      names.map((name) => mail(name, ['INBOX'], [])),
    );
    const state = JSON.parse(JSON.stringify(fake.snapshot()));
    await fake.stop();
    await until(() => bench.state(kind) === 'offline');
    act(kind, 'INBOX', ['Read'], { type: 'read' });
    act(kind, 'INBOX', ['Flag'], { type: 'flag' });
    act(kind, 'INBOX', ['Move'], { type: 'move', to: other });
    act(kind, 'INBOX', ['Archive'], { type: 'archive' });
    act(kind, 'INBOX', ['Trash'], { type: 'trash' });
    act(kind, 'INBOX', ['Junk'], { type: 'junk' });
    bench.engine.undo(act(kind, 'INBOX', ['Undone'], { type: 'trash' }));
    act(kind, 'INBOX', ['Again'], { type: 'move', to: other });
    act(kind, other, ['Again'], { type: 'flag' });
    act(kind, other, ['Again'], { type: 'trash' });
    const expected = inApp(kind);
    expect(placesOf(expected, 'Again')).toEqual({ [trash]: 'unread flagged' });
    expect(placesOf(expected, 'Undone')).toEqual(inAll({ INBOX: 'unread' }, 'unread'));

    await bench.restart();
    bench.engine.on('change-failed', (event) => failures.push(event));
    expect(inApp(kind)).toEqual(expected);
    bench.start(kind, fake);
    await until(() => bench.state(kind) === 'offline');
    expect(inApp(kind)).toEqual(expected);

    const again = await restartFake(provider, fake, state);
    await reconnect(kind);
    expect(onServer(again)).toEqual(expected);
    expect(inApp(kind)).toEqual(expected);
    expect(failures).toEqual([]);
  });

  test(`${kind}: waiting changes find their messages after all numbers are new`, async () => {
    const names = ['Trash', 'Move', 'Flag'];
    const fake = await begin(provider, [
      ...names.map((name) => mail(name, ['INBOX'])),
      ...manyMails(20),
    ]);
    const ids = names.map((name) => idsOf(kind, 'INBOX', [name])[0] ?? 0);
    const state = fake.snapshot();
    const before = onServer(fake);
    await fake.stop();
    await until(() => bench.state(kind) === 'offline');
    act(kind, 'INBOX', ['Trash'], { type: 'trash' });
    act(kind, 'INBOX', ['Move'], { type: 'move', to: other });
    act(kind, 'INBOX', ['Flag'], { type: 'flag' });
    const expected = inApp(kind);

    const again = await restartFake(provider, fake, state);
    for (const path of Object.keys(before)) {
      again.control.resetUidValidity(path, { uids: 'shuffle', seed: 3 });
    }
    const seen = await watch(kind, 'Move', () => reconnect(kind));
    expect(seen).toHaveLength(1);
    expect(onServer(again)).toEqual(expected);
    expect(inApp(kind)).toEqual(expected);
    const three = (everything: Everything) =>
      Object.values(everything)
        .flat()
        .filter((message) => !names.some((name) => message.startsWith(name)));
    expect(three(onServer(again)).sort()).toEqual(three(before).sort());
    expect(failures).toEqual([]);
    // They are still the same messages to the app.
    for (const id of ids) expect(bench.engine.message(id)).toBeDefined();
  });

  test(`${kind}: deleting forever removes exactly the chosen messages`, async () => {
    const names = ['One', 'Two', 'Marked', 'Four'];
    const fake = await begin(
      provider,
      names.map((name) => mail(name, [trash])),
    );
    const uid = fake.control
      .listMessages(trash, { raw: true })
      .find(({ raw }) => subjectOf(raw) === 'Marked')?.uid;
    fake.control.setFlags(trash, [uid ?? 0], ['\\Deleted'], 'add');
    await bench.nextCheck(kind);
    expect(placesOf(inApp(kind), 'Marked')).toEqual({});
    const undo = act(kind, trash, ['One', 'Four'], { type: 'delete-forever' });
    expect(inApp(kind)[trash]).toEqual(['Two']);
    await carriedOut(kind);
    const left = fake.control.listMessages(trash, { raw: true }).map(({ raw }) => subjectOf(raw));
    expect(left.sort()).toEqual(['Marked', 'Two']);
    expect(inApp(kind)).toEqual(onServer(fake));
    expect(bench.engine.undo(undo)).toBe(false);
    const [stays = 0] = idsOf(kind, 'INBOX', ['Stays']);
    expect(() => bench.engine.act(kind, 'INBOX', [stays], { type: 'delete-forever' })).toThrow(
      'Only messages in Trash and Junk',
    );
    expect(commands(fake)).toContain('UID EXPUNGE');
  });

  const breaks: [string, string, MailAction, string][] = [
    ['read', 'INBOX', { type: 'read' }, 'UID STORE'],
    ['flag', 'INBOX', { type: 'flag' }, 'UID STORE'],
    ['move', 'INBOX', { type: 'move', to: other }, 'UID MOVE'],
    ['archive', 'INBOX', { type: 'archive' }, 'UID MOVE'],
    ['unarchive', archive, { type: 'move', to: other }, isGmail ? 'UID COPY' : 'UID MOVE'],
    ['trash', 'INBOX', { type: 'trash' }, 'UID MOVE'],
    ['junk', 'INBOX', { type: 'junk' }, 'UID MOVE'],
    ['not junk', junk, { type: 'not-junk' }, 'UID MOVE'],
    ['mark for deleting', trash, { type: 'delete-forever' }, 'UID STORE'],
    ['delete', trash, { type: 'delete-forever' }, 'UID EXPUNGE'],
  ];
  for (const [what, path, action, command] of breaks) {
    for (const when of ['before', 'after'] as const) {
      test(`${kind}: ${what}, with the connection broken just ${when}`, async () => {
        const names = ['One', 'Two', 'Three'];
        const fake = await begin(
          provider,
          names.map((name) => mail(name, [path], [])),
        );
        const rule = fake.script.add({
          on: when === 'before' ? 'command' : 'response',
          command,
          ...(when === 'after' ? { untagged: false } : {}),
          drop: true,
          close: 'reset',
          times: 1,
        });
        act(kind, path, ['One', 'Three'], action);
        const expected = inApp(kind);
        const seen = await watch(kind, 'One', async () => {
          await until(() => bench.state(kind) === 'offline');
          await reconnect(kind);
          await bench.nextCheck(kind);
        });
        expect(rule.hits).toBe(1);
        expect(onServer(fake)).toEqual(expected);
        expect(inApp(kind)).toEqual(expected);
        expect(seen).toHaveLength(1);
        expect(failures).toEqual([]);
      });
    }
  }

  test(`${kind}: two messages with one Message-ID are told apart`, async () => {
    const twins = [1, 2].map((number) => ({
      ...mail('Twin', ['INBOX']),
      raw: rawMail('Twin').replace('MIME-Version', `X-Copy: ${number}\r\nMIME-Version`),
      date: startTime - number * 60_000,
    }));
    const fake = await begin(provider, twins);
    const state = fake.snapshot();
    await fake.stop();
    await until(() => bench.state(kind) === 'offline');
    // The newest comes first, and that is number 1.
    const [first = 0] = idsOf(kind, 'INBOX', ['Twin']);
    bench.engine.act(kind, 'INBOX', [first], { type: 'trash' });
    const again = await restartFake(provider, fake, state);
    again.control.resetUidValidity('INBOX', { uids: 'shuffle', seed: 5 });
    await reconnect(kind);
    const copies = (path: string) =>
      again.control
        .listMessages(path, { raw: true })
        .flatMap(({ raw }) => /X-Copy: (\d)/.exec(String(raw))?.[1] ?? []);
    expect(copies(trash)).toEqual(['1']);
    expect(copies('INBOX')).toEqual(['2']);
    expect(failures).toEqual([]);
  });

  test(`${kind}: a message without a Message-ID is found by its size and date`, async () => {
    const nameless = (subject: string) => ({
      ...mail(subject, ['INBOX']),
      raw: rawMail(subject).replace(/^Message-ID.*\r\n/m, ''),
    });
    const fake = await begin(provider, [nameless('No name'), nameless('Neither has this')]);
    const state = fake.snapshot();
    await fake.stop();
    await until(() => bench.state(kind) === 'offline');
    act(kind, 'INBOX', ['No name'], { type: 'trash' });
    const expected = inApp(kind);
    const again = await restartFake(provider, fake, state);
    again.control.resetUidValidity('INBOX', { uids: 'shuffle', seed: 5 });
    await reconnect(kind);
    expect(onServer(again)).toEqual(expected);
    expect(failures).toEqual([]);
  });

  test(`${kind}: what another mail program does to a message whose change waits`, async () => {
    const names = ['Moved', 'Flagged', 'Deleted', 'Trashed too'];
    const fake = await begin(
      provider,
      names.map((name) => mail(name, ['INBOX'])),
    );
    const ids = Object.fromEntries(names.map((name) => [name, idsOf(kind, 'INBOX', [name])[0]]));
    const state = fake.snapshot();
    await fake.stop();
    await until(() => bench.state(kind) === 'offline');
    act(kind, 'INBOX', names, { type: 'trash' });
    const again = await restartFake(provider, fake, state);
    const uidOf = (subject: string) =>
      again.control
        .listMessages('INBOX', { raw: true })
        .find(({ raw }) => subjectOf(raw) === subject)?.uid ?? 0;
    again.control.moveMessages('INBOX', [uidOf('Moved')], other);
    again.control.setFlags('INBOX', [uidOf('Flagged')], ['\\Flagged'], 'add');
    if (isGmail) again.control.moveMessages('INBOX', [uidOf('Deleted')], junk);
    else again.control.expungeMessages('INBOX', [uidOf('Deleted')]);
    again.control.moveMessages('INBOX', [uidOf('Trashed too')], trash);
    await reconnect(kind);
    const server = onServer(again);
    expect(placesOf(server, 'Moved')).toEqual(inAll({ [other]: '' }));
    expect(placesOf(server, 'Flagged')).toEqual({ [trash]: 'flagged' });
    expect(placesOf(server, 'Deleted')).toEqual(isGmail ? { [junk]: '' } : {});
    expect(placesOf(server, 'Trashed too')).toEqual({ [trash]: '' });
    expect(inApp(kind)).toEqual(server);
    expect(failures).toEqual([
      {
        account: kind,
        action: 'trash',
        messages: expect.arrayContaining([ids.Moved, ids.Deleted]),
        reason: 'The message is no longer in that folder.',
      },
    ]);
    expect(failures[0]?.messages).toHaveLength(2);
  });

  test(`${kind}: a refused folder puts the messages back, and later changes follow them`, async () => {
    const fake = await begin(provider, [mail('One', ['INBOX']), mail('Two', ['INBOX'])]);
    fake.script.add({ on: 'command', command: 'UID MOVE', send: '$TAG NO Not there\r\n' });
    const before = onServer(fake);
    const ids = idsOf(kind, 'INBOX', ['One', 'Two']);
    const undo = act(kind, 'INBOX', ['One', 'Two'], { type: 'trash' });
    act(kind, trash, ['One'], { type: 'flag' });
    act(kind, trash, ['Two'], { type: 'delete-forever' });
    await carriedOut(kind);
    expect(placesOf(onServer(fake), 'One')).toEqual(inAll({ INBOX: 'flagged' }, 'flagged'));
    expect(placesOf(onServer(fake), 'Two')).toEqual(placesOf(before, 'Two'));
    expect(inApp(kind)).toEqual(onServer(fake));
    const reason = 'The server refused it.';
    expect(failures).toHaveLength(2);
    expect(failures).toContainEqual({
      account: kind,
      action: 'trash',
      messages: expect.arrayContaining(ids),
      reason,
    });
    expect(failures).toContainEqual({
      account: kind,
      action: 'delete-forever',
      messages: idsOf(kind, 'INBOX', ['Two']),
      reason,
    });
    // There is nothing left to undo.
    bench.engine.undo(undo);
    await carriedOut(kind);
    expect(placesOf(onServer(fake), 'Two')).toEqual(placesOf(before, 'Two'));
  });

  test(`${kind}: one refused message of many does not hold up the others`, async () => {
    const fake = await begin(provider, manyMails(12));
    const refused = fake.control
      .listMessages('INBOX', { raw: true })
      .find(({ raw }) => subjectOf(raw) === 'Mail 7')?.uid;
    fake.script.add({
      on: 'command',
      command: 'UID MOVE',
      when: ({ data }) => includesUid(data, refused ?? 0),
      send: '$TAG NO Cannot move that one\r\n',
    });
    const [seventh] = idsOf(kind, 'INBOX', ['Mail 7']);
    const names = Array.from({ length: 12 }, (_, index) => `Mail ${index + 1}`);
    act(kind, 'INBOX', names, { type: 'trash' });
    await carriedOut(kind);
    expect(onServer(fake).INBOX).toEqual(['Mail 7', 'Stays']);
    expect(onServer(fake)[trash]).toHaveLength(11);
    expect(inApp(kind)).toEqual(onServer(fake));
    expect(failures).toEqual([
      { account: kind, action: 'trash', messages: [seventh], reason: 'The server refused it.' },
    ]);
  });

  test(`${kind}: 300 messages are archived in a few commands, and brought back`, async () => {
    const fake = await begin(provider, manyMails(300));
    const before = onServer(fake);
    const count = commands(fake).length;
    const names = Array.from({ length: 300 }, (_, index) => `Mail ${index + 1}`);
    const undo = act(kind, 'INBOX', names, { type: 'archive' });
    expect(inApp(kind).INBOX).toEqual(['Stays']);
    await until(() => (onServer(fake).INBOX ?? []).length === 1);
    expect(commands(fake).slice(count)).toEqual(['SELECT', 'UID FETCH', 'UID MOVE']);
    await carriedOut(kind);
    expect(inApp(kind)).toEqual(onServer(fake));
    bench.engine.undo(undo);
    expect(inApp(kind)).toEqual(before);
    await carriedOut(kind);
    expect(onServer(fake)).toEqual(before);
  });

  test(`${kind}: nobody sees an old state while a change is made and checked`, async () => {
    const fake = await begin(provider, [mail('One', ['INBOX'], []), ...manyMails(5)]);
    for (const [path, action] of [
      ['INBOX', { type: 'flag' }],
      ['INBOX', { type: 'move', to: other }],
      [other, { type: 'read' }],
      [other, { type: 'trash' }],
    ] as const) {
      act(kind, path, ['One'], action);
      const seen = await watch(kind, 'One', () => carriedOut(kind));
      expect(seen, action.type).toHaveLength(1);
    }
    expect(placesOf(onServer(fake), 'One')).toEqual({ [trash]: 'flagged' });
  });

  test(`${kind}: changes to one message are made in their order`, async () => {
    const fake = await begin(provider, [mail('One', ['INBOX'])]);
    const [id = 0] = idsOf(kind, 'INBOX', ['One']);
    bench.engine.act(kind, 'INBOX', [id], { type: 'flag' });
    bench.engine.act(kind, 'INBOX', [id], { type: 'move', to: other });
    bench.engine.act(kind, other, [id], { type: 'move', to: 'INBOX' });
    bench.engine.act(kind, 'INBOX', [id], { type: 'unread' });
    // Not where it is any more, so this does nothing.
    bench.engine.act(kind, other, [id], { type: 'trash' });
    const expected = inAll({ INBOX: 'unread flagged' }, 'unread flagged');
    expect(placesOf(inApp(kind), 'One')).toEqual(expected);
    await carriedOut(kind);
    expect(placesOf(onServer(fake), 'One')).toEqual(expected);
    expect(inApp(kind)).toEqual(onServer(fake));
    expect(bench.engine.message(id)?.subject).toBe('One');
    expect(failures).toEqual([]);
  });

  test(`${kind}: what changes nothing asks for nothing, and an undo leaves it alone`, async () => {
    const flagged = ['\\Seen', '\\Flagged'];
    const fake = await begin(provider, [
      mail('Flagged before', ['INBOX'], flagged),
      mail('Not flagged', ['INBOX']),
    ]);
    const before = onServer(fake);
    const count = commands(fake).length;
    act(kind, 'INBOX', ['Flagged before'], { type: 'flag' });
    act(kind, 'INBOX', ['Flagged before'], { type: 'move', to: 'INBOX' });
    act(kind, 'INBOX', ['Flagged before'], { type: 'not-junk' });
    // Taken back before the server could hear of it.
    bench.engine.undo(act(kind, 'INBOX', ['Not flagged'], { type: 'trash' }));
    await settle();
    expect(commands(fake).slice(count)).toEqual([]);

    const undo = act(kind, 'INBOX', ['Flagged before', 'Not flagged'], { type: 'flag' });
    await carriedOut(kind);
    expect(placesOf(onServer(fake), 'Not flagged').INBOX).toBe('flagged');
    bench.engine.undo(undo);
    await carriedOut(kind);
    expect(onServer(fake)).toEqual(before);
  });

  test(`${kind}: a busy server is asked again and nothing is reported`, async () => {
    const fake = await begin(provider, [mail('One', ['INBOX'])]);
    const [moving, opening] = ['UID MOVE', 'SELECT'].map((command) =>
      fake.script.add({ on: 'command', command, times: 1, send: later }),
    );
    bench.statuses = [];
    act(kind, 'INBOX', ['One'], { type: 'trash' });
    // The rule for SELECT comes first, and then the one for UID MOVE.
    await until(() => opening?.hits === 1);
    await settle();
    await bench.nextCheck(kind);
    expect(moving?.hits).toBe(1);
    expect(placesOf(onServer(fake), 'One')).toEqual(inAll({ INBOX: '' }));
    expect(placesOf(inApp(kind), 'One')).toEqual({ [trash]: '' });
    await bench.nextCheck(kind);
    expect(placesOf(onServer(fake), 'One')).toEqual({ [trash]: '' });
    expect(bench.statuses.map(({ state }) => state)).not.toContain('offline');
    expect(failures).toEqual([]);
  });

  test(`${kind}: new mail arrives while the server is too busy to move a message`, async () => {
    const fake = await begin(provider, [mail('One', ['INBOX']), mail('Two', ['INBOX'])]);
    const busy = fake.script.add({ on: 'command', command: 'UID MOVE', send: later });
    bench.statuses = [];
    act(kind, 'INBOX', ['One'], { type: 'trash' });
    await until(() => busy.hits === 1);
    await settle();
    // What is asked for now waits its turn.
    const count = commands(fake).length;
    act(kind, 'INBOX', ['Two'], { type: 'flag' });
    await settle();
    expect(commands(fake).slice(count)).toEqual([]);

    for (const round of [1, 2, 3]) {
      // More than one batch, so that the check has breaks in which changes could be made.
      for (let number = 1; number <= 250; number += 1) {
        fake.control.addMessage('INBOX', { raw: rawMail(`New ${round} ${number}`) });
      }
      await bench.nextCheck(kind);
      expect(bench.subjects(kind, 'INBOX')).toContain(`New ${round} 250`);
      expect(placesOf(inApp(kind), 'One')).toEqual({ [trash]: '' });
      expect(placesOf(inApp(kind), 'Two').INBOX).toBe('flagged');
      expect(busy.hits).toBe(1 + round);
    }
    const [id = 0] = idsOf(kind, 'INBOX', ['New 3 7']);
    expect(Buffer.from(await bench.engine.body(id)).toString()).toContain('New 3 7');
    expect(placesOf(onServer(fake), 'One')).toEqual(inAll({ INBOX: '' }));

    busy.remove();
    await carriedOut(kind);
    expect(placesOf(onServer(fake), 'One')).toEqual({ [trash]: '' });
    expect(placesOf(onServer(fake), 'Two').INBOX).toBe('flagged');
    expect(inApp(kind)).toEqual(onServer(fake));
    expect(bench.statuses.map(({ state }) => state)).not.toContain('offline');
    expect(failures).toEqual([]);
  }, 20_000);

  test(`${kind}: a move whose answer was lost shows once while the server is busy`, async () => {
    // The check comes to the Inbox before it comes to the folder that the message left.
    const fake = await begin(provider, [mail('One', [other])]);
    const [id = 0] = idsOf(kind, other, ['One']);
    fake.script.add({
      on: 'response',
      command: 'UID MOVE',
      untagged: false,
      drop: true,
      close: 'reset',
      times: 1,
    });
    const busy = fake.script.add({ on: 'command', command: 'SELECT', nth: 2, send: later });
    act(kind, other, ['One'], { type: 'move', to: 'INBOX' });
    const seen = await watch(kind, 'One', async () => {
      await until(() => bench.state(kind) === 'offline');
      await reconnect(kind);
      await bench.nextCheck(kind);
      expect(busy.hits).toBeGreaterThan(1);
      busy.remove();
      await bench.nextCheck(kind);
    });
    expect(seen).toHaveLength(1);
    expect(placesOf(onServer(fake), 'One')).toEqual(inAll({ INBOX: '' }));
    expect(inApp(kind)).toEqual(onServer(fake));
    expect(bench.engine.message(id)).toMatchObject({ subject: 'One', downloaded: true });
    expect(failures).toEqual([]);
  });

  test(`${kind}: a deletion that is first put off and then refused is taken back`, async () => {
    const fake = await begin(provider, [mail('One', [trash])]);
    const before = onServer(fake);
    const busy = fake.script.add({ on: 'command', command: 'UID EXPUNGE', send: later });
    const ids = idsOf(kind, trash, ['One']);
    act(kind, trash, ['One'], { type: 'delete-forever' });
    await bench.nextCheck(kind);
    expect(placesOf(inApp(kind), 'One')).toEqual({});
    busy.remove();
    fake.script.add({ on: 'command', command: 'UID EXPUNGE', send: '$TAG NO Never\r\n' });
    await carriedOut(kind);
    expect(onServer(fake)).toEqual(before);
    expect(inApp(kind)).toEqual(before);
    expect(failures).toEqual([
      { account: kind, action: 'delete-forever', messages: ids, reason: 'The server refused it.' },
    ]);
  });

  test(`${kind}: a full mailbox takes what fits, and the rest is reported`, async () => {
    const fake = await begin(provider, manyMails(4));
    let room = 1;
    const full = fake.script.add({
      on: 'command',
      command: 'UID MOVE',
      when: ({ data }) => {
        const isOne = /UID MOVE \d+ /i.test(String(data));
        if (isOne && room > 0) {
          room -= 1;
          return false;
        }
        return true;
      },
      send: '$TAG NO [OVERQUOTA] No room for kim@example.com\r\n',
    });
    bench.statuses = [];
    const names = [1, 2, 3, 4].map((number) => `Mail ${number}`);
    act(kind, 'INBOX', names, { type: 'trash' });
    await carriedOut(kind);
    expect(onServer(fake)[trash]).toHaveLength(1);
    expect(onServer(fake).INBOX).toHaveLength(4);
    expect(inApp(kind)).toEqual(onServer(fake));
    expect(failures).toEqual([
      {
        account: kind,
        action: 'trash',
        messages: expect.arrayContaining(idsOf(kind, 'INBOX', names)),
        reason: 'The mailbox is full.',
      },
    ]);
    expect(failures[0]?.messages).toHaveLength(3);
    const { hits } = full;
    await bench.nextCheck(kind);
    expect(full.hits).toBe(hits);
    expect(bench.statuses.map(({ state }) => state)).not.toContain('offline');
  });

  test(`${kind}: the code for a full mailbox can also stand for a limit that passes`, async () => {
    const fake = await begin(provider, [mail('One', ['INBOX'])]);
    for (const [command, text] of [
      ['SELECT', 'Later'],
      ['UID MOVE', 'Account exceeded command or bandwidth limits. (Failure)'],
    ]) {
      const send = `$TAG NO [OVERQUOTA] ${text}\r\n`;
      fake.script.add({ on: 'command', command, times: 1, send });
    }
    act(kind, 'INBOX', ['One'], { type: 'trash' });
    await settle();
    await bench.nextCheck(kind);
    expect(placesOf(onServer(fake), 'One')).toEqual(inAll({ INBOX: '' }));
    expect(placesOf(inApp(kind), 'One')).toEqual({ [trash]: '' });
    await bench.nextCheck(kind);
    expect(placesOf(onServer(fake), 'One')).toEqual({ [trash]: '' });
    expect(failures).toEqual([]);
  });

  test(`${kind}: a server that says goodbye in the middle of a change has not refused it`, async () => {
    const fake = await begin(provider, [mail('One', ['INBOX']), mail('Two', [trash])]);
    for (const command of ['SELECT', 'UID FETCH']) {
      fake.script.add({
        on: 'response',
        command,
        untagged: false,
        times: 1,
        after: '* BYE Closing for a while\r\n',
      });
      const undo = act(kind, 'INBOX', ['One'], { type: 'trash' });
      const seen = await watch(kind, 'One', async () => {
        await until(() => bench.state(kind) === 'offline');
        await reconnect(kind);
        await bench.nextCheck(kind);
      });
      expect(seen).toHaveLength(1);
      expect(placesOf(onServer(fake), 'One')).toEqual({ [trash]: '' });
      bench.engine.undo(undo);
      await carriedOut(kind);
    }
    expect(failures).toEqual([]);
  });

  test(`${kind}: a change asked for in the middle of a long check is made at once`, async () => {
    const fake = await begin(provider, manyMails(700));
    fake.control.addMessage(other, { raw: rawMail('Later') });
    fake.control.resetUidValidity('INBOX', { uids: 'shuffle', seed: 9 });
    const names = ['Mail 1', 'Mail 650'];
    let isAsked = false;
    // While the folder is read again under its new numbers.
    let fetches = 0;
    fake.script.add({
      on: 'command',
      command: 'UID FETCH',
      mailbox: 'INBOX',
      delay: 1,
      when: () => {
        fetches += 1;
        if (fetches !== 3) return false;
        isAsked = true;
        act(kind, 'INBOX', names, { type: 'move', to: other });
        return true;
      },
    });
    const seen = new Set<string>();
    let isWatching = true;
    const watching = (async () => {
      while (isWatching) {
        if (isAsked) seen.add(JSON.stringify(placesOf(inApp(kind), 'Mail 650')));
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    bench.clock.advance(30_000);
    await until(() => {
      if (bench.state(kind) === 'offline') bench.clock.advance(10_000);
      return isAsked && bench.subjects(kind, other).includes('Later');
    }, 10_000);
    await bench.upToDate(kind);
    isWatching = false;
    await watching;
    expect([...seen]).toEqual([JSON.stringify(placesOf(onServer(fake), 'Mail 650'))]);
    expect(placesOf(onServer(fake), 'Mail 1')).toEqual(inAll({ [other]: '' }));
    expect(inApp(kind)).toEqual(onServer(fake));
    expect(failures).toEqual([]);
  }, 20_000);
}

function includesUid(command: string, wanted: number): boolean {
  const range = /UID \w+ (\S+)/i.exec(command)?.[1] ?? '';
  return range.split(',').some((part) => {
    const [first = 0, last = first] = part.split(':').map(Number);
    return first <= wanted && wanted <= last;
  });
}

test('gmail: undo gives back every label and the place in the Inbox', async () => {
  const labels = ['INBOX', 'Travel', 'Receipts', '[Gmail]/Important'];
  const fake = await begin(gmail, [
    mail('Labelled', labels, ['\\Seen', '\\Flagged']),
    mail('Unlabelled', []),
    mail('Travel only', ['Travel']),
  ]);
  const before = onServer(fake);
  const all = gmail.archive;
  for (const [path, subjects, action] of [
    ['INBOX', ['Labelled'], { type: 'trash' }],
    ['Travel', ['Labelled', 'Travel only'], { type: 'junk' }],
    [all, ['Labelled', 'Unlabelled', 'Travel only'], { type: 'trash' }],
    ['INBOX', ['Labelled'], { type: 'archive' }],
    ['Travel', ['Labelled', 'Travel only'], { type: 'move', to: 'Receipts' }],
    [all, ['Labelled', 'Unlabelled'], { type: 'move', to: 'Travel' }],
    ['[Gmail]/Starred', ['Labelled'], { type: 'move', to: 'Travel' }],
    ['[Gmail]/Starred', ['Labelled'], { type: 'unflag' }],
  ] as [string, string[], MailAction][]) {
    const undo = act('gmail', path, subjects, action);
    const changed = inApp('gmail');
    await carriedOut('gmail');
    expect(onServer(fake), `${action.type} in ${path}`).toEqual(changed);
    bench.engine.undo(undo);
    expect(inApp('gmail')).toEqual(before);
    await carriedOut('gmail');
    expect(onServer(fake), `${action.type} in ${path}, undone`).toEqual(before);
    expect(inApp('gmail')).toEqual(before);
  }
  expect(failures).toEqual([]);
});

test('gmail: archiving what is not in the Inbox does nothing', async () => {
  const fake = await begin(gmail, [
    mail('Travel only', ['Travel']),
    mail('Both', ['INBOX', 'Travel']),
  ]);
  const before = onServer(fake);
  act('gmail', 'Travel', ['Travel only'], { type: 'archive' });
  expect(inApp('gmail')).toEqual(before);
  act('gmail', 'Travel', ['Both'], { type: 'archive' });
  await carriedOut('gmail');
  expect(placesOf(onServer(fake), 'Both')).toEqual({ Travel: '', [gmail.archive]: '' });
  expect(placesOf(onServer(fake), 'Travel only')).toEqual(placesOf(before, 'Travel only'));
});

test('without an Archive folder archiving says so, and the folder can be created', async () => {
  const fake = await bench.fake(
    startZohoFake({ now, mail: [mail('One', ['INBOX'])], idle: false }),
  );
  fakes.push(fake);
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  const archive = () => act('zoho', 'INBOX', ['One'], { type: 'archive' });
  expect(archive).toThrow(MissingFolderError);
  expect(archive).toThrow(expect.objectContaining({ code: 'missing-folder', role: 'archive' }));
  const [id = 0] = idsOf('zoho', 'INBOX', ['One']);

  expect(await bench.engine.createFolder('zoho', 'Archive')).toBe('Archive');
  archive();
  expect(placesOf(inApp('zoho'), 'One')).toEqual({ Archive: '' });
  const seen = await watch('zoho', 'One', () => carriedOut('zoho'));
  expect(seen).toHaveLength(1);
  expect(onServer(fake)).toEqual({ Archive: ['One'] });
  expect(bench.engine.message(id)?.folders).toEqual(['Archive']);
  // It is there already, which is as good.
  expect(await bench.engine.createFolder('zoho', 'Archive')).toBe('Archive');
  fake.script.add({ on: 'command', command: 'CREATE', send: '$TAG NO No\r\n' });
  await expect(bench.engine.createFolder('zoho', 'Private')).rejects.toThrow(
    /^The server refused to create the folder\. It says: “No”$/,
  );
  await fake.stop();
  await until(() => bench.state('zoho') === 'offline');
  await expect(bench.engine.createFolder('zoho', 'Private')).rejects.toThrow(
    /^The folder could not be created\. The server refused the connection\.$/,
  );
});

test('only changes open a folder for writing', async () => {
  const fake = await begin(zoho, [mail('One', ['INBOX'])]);
  await bench.nextCheck('zoho');
  expect(commands(fake)).not.toContain('SELECT');
  act('zoho', 'INBOX', ['One'], { type: 'trash' });
  await carriedOut('zoho');
  fake.control.addMessage('INBOX', { raw: rawMail('New') });
  await bench.nextCheck('zoho');
  expect(commands(fake).filter((name) => name === 'SELECT')).toHaveLength(1);
});

test('20 actions can be undone in turn', async () => {
  const fake = await begin(zoho, manyMails(20));
  const before = onServer(fake);
  const undos = Array.from({ length: 20 }, (_, index) =>
    act('zoho', 'INBOX', [`Mail ${index + 1}`], { type: index % 2 ? 'trash' : 'flag' }),
  );
  await carriedOut('zoho');
  for (const undo of undos.reverse()) expect(bench.engine.undo(undo)).toBe(true);
  expect(inApp('zoho')).toEqual(before);
  await carriedOut('zoho');
  expect(onServer(fake)).toEqual(before);
});

for (const plugins of [[], ['UIDPLUS'], ['MOVE']]) {
  const name = plugins.length > 0 ? `with ${plugins.join()} only` : 'without any of the extensions';
  const beginOld = async (subjects: string[]) => {
    const holding = (list: string[]) => ({
      messages: list.map((subject) => ({
        raw: rawMail(subject),
        internaldate: new Date(startTime - 1000),
        flags: ['\\Seen'],
      })),
    });
    const storage = {
      INBOX: holding([...subjects, 'Stays']),
      '': { separator: '/', folders: { Archive: holding(['Old']), Trash: {}, Junk: {} } },
    };
    const starting = startServer('kim@example.com', plugins, { storage }, { now, idle: false });
    const fake = await bench.fake(starting.then((started) => started.fake));
    fakes.push(fake);
    bench.start('other', fake);
    await bench.upToDate('other');
    return fake;
  };

  test(`a server ${name}: the same results, and nothing else is removed`, async () => {
    const fake = await beginOld(['Read', 'Flag', 'Archive', 'Trash', 'Forever', 'Back']);
    const before = onServer(fake);
    const ids = Object.fromEntries(
      Object.keys({ Read: 0, Flag: 0, Archive: 0, Trash: 0, Forever: 0, Back: 0 }).map(
        (subject) => [subject, idsOf('other', 'INBOX', [subject])[0] ?? 0],
      ),
    );
    act('other', 'INBOX', ['Read'], { type: 'unread' });
    act('other', 'INBOX', ['Flag'], { type: 'flag' });
    act('other', 'INBOX', ['Archive'], { type: 'archive' });
    act('other', 'INBOX', ['Trash', 'Forever'], { type: 'trash' });
    act('other', 'Trash', ['Forever'], { type: 'delete-forever' });
    const undo = act('other', 'INBOX', ['Back'], { type: 'junk' });
    const expected = {
      Archive: ['Archive', 'Old'],
      INBOX: ['Flag flagged', 'Read unread', 'Stays'],
      Junk: ['Back'],
      Trash: ['Trash'],
    };
    expect(inApp('other')).toEqual(expected);
    const seen = await watch('other', 'Archive', () => carriedOut('other'));
    expect(seen).toHaveLength(1);
    expect(onServer(fake)).toEqual(expected);
    expect(inApp('other')).toEqual(expected);
    await bench.nextCheck('other');
    expect(inApp('other')).toEqual(expected);
    for (const subject of ['Archive', 'Trash', 'Back']) {
      expect(bench.engine.message(ids[subject] ?? 0)).toMatchObject({ subject, downloaded: true });
    }
    bench.engine.undo(undo);
    await carriedOut('other');
    expect(onServer(fake).Junk).toBeUndefined();
    expect(onServer(fake).INBOX).toEqual(['Back', ...expected.INBOX]);
    expect(inApp('other')).toEqual(onServer(fake));
    expect(before.INBOX).toHaveLength(7);
    expect(failures).toEqual([]);
  });

  test(`a server ${name}: a message goes away and back twice before the first is made`, async () => {
    const fake = await beginOld(['One']);
    const [id = 0] = idsOf('other', 'INBOX', ['One']);
    for (const _ of [1, 2]) {
      bench.engine.act('other', 'INBOX', [id], { type: 'archive' });
      bench.engine.act('other', 'Archive', [id], { type: 'move', to: 'INBOX' });
      bench.engine.act('other', 'INBOX', [id], { type: 'flag' });
      bench.engine.act('other', 'INBOX', [id], { type: 'unflag' });
    }
    bench.engine.act('other', 'INBOX', [id], { type: 'trash' });
    await carriedOut('other');
    expect(onServer(fake)).toEqual({ Archive: ['Old'], INBOX: ['Stays'], Trash: ['One'] });
    expect(inApp('other')).toEqual(onServer(fake));
    expect(bench.engine.message(id)?.folders).toEqual(['Trash']);
    expect(failures).toEqual([]);
  });

  if (!plugins.includes('MOVE')) {
    test(`a server ${name}: a copy shows once while the original cannot go yet`, async () => {
      const fake = await beginOld(['One']);
      const busy = fake.script.add({
        on: 'command',
        command: 'UID STORE',
        match: /\+FLAGS/,
        send: later,
      });
      act('other', 'INBOX', ['One'], { type: 'archive' });
      // The Inbox is looked at first, so there the copy is seen before the original.
      act('other', 'Archive', ['Old'], { type: 'move', to: 'INBOX' });
      const expected = { Archive: ['One'], INBOX: ['Old', 'Stays'] };
      expect(inApp('other')).toEqual(expected);
      const everything = async () => {
        await bench.nextCheck('other');
        await bench.nextCheck('other');
        // A copy was made, and it waits with its original.
        expect(onServer(fake)).toEqual({ Archive: ['Old', 'One'], INBOX: ['One', 'Stays'] });
        busy.remove();
        const busyWithOld = fake.script.add({
          on: 'command',
          command: 'UID STORE',
          mailbox: 'Archive',
          match: /\+FLAGS/,
          send: later,
        });
        await bench.nextCheck('other');
        await bench.nextCheck('other');
        expect(onServer(fake)).toEqual({ Archive: ['Old', 'One'], INBOX: ['Old', 'Stays'] });
        busyWithOld.remove();
        await bench.nextCheck('other');
      };
      // The counts of all folders are in it, so it notices the other message as well.
      expect(await watch('other', 'One', everything)).toHaveLength(1);
      expect(onServer(fake)).toEqual(expected);
      expect(inApp('other')).toEqual(expected);
      expect(commands(fake).filter((command) => command === 'UID COPY')).toHaveLength(2);
      expect(failures).toEqual([]);
    });

    test(`a server ${name}: a copy that a check has seen goes when the move is refused`, async () => {
      const fake = await beginOld(['One']);
      const before = onServer(fake);
      const store = { on: 'command', command: 'UID STORE', mailbox: 'INBOX', match: /\+FLAGS/ };
      const busy = fake.script.add({ ...store, on: 'command', send: later });
      act('other', 'INBOX', ['One'], { type: 'archive' });
      await bench.nextCheck('other');
      expect(onServer(fake).Archive).toEqual(['Old', 'One']);
      expect(inApp('other')).toEqual({ Archive: ['Old', 'One'], INBOX: ['Stays'] });
      busy.remove();
      fake.script.add({ ...store, on: 'command', send: '$TAG NO [OVERQUOTA] Full\r\n' });
      const seen = await watch('other', 'One', () => carriedOut('other'));
      expect(seen).toHaveLength(2);
      expect(onServer(fake)).toEqual(before);
      expect(inApp('other')).toEqual(before);
      expect(failures.map(({ reason }) => reason)).toEqual(['The mailbox is full.']);
    });

    test(`a server ${name}: a mailbox too full for the copy leaves everything as it was`, async () => {
      const fake = await beginOld(['One', 'Two']);
      const before = onServer(fake);
      const send = '$TAG NO [OVERQUOTA] Full\r\n';
      const full = fake.script.add({ on: 'command', command: 'UID COPY', send });
      act('other', 'INBOX', ['One', 'Two'], { type: 'archive' });
      await carriedOut('other');
      expect(onServer(fake)).toEqual(before);
      expect(inApp('other')).toEqual(before);
      expect(commands(fake)).not.toContain('UID STORE');
      expect(failures.map(({ reason }) => reason)).toEqual(['The mailbox is full.']);
      expect(failures[0]?.messages).toHaveLength(2);
      const { hits } = full;
      await bench.nextCheck('other');
      expect(full.hits).toBe(hits);
    });
  }

  const writes = plugins.includes('MOVE') ? ['UID MOVE'] : ['UID COPY', 'UID STORE'];
  for (const command of writes) {
    for (const when of ['before', 'after'] as const) {
      test(`a server ${name}: ${command} broken off just ${when} it copies nothing twice`, async () => {
        const fake = await beginOld(['One', 'Two']);
        fake.script.add({
          on: when === 'before' ? 'command' : 'response',
          command,
          ...(when === 'after' ? { untagged: false } : {}),
          drop: true,
          close: 'reset',
          times: 1,
        });
        const seen = await watch('other', 'One', async () => {
          act('other', 'INBOX', ['One', 'Two'], { type: 'archive' });
          await until(() => bench.state('other') === 'offline');
          await reconnect('other');
          await bench.nextCheck('other');
        });
        expect(onServer(fake)).toEqual({ Archive: ['Old', 'One', 'Two'], INBOX: ['Stays'] });
        expect(inApp('other')).toEqual(onServer(fake));
        // Before the action, and after it.
        expect(seen).toHaveLength(2);
        expect(failures).toEqual([]);
      });
    }
  }
}

test('when the original cannot be taken away, the copy goes and the message stays', async () => {
  const holding = { messages: [{ raw: rawMail('One'), flags: ['\\Seen'] }] };
  const storage = { INBOX: holding, '': { separator: '/', folders: { Trash: {} } } };
  const starting = startServer('kim@example.com', ['UIDPLUS'], { storage }, { now, idle: false });
  const fake = await bench.fake(starting.then((started) => started.fake));
  fakes.push(fake);
  fake.script.add({
    on: 'command',
    command: 'UID STORE',
    mailbox: 'INBOX',
    match: /\+FLAGS/,
    send: '$TAG NO Not here\r\n',
  });
  bench.start('other', fake);
  await bench.upToDate('other');
  act('other', 'INBOX', ['One'], { type: 'trash' });
  await carriedOut('other');
  expect(onServer(fake)).toEqual({ INBOX: ['One'] });
  expect(fake.control.listMessages('Trash')).toEqual([]);
  expect(inApp('other')).toEqual({ INBOX: ['One'] });
  expect(failures.map(({ action }) => action)).toEqual(['trash']);
});

test('news of mail does not make the engine ask a busy server again, but the user does', async () => {
  const mails = [mail('One', ['INBOX']), mail('Stays', ['INBOX'])];
  const fake = await bench.fake(startZohoFake({ now, mail: mails }));
  fakes.push(fake);
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
  await until(() => commands(fake).includes('IDLE'));
  const busy = fake.script.add({ on: 'command', command: 'UID MOVE', send: later });
  act('zoho', 'INBOX', ['One'], { type: 'trash' });
  await until(() => busy.hits === 1);
  fake.control.addMessage('INBOX', { raw: rawMail('New') });
  await until(() => bench.subjects('zoho', 'INBOX').includes('New'));
  await settle();
  expect(busy.hits).toBe(1);
  busy.remove();
  bench.engine.checkNow('zoho');
  await until(() => placesOf(onServer(fake), 'One').Trash === '');
  expect(failures).toEqual([]);
});

test('no address, subject or folder name is in what a failed change says', async () => {
  const fake = await begin(zoho, [mail('Private', ['INBOX'])]);
  fake.script.add({
    on: 'command',
    command: 'UID MOVE',
    send: '$TAG NO Private kim@example.com cannot go to Templates\r\n',
  });
  act('zoho', 'INBOX', ['Private'], { type: 'move', to: other });
  await carriedOut('zoho');
  expect(failures).toHaveLength(1);
  const said = JSON.stringify([failures, bench.statuses]);
  for (const secret of ['Private', 'example.com', other]) expect(said).not.toContain(secret);
});
