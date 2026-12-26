import type { Bridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import type { Address, MessageDetails } from '../shared/mail.ts';
import type { PrintedMessage } from '../shared/print.ts';
import { printScale } from './measuring.ts';
import { cleanMessage } from './messageFrame.ts';
import type { OpenMessage, Thread } from './reading.ts';
import { fullDate, nameOf, oneLine, subjectOf } from './words.ts';

interface State {
  open: OpenMessage | undefined;
  thread: Thread | undefined;
  isOutboxShown: boolean;
}

/** The message with the keyboard, or the newest that is open. Undefined until it can be read. */
export function messageToPrint({ open, thread, isOutboxShown }: State): OpenMessage | undefined {
  if (isOutboxShown) return undefined;
  const newest = thread?.messages.findLast(({ id }) => thread.opened.has(id));
  const wanted = !thread || thread.hasFocus ? open : newest && thread.opened.get(newest.id);
  return wanted?.body && (wanted.details ?? wanted.summary) ? wanted : undefined;
}

type Head = Pick<MessageDetails, 'from' | 'to' | 'date'> &
  Partial<Pick<MessageDetails, 'cc' | 'bcc'>>;

const written = (person: Address) => {
  const name = nameOf(person);
  return name === person.address ? name : `${name} <${oneLine(person.address)}>`;
};

/** What stands above the text on paper. */
export function printedLines(
  { from, to, cc = [], bcc = [], date }: Head,
  files: readonly string[],
): PrintedMessage['lines'] {
  const people = (some: readonly Address[]) => some.map(written).join(', ');
  return [
    { label: 'From', text: people(from) || 'No Sender' },
    { label: 'To', text: people(to) },
    { label: 'Cc', text: people(cc) },
    { label: 'Bcc', text: people(bcc) },
    { label: 'Date', text: fullDate(date) },
    { label: 'Attachments', text: files.map(oneLine).join(', ') },
  ].filter(({ text }) => text !== '');
}

/** Prints a message with the pictures that the window shows. */
export async function printOpenMessage(
  macmail: Pick<Bridge, 'printMessage'>,
  { body, details, summary, pictures }: OpenMessage,
  tell: (failure: CallFailure) => void,
): Promise<void> {
  const head = details ?? summary;
  if (!body || !head) return;
  const message = cleanMessage(body, pictures?.loaded ?? new Map());
  try {
    await macmail.printMessage({
      kind: message.kind === 'text' ? 'text' : 'html',
      html: message.html,
      scale: await printScale(message),
      subject: subjectOf(head.subject),
      lines: printedLines(
        head,
        body.attachments.map(({ name }) => name),
      ),
    });
  } catch (failure) {
    tell(failure as CallFailure);
  }
}
