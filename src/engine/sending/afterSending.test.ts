/** What the user can see and do after a message was handed in. */
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { FakeServer } from '../../fakes/server.ts';
import type { SmtpFault } from '../../fakes/smtp.ts';
import { startZohoFake } from '../../fakes/zoho.ts';
import {
  type OutboxAction,
  type OutboxState,
  outboxActions,
  sentShownFor,
} from '../../shared/outbox.ts';
import { Bench, outgoingMail, until } from '../testing.ts';

let bench: Bench;
let fake: FakeServer;
const outbox = () => bench.engine.outbox;
const state = (id: number) => outbox().history(id)?.message.state;

beforeEach(async () => {
  bench = new Bench();
  const now = () => bench.clock.now();
  fake = await bench.fake(startZohoFake({ now, mail: [], idle: false }));
  bench.start('zoho', fake);
  await bench.upToDate('zoho');
});
afterEach(() => bench.close());

const sam = { name: 'Sam', address: 'sam@example.com' };
const kim = { name: 'Kim', address: 'kim@example.com' };

async function send(subject: string, wanted: OutboxState, fault?: SmtpFault): Promise<number> {
  if (fault) fake.smtp.failNext(fault);
  const goAt = bench.clock.now() + (wanted === 'waiting' ? 60_000 : 0);
  const id = await outbox().send(outgoingMail('zoho', { subject, to: [kim, sam] }), goAt);
  await until(() => state(id) === wanted, 20_000);
  return id;
}

const noSam: SmtpFault = { at: 'recipient', of: sam.address, does: '550 5.1.1 Not Sam' };
const trash = () => fake.control.listMessages('Trash', { raw: true }).map(({ raw }) => String(raw));
const isInTrash = (subject: string) => trash().some((raw) => raw.includes(`Subject: ${subject}`));

test('deleting takes back what nobody has, and keeps the history of the others', async () => {
  const waiting = await send('Nobody has it', 'waiting');
  outbox().act(waiting, 'delete');
  expect(outbox().history(waiting)).toBeUndefined();
  await until(() => isInTrash('Nobody has it'));

  const partly = await send('Kim has it', 'needs-attention', noSam);
  const drop: SmtpFault = { at: 'end', does: 'drop' };
  const unclear = await send('Nobody knows', 'unclear', drop);
  for (const id of [partly, unclear]) {
    outbox().act(id, 'delete');
    expect(state(id)).toBe('given-up');
  }
  expect(outbox().drafts.list()).toEqual([]);
  expect(outbox().list()).toEqual([]);
  // Somebody has the first one, so it is among what was sent.
  expect(outbox().view()).toMatchObject([{ id: partly, state: 'given-up' }]);
  expect(isInTrash('Kim has it')).toBe(false);
});

test('what does not fit the state is refused as too late and changes nothing', async () => {
  const id = await send('Sent', 'confirmed');
  const before = outbox().history(id);
  for (const action of outboxActions.filter((one) => one !== 'look')) {
    const tooLate = expect.objectContaining({ code: 'too-late' });
    expect(() => outbox().act(id, action), action).toThrow(tooLate);
  }
  expect(outbox().history(id)).toEqual(before);
  const waiting = await send('Waiting', 'waiting');
  for (const action of ['send-again', 'mark-as-sent'] as const) {
    expect(() => outbox().act(waiting, action), action).toThrow();
  }
  expect(state(waiting)).toBe('waiting');
});

test('a message that is being sent or may have arrived is not taken back or sent another time', async () => {
  const tooLate = expect.objectContaining({ code: 'too-late' });
  const refuses = (id: number, actions: readonly OutboxAction[]) => {
    const before = outbox().history(id);
    for (const action of actions) {
      expect(() => outbox().act(id, action), action).toThrow(tooLate);
    }
    expect(outbox().history(id)).toEqual(before);
  };
  let isThere = false;
  fake.smtp.onPoint = (at, [address]) => {
    isThere ||= at === 'recipient' && address === sam.address;
  };
  const wait: SmtpFault = { at: 'recipient', of: sam.address, does: 'wait' };
  const going = await send('Going', 'sending', wait);
  await until(() => isThere);
  refuses(
    going,
    outboxActions.filter((one) => one !== 'look'),
  );
  // This is what deleting does when some have the message already.
  expect(() => outbox().giveUp(going)).toThrow(tooLate);
  fake.smtp.goOn();
  await until(() => state(going) === 'confirmed');
  const unclear = await send('Nobody knows', 'unclear', { at: 'end', does: 'drop' });
  refuses(unclear, ['send-now', 'edit']);
});

test('what was sent is shown for 30 days, and a report until somebody has looked', async () => {
  const gone = { name: '', address: 'gone@bounce.example' };
  const sent = await send('Sent', 'confirmed');
  const bounced = await outbox().send(outgoingMail('zoho', { subject: 'Back', to: [gone] }));
  await until(() => state(bounced) === 'confirmed');
  await bench.nextCheck('zoho');
  await until(() => outbox().history(bounced)?.message.hasNewBounce === true);
  expect(
    outbox()
      .view()
      .map(({ id }) => id),
  ).toEqual([sent, bounced]);
  const { messageId = '' } = outbox().history(bounced)?.message ?? {};
  expect(outbox().historyOf(messageId)?.message.id).toBe(bounced);
  const found = outbox().sentAs([messageId, '<nobody@example.com>']);
  expect([...found].map(([header, { id }]) => [header, id])).toEqual([[messageId, bounced]]);

  bench.clock.advance(sentShownFor + 1);
  expect(
    outbox()
      .view()
      .map(({ id }) => id),
  ).toEqual([bounced]);
  let count = 0;
  outbox().on('changed', () => {
    count += 1;
  });
  outbox().act(bounced, 'look');
  outbox().act(bounced, 'look');
  expect(count).toBe(1);
  expect(outbox().view()).toEqual([]);
  // The mark in Sent stays.
  const [row] = bench.engine.page('zoho', 'Sent', 0, 1).messages;
  expect(row?.sending).toMatchObject({ id: bounced, hasNewBounce: false });
  expect(row?.sending?.recipients[0]?.bounce).not.toBeNull();
});
