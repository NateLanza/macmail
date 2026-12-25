import { afterEach, beforeEach, expect, test } from 'vitest';
import { startGmailFake } from '../fakes/gmail.ts';
import type { FakeMessage, FakeServer } from '../fakes/server.ts';
import { startZohoFake } from '../fakes/zoho.ts';
import { Bench, commands, elsewhere, rawMail, startTime, until } from './testing.ts';

let bench: Bench;
beforeEach(() => {
  bench = new Bench();
});
afterEach(() => bench.close());

const now = () => bench.clock.now();
const starting = { gmail: startGmailFake, zoho: startZohoFake } as const;
type Kind = keyof typeof starting;
const kinds: Kind[] = ['gmail', 'zoho'];
const work = () => bench.engine.folderWork;

const mail = (subject: string, folders: string[], flags = ['\\Seen']): FakeMessage => ({
  folders,
  raw: rawMail(subject),
  date: startTime - 60_000,
  flags,
});

async function begin(kind: Kind, messages: FakeMessage[]): Promise<FakeServer> {
  // The Zoho fake makes only its own folders by itself.
  const fake = await bench.fake(starting[kind]({ now, mail: messages, idle: false }));
  bench.start(kind, fake);
  await bench.upToDate(kind);
  return fake;
}

/** Makes the folders on the server, as another mail program does, and fills them. */
async function fill(fake: FakeServer, kind: Kind, mails: Record<string, string[]>): Promise<void> {
  await elsewhere(fake, 'INBOX', async (client) => {
    for (const path of Object.keys(mails)) await client.mailboxCreate(path);
  });
  for (const [path, subjects] of Object.entries(mails)) {
    for (const subject of subjects) {
      fake.control.addMessage(path, { raw: rawMail(subject), flags: ['\\Seen'] });
    }
  }
  await bench.nextCheck(kind);
}

const pathsOn = (fake: FakeServer) => fake.control.listMailboxes().map(({ path }) => path);
/** How a server that knows no UTF-8 names writes this one. */
const encoded = 'Gr&APYA3w-e &- Co';
const subjectOf = (raw: unknown) => /^Subject: (.*)$/m.exec(String(raw))?.[1]?.trim() ?? '';
const on = (fake: FakeServer, path: string) =>
  fake.control
    .listMessages(path, { raw: true })
    .map(({ raw }) => subjectOf(raw))
    .sort();
const everywhere = (fake: FakeServer) =>
  fake.control
    .listMailboxes()
    .filter(({ selectable }) => selectable)
    .flatMap(({ path }) => on(fake, path));

