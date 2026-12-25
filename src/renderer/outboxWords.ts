/** What the Outbox says about a message. */
import {
  type AttemptRecipient,
  hasBounced,
  isForLater,
  isUnsent,
  type OutboxAction,
  type OutboxAttempt,
  type OutboxHistory,
  type OutboxMessage,
  type OutboxRecipient,
  undelivered,
} from '../shared/outbox.ts';
import { inside, namesOf, short } from '../shared/text.ts';
import { laterNote, laterWords } from './sendLater.ts';

/** With a longer time than this a message waits for its day, and not for the user to undo it. */
const longestUndo = 60_000;

/** More of a server's words than a sentence, and less than a page. */
const mostWords = 300;

/** The words of a server begin with a number. The others are the app's own. */
const isServers = (words: string) => /^\d{3}[ -]/.test(words);

/** What somebody else wrote, in quotes, so that nobody takes it for the app's own words. */
export const quote = (words: string) =>
  isServers(words) ? `The server said: “${inside(short(words, mostWords))}”` : words;

/** The same as the second half of a sentence. */
function because(reason: string | null): string {
  if (!reason) return '';
  if (isServers(reason)) return `: “${inside(short(reason, 120))}”`;
  return `: ${reason.charAt(0).toLowerCase()}${reason.slice(1).replace(/\.$/, '')}`;
}

export const clockTime = (time: number, locale?: string) =>
  new Date(time).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });

