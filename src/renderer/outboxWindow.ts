import { create } from 'zustand';
import type { Bridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import {
  type DemoServerMode,
  isForLater,
  isUnsent,
  needsUser,
  type OutboxAction,
  type OutboxEvent,
  type OutboxMessage,
} from '../shared/outbox.ts';
import { type MailWindow, oneAtATime } from './mailWindow.ts';
import { canUndo, choicesFor, doneText, tooLateText } from './outboxWords.ts';
import { laterWords } from './sendLater.ts';

export interface OutboxState {
  /** As the engine gives them, oldest first. */
  messages: readonly OutboxMessage[];
  selected: number | undefined;
  /** When the first attempt of a message failed that the user has just seen going out. */
  failedAt: ReadonlyMap<number, number>;
  /** The app is about to quit and waits for what is being sent. */
  isFinishing: boolean;
  demoServers: DemoServerMode | null;
}

export type OutboxWindow = ReturnType<typeof createOutboxWindow>;

/** How long the window says that a message was sent, or was not, in milliseconds. */
const saidFor = { later: 8_000, sent: 5_000, failed: 8_000 } as const;

/** What the sidebar counts: what is not sent, and what the user has to know. */
export const counted = (messages: readonly OutboxMessage[]) =>
  messages.filter((message) => isUnsent(message) || needsUser(message));

/** What is not sent and what was, both with the newest first. */
export function parts(messages: readonly OutboxMessage[]) {
  const sentAt = ({ acceptedAt, savedAt }: OutboxMessage) => acceptedAt ?? savedAt;
  return {
    unsent: messages.filter(isUnsent).toSorted((a, b) => b.savedAt - a.savedAt || b.id - a.id),
    sent: messages
      .filter((message) => !isUnsent(message))
      .toSorted((a, b) => sentAt(b) - sentAt(a) || b.id - a.id),
  };
}

export interface SendingNotice {
  kind: 'undo' | 'later' | 'sending' | 'sent' | 'failed';
  message: OutboxMessage;
}

/** What the window says about messages that the user has just sent, whatever it shows. */
export function noticesOf(
  { messages, failedAt }: Pick<OutboxState, 'messages' | 'failedAt'>,
  now: number,
): SendingNotice[] {
  return messages.flatMap((message): SendingNotice[] => {
    const { id, state, reason, savedAt, acceptedAt } = message;
    if (canUndo(message, now)) return [{ kind: 'undo', message }];
    // A later attempt has the reason of the one before. The Outbox shows those.
    if (state === 'sending' && reason === null) return [{ kind: 'sending', message }];
    const isNew = (time: number | null | undefined, most: number) =>
      time != null && Math.abs(now - time) < most;
    if (isForLater(message)) {
      return isNew(savedAt, saidFor.later) ? [{ kind: 'later', message }] : [];
    }
    if (!isUnsent(message) && isNew(acceptedAt, saidFor.sent)) return [{ kind: 'sent', message }];
    const hasFailed = isUnsent(message) && isNew(failedAt.get(id), saidFor.failed);
    return hasFailed ? [{ kind: 'failed', message }] : [];
  });
}

/** All that the main window knows and does about messages that are sent, apart from drawing it. */
export function createOutboxWindow(macmail: Bridge, mail: MailWindow) {
  const use = create<OutboxState>()(() => ({
    messages: [],
    selected: undefined,
    failedAt: new Map(),
    isFinishing: false,
    demoServers: null,
  }));
  const { getState: get, setState: set } = use;
  /** Grows when an id can stand for another message. */
  let generation = 0;

  const messageOf = (id: number | undefined) => get().messages.find((one) => one.id === id);

  /** Never rejects. What was known stays when it cannot be read. */
  const refresh = oneAtATime(async () => {
    const asked = generation;
    try {
      const { messages, isFinishing, demoServers } = await macmail.outbox();
      if (asked !== generation) return;
      set({ messages, isFinishing, demoServers, failedAt: withFailed(messages) });
      settle();
    } catch {
      // The window says already that mail is not available, and reads this again when it is.
    }
  });

  function withFailed(messages: readonly OutboxMessage[]): ReadonlyMap<number, number> {
    const { failedAt } = get();
    const isGoing = (state?: OutboxMessage['state']) => state === 'waiting' || state === 'sending';
    const failed = messages.filter(
      (message) =>
        isUnsent(message) &&
        !isGoing(message.state) &&
        isGoing(messageOf(message.id)?.state) &&
        !failedAt.has(message.id),
    );
    return new Map([...failedAt, ...failed.map(({ id }) => [id, Date.now()] as const)]);
  }

  /** Fits what depends on the messages to them. */
  function settle(): void {
    const { messages, selected } = get();
    if (selected !== undefined && !messageOf(selected)) set({ selected: undefined });
    mail.use.setState({ canUndoSend: messages.some((one) => canUndo(one, Date.now())) });
    chooseFirst();
  }

  /** A message that needs the user is open as soon as the Outbox is. */
  function chooseFirst(): void {
    const { messages, selected } = get();
    if (!mail.use.getState().isOutboxShown || selected !== undefined) return;
    const { unsent, sent } = parts(messages);
    const first = [...unsent, ...sent].find(needsUser) ?? unsent[0];
    if (first) set({ selected: first.id });
  }

  const select = (id: number) => set({ selected: id });

  function selectNext(by: 1 | -1): void {
    const { messages, selected } = get();
    const { unsent, sent } = parts(messages);
    const order = [...unsent, ...sent];
    const at = order.findIndex(({ id }) => id === selected);
    const next = order[at === -1 ? 0 : at + by];
    if (next) select(next.id);
  }

  async function act(id: number, action: OutboxAction): Promise<void> {
    const message = messageOf(id);
    try {
      await macmail.actOnSending(id, action);
      const text = doneText(action, message);
      if (text) mail.say(text);
      await refresh();
    } catch (failure) {
      const { code } = failure as CallFailure;
      if (code !== 'too-late') {
        mail.tell(failure as CallFailure);
        return;
      }
      await refresh();
      mail.say(tooLateText(action, messageOf(id)));
    }
  }

  /** Asks first. */
  function remove(message: OutboxMessage): void {
    if (mail.use.getState().dialog) return;
    const answer = (isYes: boolean) => {
      mail.closeDialog();
      if (isYes) void act(message.id, 'delete');
    };
    mail.use.setState({ dialog: { kind: 'delete-unsent', message, answer } });
  }

  /** Asks for another time. */
  function chooseTime(message: OutboxMessage): void {
    if (!mail.use.getState().dialog) mail.use.setState({ dialog: { kind: 'send-later', message } });
  }

  async function sendLater(id: number, at: number): Promise<void> {
    try {
      const isDone = await macmail.sendLater(id, at);
      await refresh();
      mail.say(
        isDone
          ? `The message goes ${laterWords(at, Date.now())}.`
          : tooLateText('send-later', messageOf(id)),
      );
    } catch (failure) {
      mail.tell(failure as CallFailure);
    }
  }

  function undoLast(): void {
    const last = get().messages.findLast((message) => canUndo(message, Date.now()));
    if (last) void act(last.id, 'edit');
  }

  function look(id: number): void {
    // It is red for longer when this fails, and that is all.
    macmail.actOnSending(id, 'look').then(refresh, () => {});
  }

  function heard(event: OutboxEvent): void {
    if (event.type === 'changed') void refresh();
    if (event.type === 'finishing') set({ isFinishing: event.isFinishing });
    if (event.type === 'demo-servers') set({ demoServers: event.mode });
    if (event.type === 'show') {
      set({ selected: event.id });
      mail.showOutbox();
      void refresh();
    }
  }

  macmail.onOutboxEvent(heard);
  macmail.onMailEvent((event) => {
    if (event.type !== 'everything-changed') return;
    if (!event.sameIds) {
      generation += 1;
      set({ messages: [], selected: undefined, failedAt: new Map() });
      mail.use.setState({ canUndoSend: false });
    }
    void refresh();
  });
  mail.use.subscribe(({ isOutboxShown }, before) => {
    if (isOutboxShown && !before.isOutboxShown) chooseFirst();
  });
  void refresh();

  return {
    use,
    select,
    selectNext,
    act,
    remove,
    chooseTime,
    sendLater,
    /** For the key and the command that delete. */
    removeSelected: () => {
      const message = messageOf(get().selected);
      const canDelete = message && choicesFor(message).some(({ action }) => action === 'delete');
      if (canDelete) remove(message);
    },
    undoLast,
    look,
    history: macmail.sendingHistory,
    skipFinishing: () => void macmail.skipFinishing().catch(mail.tell),
  };
}
