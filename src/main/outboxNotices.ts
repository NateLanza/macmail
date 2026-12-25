import { Notification } from 'electron';
import type { OutboxAlert, OutboxMessage } from '../shared/outbox.ts';
import { undelivered } from '../shared/outbox.ts';
import { namesOf, short, subjectOf } from '../shared/text.ts';

const titles: Record<OutboxAlert, string> = {
  late: 'Not sent after 15 minutes',
  'needs-attention': 'A message could not be sent',
  'needs-answer': 'Did this message arrive?',
  bounced: 'A message was not delivered',
};

/** For one of which an earlier try may have arrived. */
const titlesAgain: Partial<typeof titles> = {
  late: 'Not sent again after 15 minutes',
  'needs-attention': 'A message could not be sent again',
};

/** No words of a server, because everybody who sees the screen can read it. */
export function noticeText(
  alert: OutboxAlert,
  message: OutboxMessage,
): { title: string; body: string } {
  const { recipients, subject } = message;
  const failed = alert === 'bounced' ? undelivered(message) : [];
  const people = namesOf(failed.length > 0 ? failed : recipients);
  const title = (message.mayHaveArrived && titlesAgain[alert]) || titles[alert];
  return { title, body: `${people}: ${short(subjectOf(subject), 80)}` };
}

/** The one for all messages that went later than the user had chosen. */
export function missedText(messages: readonly OutboxMessage[]): { title: string; body: string } {
  const [first] = messages;
  const body =
    messages.length === 1 && first
      ? short(subjectOf(first.subject), 80)
      : `${messages.length} messages`;
  return { title: 'Sent later than planned', body };
}

/**
 * The system's notifications about messages that did not arrive. Where the user does not allow
 * them nothing is shown, and the red Outbox says the same.
 */
export class OutboxNotices {
  /** The last one for each message. Without this, nothing would hold them, and clicks get lost. */
  readonly #shown = new Map<number, Notification>();
  readonly #onClick: (id: number) => void;

  constructor(onClick: (id: number) => void) {
    this.#onClick = onClick;
  }

  show(alert: OutboxAlert, message: OutboxMessage): Notification {
    return this.#show(message.id, noticeText(alert, message));
  }

  /** One for all of them. A click leads to the newest. */
  showMissed(messages: readonly OutboxMessage[]): Notification {
    return this.#show(Math.max(...messages.map(({ id }) => id)), missedText(messages));
  }

  #show(id: number, text: { title: string; body: string }): Notification {
    this.#shown.get(id)?.close();
    const notice = new Notification(text);
    this.#shown.set(id, notice);
    notice.on('click', () => this.#onClick(id));
    notice.show();
    return notice;
  }

  /** When an id can stand for another message from now on. */
  clear(): void {
    for (const notice of this.#shown.values()) notice.close();
    this.#shown.clear();
  }
}