/** The time alone today, and the day with it at another day. */
export function shortTime(time: number, now: number, locale?: string): string {
  const isToday = new Date(time).toDateString() === new Date(now).toDateString();
  if (isToday) return clockTime(time, locale);
  return new Date(time).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Never below zero, because a message can wait a little longer than its time. */
export const secondsUntil = (time: number, now: number) =>
  Math.max(0, Math.ceil((time - now) / 1_000));

/** Whether the user has just pressed Send and can still take it back. */
export const canUndo = ({ state, nextAt, plannedAt }: OutboxMessage, now: number) =>
  state === 'waiting' && plannedAt === undefined && nextAt !== null && nextAt - now <= longestUndo;

function whenItGoes(message: OutboxMessage, now: number): string {
  if (isForLater(message)) return laterWords(message.nextAt ?? now, now);
  if (!canUndo(message, now)) return `at ${shortTime(message.nextAt ?? now, now)}`;
  const seconds = secondsUntil(message.nextAt ?? now, now);
  return `in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
}

const whenItIsTried = ({ nextAt }: OutboxMessage, now: number) =>
  nextAt === null || nextAt <= now ? 'now' : `at ${shortTime(nextAt, now)}`;

const taken = ({ recipients }: OutboxMessage) =>
  recipients.filter(({ state }) => state === 'accepted');
const notTaken = ({ recipients }: OutboxMessage) =>
  recipients.filter(({ state }) => state !== 'accepted');

/** For a message that is sent again although nobody knows what became of the first time. */
const earlierTry = 'An earlier try may have arrived, but its answer is missing.';

/** Undefined when no report came back. */
export function bounceText(message: OutboxMessage): string | undefined {
  if (!hasBounced(message)) return undefined;
  const people = undelivered(message);
  return people.length > 0 ? `Not delivered to ${namesOf(people)}` : 'Not delivered to everybody';
}

/** One line for the list. */
export function stateText(message: OutboxMessage, now: number): string {
  const { reason } = message;
  switch (message.state) {
    case 'waiting':
      return `Sending ${whenItGoes(message, now)}`;
    case 'sending':
      return 'Sending…';
    case 'retrying':
      return `Trying again ${whenItIsTried(message, now)}${because(reason)}`;
    case 'unclear':
      return message.needsAnswer
        ? 'Needs your answer: did it arrive?'
        : 'Looking whether it was sent';
    case 'needs-attention':
      return message.isSignInRefused
        ? 'Needs your attention: the sign-in was refused'
        : `Needs your attention${because(reason)}`;
    case 'given-up':
      if (hasBounced(message)) break;
      if (message.mayHaveArrived) {
        return `Not known whether ${namesOf(notTaken(message))} got it`;
      }
      return taken(message).length > 0 ? `Not sent to ${namesOf(notTaken(message))}` : 'Not sent';
  }
  return bounceText(message) ?? 'Sent';
}

/** What a screen reader hears when the state changes. It has no numbers that change by themselves. */
export function stateAnnouncement(message: OutboxMessage): string {
  switch (message.state) {
    case 'waiting':
      return 'Waiting to be sent';
    case 'retrying':
      return message.mayHaveArrived
        ? `${earlierTry} MacMail tries again.`
        : 'Not sent yet. MacMail tries again.';
    default:
      return stateText(message, 0);
  }
}

/** After the first attempt did not work, for a user who has just pressed Send. */
export const failedText = (message: OutboxMessage) =>
  message.state === 'unclear' || message.mayHaveArrived
    ? `No answer yet for the message to ${namesOf(notTaken(message))}. See the Outbox.`
    : `Not sent to ${namesOf(notTaken(message))} yet. It is in the Outbox.`;

/** What happened, for the message that is chosen. */
export function whatHappened(message: OutboxMessage, now: number): string {
  const got = taken(message);
  const others = notTaken(message);
  if (message.mayHaveArrived) {
    const again = whatHappensAgain(message, now);
    if (again) return `${again} ${earlierTry}`;
  }
  switch (message.state) {
    case 'waiting':
      return `This message is sent ${whenItGoes(message, now)}. Until then you can take it back.${isForLater(message) ? ` ${laterNote}` : ''}`;
    case 'sending':
      return 'This message is being sent.';
    case 'retrying': {
      const when = `MacMail tries again ${whenItIsTried(message, now)}.`;
      return got.length > 0
        ? `This message was sent to ${namesOf(got)}, but not to ${namesOf(others)} yet. ${when}`
        : `This message is not sent yet. ${when}`;
    }
    case 'unclear': {
      const start = 'The server got this message, but its answer is missing.';
      return message.needsAnswer
        ? `${start} MacMail could not find out whether it was sent, so please say what to do.`
        : `${start} MacMail is looking in Sent whether it was sent.`;
    }
    case 'needs-attention':
      if (message.isSignInRefused) {
        return 'This message is not sent, because the server refused the name or password of the account. You can change them in Settings.';
      }
      return got.length > 0
        ? `This message was sent to ${namesOf(got)}, but not to ${namesOf(others)}.`
        : 'This message could not be sent.';
    case 'given-up':
      return got.length > 0
        ? `This message was sent to ${namesOf(got)}. You decided not to send it to ${namesOf(others)}.`
        : 'You took this message out of the Outbox.';
    default: {
      const bounce = bounceText(message);
      if (bounce) return `This message was sent, but a report came back: ${lower(bounce)}.`;
      return message.state === 'confirmed'
        ? 'This message was sent.'
        : 'This message was sent. There is no copy of it in Sent so far.';
    }
  }
}

/** The same without a word that nobody has it. Undefined where the usual words have none. */
function whatHappensAgain(message: OutboxMessage, now: number): string | undefined {
  const got = taken(message);
  const others = namesOf(notTaken(message));
  const start = got.length > 0 ? `This message was sent to ${namesOf(got)}. ` : '';
  switch (message.state) {
    case 'retrying':
      return `${start}MacMail tries again ${whenItIsTried(message, now)} to send it to ${others}.`;
    case 'needs-attention':
      return message.isSignInRefused
        ? `${start}It cannot be sent to ${others} again, because the server refused the name or password of the account. You can change them in Settings.`
        : `${start}The last try to send it to ${others} did not work.`;
    case 'given-up':
      return `${start}You decided not to send it to ${others} again.`;
    default:
      return undefined;
  }
}

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** What became of the message for one of its recipients. */
export function recipientText(recipient: OutboxRecipient, message: OutboxMessage): string {
  if (recipient.bounce) return 'Not delivered';
  if (recipient.state === 'accepted') return 'Taken by the server';
  if (recipient.state === 'refused') return 'Refused by the server';
  if (message.state === 'unclear' || message.mayHaveArrived) return 'Not known';
  return message.state === 'given-up' ? 'Not sent' : 'Not sent yet';
}

export interface Choice {
  action:
    | Extract<OutboxAction, 'send-now' | 'edit' | 'delete' | 'send-again' | 'mark-as-sent'>
    /** Asks for another time. */
    | 'send-later';
  label: string;
  /** What can go wrong. */
  risk?: string;
}

/** Only what the engine allows in this state. */
export function choicesFor(message: OutboxMessage): Choice[] {
  const remove: Choice = { action: 'delete', label: 'Delete…' };
  switch (message.state) {
    case 'waiting':
    case 'retrying':
    case 'needs-attention': {
      const label = taken(message).length > 0 ? 'Send to the Others Again' : 'Send Now';
      const time: Choice = { action: 'send-later', label: 'Choose Another Time…' };
      const risk = message.mayHaveArrived && {
        risk: 'If an earlier try did arrive, sending it makes a second copy.',
      };
      return [
        { action: 'send-now', label, ...risk },
        ...(isForLater(message) ? [time] : []),
        { action: 'edit', label: 'Edit', ...risk },
        remove,
      ];
    }
    case 'unclear':
      // Until then the app finds out by itself, and that is better than a guess.
      if (!message.needsAnswer) return [];
      return [
        {
          action: 'send-again',
          label: 'Send Again',
          risk: 'If it did arrive, everybody gets it twice.',
        },
        {
          action: 'mark-as-sent',
          label: 'Mark as Sent',
          risk: 'If it did not arrive, nobody gets it.',
        },
        remove,
      ];
    default:
      return [];
  }
}

/** What the question before deleting says. */
export function deletingText(message: OutboxMessage): string {
  if (message.state === 'unclear') {
    return 'It may have arrived. MacMail does not send it again, and keeps no copy.';
  }
  const got = taken(message);
  const others = namesOf(notTaken(message));
  if (got.length > 0) {
    const start = `It was sent to ${namesOf(got)} already.`;
    return message.mayHaveArrived
      ? `${start} An earlier try may have reached ${others} too. MacMail does not send it again.`
      : `${start} ${others} will not get it.`;
  }
  return message.mayHaveArrived
    ? 'An earlier try may have arrived. MacMail does not send it again. A copy goes to Trash.'
    : 'It is not sent to anybody. A copy goes to Trash.';
}

/** After the engine said that something came too late. */
export function tooLateText(
  action: Choice['action'] | OutboxAction,
  message: OutboxMessage | undefined,
): string {
  const start =
    action === 'edit' ? 'It was too late to take the message back.' : 'It was too late.';
  if (!message) return `${start} The message is not in the Outbox any more.`;
  if (message.state === 'sending') return `${start} It is being sent.`;
  if (!isUnsent(message)) return `${start} It was sent.`;
  return `${start} It was tried meanwhile. Look at it in the Outbox.`;
}

/** What is said when an action was done and the message is out of sight. */
export function doneText(
  action: OutboxAction,
  message: OutboxMessage | undefined,
): string | undefined {
  if (action === 'edit') {
    return message?.mayHaveArrived
      ? 'The message is a draft again. An earlier try may have arrived.'
      : 'Not sent. The message is a draft again.';
  }
  if (action === 'delete') return 'Deleted the message';
  return action === 'mark-as-sent' ? 'Marked the message as sent' : undefined;
}

export interface HistoryLine {
  at: number;
  text: string;
  /** What the server said, or the app. */
  words: string | null;
  recipients: { address: string; text: string; words: string | null }[];
}

const stopped: Record<OutboxAttempt['reached'], string> = {
  connecting: 'The server could not be reached',
  'signing-in': 'It stopped at the sign-in',
  addressing: 'It stopped before the message itself',
  body: 'It stopped while the message was on its way',
  'handed-over': 'It stopped after the message was handed over',
  answered: 'The server did not take the message',
};

function attemptText({ result, reached, recipients }: OutboxAttempt): string {
  if (result === null) return 'Sending…';
  if (result === 'unclear') return 'The message was handed over, but the answer is missing';
  if (result !== 'accepted') return stopped[reached];
  const isForAll = recipients.every(({ answer }) => answer === 'taken');
  return isForAll ? 'The server took the message' : 'The server took the message for some';
}

/** The server answers about each address before it gets the message, which can still go wrong. */
const answers: Record<NonNullable<AttemptRecipient['answer']>, string> = {
  taken: 'address accepted',
  refused: 'refused',
  later: 'not now',
};

/** All that happened to a message, oldest first. */
export function historyLines({ message, attempts }: OutboxHistory): HistoryLine[] {
  const lines: HistoryLine[] = [
    { at: message.savedAt, text: 'You pressed Send', words: null, recipients: [] },
  ];
  for (const attempt of attempts) {
    lines.push({
      at: attempt.startedAt,
      text: attemptText(attempt),
      words: attempt.words,
      recipients: attempt.recipients.flatMap(({ address, answer, words }) =>
        answer === null ? [] : [{ address, text: answers[answer], words }],
      ),
    });
  }
  if (message.confirmedAt !== null) {
    lines.push({ at: message.confirmedAt, text: 'A copy is in Sent', words: null, recipients: [] });
  }
  if (message.bouncedAt !== null) {
    const text = 'A report came back: the message was not delivered to everybody';
    lines.push({ at: message.bouncedAt, text, words: null, recipients: [] });
  }
  for (const { address, name, bounce } of message.recipients) {
    if (!bounce) continue;
    const text = `A report came back: not delivered to ${namesOf([{ name, address }])}`;
    lines.push({ at: bounce.at, text, words: bounce.words, recipients: [] });
  }
  return lines.sort((a, b) => a.at - b.at);
}