for (const kind of kinds) {
  const trash = kind === 'gmail' ? '[Gmail]/Trash' : 'Trash';

  test(`${kind}: a folder is renamed with the folders in it, and its messages stay the same`, async () => {
    const fake = await begin(kind, []);
    await fill(fake, kind, { Work: ['One'], 'Work/Plans': ['Two'], Works: ['Three'] });
    const [before] = bench.engine.page(kind, 'Work/Plans', 0, 1).messages;
    expect(await work().rename(kind, 'Work', 'Größe & Co')).toBe('Größe & Co');
    await bench.engine.checkNow(kind);
    expect(pathsOn(fake)).toEqual(expect.arrayContaining([`${encoded}/Plans`, 'Works']));
    expect(pathsOn(fake)).not.toContain('Work');
    expect(on(fake, `${encoded}/Plans`)).toEqual(['Two']);
    expect(bench.subjects(kind, 'Größe & Co')).toEqual(['One']);
    expect(bench.engine.page(kind, 'Größe & Co/Plans', 0, 1).messages[0]?.id).toBe(before?.id);
    expect(bench.subjects(kind, 'Works')).toEqual(['Three']);
    const names = bench.engine.folders(kind).map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(['Größe & Co', 'Plans', 'Works']));
  });

  test(`${kind}: an empty folder is deleted, and one with folders in it is not`, async () => {
    const fake = await begin(kind, []);
    await fill(fake, kind, { Work: [], 'Work/Plans': [] });
    await expect(work().look(kind, 'Work')).rejects.toMatchObject({
      code: 'folder-not-deleted',
      message: 'There are folders in “Work”. Delete or move those first.',
    });
    for (const path of ['Work/Plans', 'Work']) {
      const before = await work().look(kind, path);
      expect(before.count).toBe(0);
      await work().delete(kind, path, before);
    }
    expect(pathsOn(fake).filter((path) => path.startsWith('Work'))).toEqual([]);
    expect(bench.engine.folders(kind).some(({ path }) => path === 'Work')).toBe(false);
  });

  test(`${kind}: the special folders stay as they are`, async () => {
    const fake = await begin(kind, [mail('One', ['INBOX'])]);
    const before = pathsOn(fake);
    const special = bench.engine.folders(kind).filter(({ role }) => role !== null);
    expect(special.length).toBeGreaterThan(4);
    const others = kind === 'gmail' ? ['[Gmail]', '[Gmail]/Important'] : [];
    const contents = { count: 0, uidNext: 1, uidValidity: 1 };
    for (const path of [...special.map((one) => one.path), ...others]) {
      const refusal = { code: 'folder-fixed' };
      await expect(work().rename(kind, path, 'Other')).rejects.toMatchObject(refusal);
      await expect(work().look(kind, path)).rejects.toMatchObject(refusal);
      await expect(work().delete(kind, path, contents)).rejects.toMatchObject(refusal);
    }
    expect(pathsOn(fake)).toEqual(before);
    expect(commands(fake)).not.toContain('RENAME');
    expect(commands(fake)).not.toContain('DELETE');
  });

  test(`${kind}: a folder with mail is deleted, and its messages are kept`, async () => {
    const fake = await begin(kind, []);
    await fill(fake, kind, { Work: ['One', 'Two', 'Three'] });
    // Another mail program has marked one as deleted, and it is not lost either.
    await elsewhere(fake, 'Work', (client) => client.messageFlagsAdd('1', ['\\Deleted']));
    const before = await work().look(kind, 'Work');
    expect(before.count).toBe(3);
    await work().delete(kind, 'Work', before);
    expect(pathsOn(fake)).not.toContain('Work');
    expect(on(fake, kind === 'gmail' ? '[Gmail]/All Mail' : trash)).toEqual([
      'One',
      'Three',
      'Two',
    ]);
    for (const command of ['EXPUNGE', 'CLOSE']) expect(commands(fake)).not.toContain(command);
  });

  test(`${kind}: a message that comes between the question and the deletion keeps its folder`, async () => {
    const fake = await begin(kind, []);
    await fill(fake, kind, { Work: ['One'] });
    const before = await work().look(kind, 'Work');
    fake.control.addMessage('Work', { raw: rawMail('New') });
    await expect(work().delete(kind, 'Work', before)).rejects.toMatchObject({
      code: 'folder-not-deleted',
      message: expect.stringMatching(/was not deleted/),
    });
    expect(on(fake, 'Work')).toEqual(kind === 'gmail' ? ['New', 'One'] : ['New']);
    if (kind === 'zoho') expect(on(fake, trash)).toEqual(['One']);
  });

  test(`${kind}: what the user did before is carried out first`, async () => {
    const fake = await begin(kind, [mail('One', ['INBOX'])]);
    await fill(fake, kind, { Work: [] });
    const [one] = bench.engine.page(kind, 'INBOX', 0, 1).messages;
    const undo = bench.engine.act(kind, 'INBOX', [one?.id ?? 0], { type: 'move', to: 'Work' });
    await work().rename(kind, 'Work', 'Travel');
    expect(on(fake, 'Travel')).toEqual(['One']);
    expect(bench.subjects(kind, 'Travel')).toEqual(['One']);
    // The undo would ask for the folder by its old name.
    expect(bench.engine.undo(undo)).toBe(false);
  });

  test(`${kind}: a server that is too busy for a waiting change keeps the folder`, async () => {
    const fake = await begin(kind, [mail('One', ['INBOX'])]);
    await fill(fake, kind, { Work: [] });
    const send = '$TAG NO [UNAVAILABLE] Later\r\n';
    fake.script.add({ on: 'command', command: 'UID MOVE', send });
    const [one] = bench.engine.page(kind, 'INBOX', 0, 1).messages;
    bench.engine.act(kind, 'INBOX', [one?.id ?? 0], { type: 'move', to: 'Work' });
    const waiting = { message: expect.stringContaining('still waiting for the server') };
    await expect(work().rename(kind, 'Work', 'Travel')).rejects.toMatchObject(waiting);
    await expect(work().look(kind, 'Work')).rejects.toMatchObject(waiting);
    expect(pathsOn(fake)).toContain('Work');
  });

  test(`${kind}: a refusal is shown in the words of the server`, async () => {
    const fake = await begin(kind, []);
    await fill(fake, kind, { Work: [] });
    for (const command of ['CREATE', 'RENAME', 'DELETE']) {
      fake.script.add({ on: 'command', command, send: '$TAG NO <b>Not</b> on Fridays\r\n' });
    }
    const words = { message: expect.stringContaining('It says: “<b>Not</b> on Fridays”') };
    await expect(work().create(kind, 'Travel')).rejects.toMatchObject(words);
    await expect(work().rename(kind, 'Work', 'Travel')).rejects.toMatchObject(words);
    const before = await work().look(kind, 'Work');
    await expect(work().delete(kind, 'Work', before)).rejects.toMatchObject(words);
  });

  test(`${kind}: without a connection nothing is done, and not later either`, async () => {
    const fake = await begin(kind, []);
    await fill(fake, kind, { Work: [] });
    const state = fake.snapshot();
    await fake.stop();
    await until(() => bench.state(kind) === 'offline');
    const refused = { message: expect.stringMatching(/could not be .*refused the connection/) };
    await expect(work().rename(kind, 'Work', 'Travel')).rejects.toMatchObject(refused);
    await expect(work().look(kind, 'Work')).rejects.toMatchObject(refused);
    const { port } = fake;
    const again = await bench.fake(starting[kind]({ now, state, port, idle: false }));
    bench.engine.networkReturned();
    await bench.upToDate(kind);
    expect(pathsOn(again)).toContain('Work');
  });

  test(`${kind}: a folder is renamed or deleted here too when the connection breaks right after`, async () => {
    const fake = await begin(kind, []);
    await fill(fake, kind, { Work: ['One'], Old: ['Two'] });
    const paths = () => bench.engine.folders(kind).map(({ path }) => path);
    /** From when the folder is gone, the server does not say what folders it has. */
    const breakWithout = (path: string) =>
      fake.script.add({
        ...{ on: 'command', command: 'LIST', drop: true, close: 'reset' },
        when: () => !pathsOn(fake).includes(path),
      });

    let broken = breakWithout('Work');
    await work().rename(kind, 'Work', 'Travel');
    expect(broken.hits).toBeGreaterThan(0);
    expect(paths()).toContain('Travel');
    expect(paths()).not.toContain('Work');
    broken.remove();
    bench.engine.networkReturned();
    await bench.nextCheck(kind);
    expect(bench.subjects(kind, 'Travel')).toEqual(['One']);

    const before = await work().look(kind, 'Old');
    broken = breakWithout('Old');
    await work().delete(kind, 'Old', before);
    expect(broken.hits).toBeGreaterThan(0);
    expect(paths()).not.toContain('Old');
    broken.remove();
    bench.engine.networkReturned();
    await bench.nextCheck(kind);
    expect(everywhere(fake)).toEqual(expect.arrayContaining(['One', 'Two']));
  });

  const steps = {
    gmail: ['LIST', 'SELECT', 'UID SEARCH', 'EXAMINE', 'DELETE'],
    zoho: ['LIST', 'SELECT', 'UID SEARCH', 'UID MOVE', 'EXAMINE', 'STATUS', 'DELETE'],
  }[kind];
  for (const command of steps) {
    for (const when of ['before', 'after'] as const) {
      test(`${kind}: no message is lost when the connection breaks ${when} ${command}`, async () => {
        const fake = await begin(kind, [mail('Stays', ['INBOX'])]);
        await fill(fake, kind, { Work: ['One', 'Two', 'Three'] });
        const before = await work().look(kind, 'Work');
        const rule = fake.script.add({
          on: when === 'before' ? 'command' : 'response',
          command,
          ...(when === 'after' ? { untagged: false } : {}),
          ...{ drop: true, close: 'reset', times: 1 },
        });
        const deleting = work().delete(kind, 'Work', before);
        await expect(deleting).rejects.toMatchObject({ code: 'folder-not-deleted' });
        expect(rule.hits).toBe(1);
        const all = new Set(everywhere(fake));
        expect(all).toEqual(new Set(['Stays', 'One', 'Two', 'Three']));
        // It is not done later by itself.
        const there = pathsOn(fake);
        bench.engine.networkReturned();
        await bench.nextCheck(kind);
        expect(pathsOn(fake)).toEqual(there);
        expect(new Set(everywhere(fake))).toEqual(all);
      });
    }
  }
}
