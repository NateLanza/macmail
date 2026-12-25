import type { NewMail, NewMessage } from '../shared/mail.ts';
import type { Settings } from '../shared/settings.ts';
import { namesOf, short, subjectOf } from '../shared/text.ts';

export interface NewMailNotice {
  title: string;
  body: string;
  /** The message that a click leads to. */
  message: NewMessage;
}

/** More than this at a time have one notification together. */
const mostSingle = 3;

/** The notifications for mail that has come in at a time, as the settings want them. */
export function newMailNotices(
  { messages, isAfterGap }: NewMail,
  about: Settings['notifiesAbout'] = 'all',
): NewMailNotice[] {
  const wanted = messages.filter(
    ({ account }) => about === 'all' || (about !== 'none' && about.includes(account)),
  );
  const [newest] = wanted;
  if (!newest) return [];
  if (wanted.length === 1 || (!isAfterGap && wanted.length <= mostSingle)) {
    // The newest is shown last, so that it is on top.
    return wanted.toReversed().map((message) => ({
      title: namesOf(message.from.slice(0, 1)) || 'No Sender',
      body: short(subjectOf(message.subject), 80),
      message,
    }));
  }
  const senders = new Map(
    wanted.flatMap(({ from: [person] }) => (person ? [[person.address, person]] : [])),
  );
  return [
    {
      title: `${wanted.length.toLocaleString()} new messages`,
      body: senders.size > 0 ? `From ${namesOf([...senders.values()], 3)}` : '',
      message: newest,
    },
  ];
}
