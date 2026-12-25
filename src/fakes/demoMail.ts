/** Invented mail for demo mode. Every person, company and address in it is made up. */
import {
  gmailConversations,
  gmailUser,
  picturesFrom,
  zohoConversations,
  zohoUser,
} from './demoConversations.ts';
import { type Person, writeMessage } from './mime.ts';
import type { FakeMessage } from './server.ts';

export { gmailUser, zohoUser };

const hour = 60 * 60 * 1000;

export type Place = 'inbox' | 'archive' | 'drafts' | 'spam' | 'trash' | 'templates' | 'snoozed';

export interface DemoMessage {
  from: Person;
  hoursAgo: number;
  text: string;
  html?: string;
  files?: readonly { name: string; type: string; content: Buffer }[];
  cc?: readonly Person[];
  /** Received messages are read unless this says otherwise. */
  unread?: boolean;
  flagged?: boolean;
}

export interface Conversation {
  subject: string;
  /** Who takes part, apart from the owner of the account. */
  others: readonly Person[];
  place?: Place;
  labels?: readonly string[];
  /** Oldest first. Each one answers the one before. */
  messages: readonly DemoMessage[];
}

/** The folders for each place, and for the messages the owner sent. */
type Folders = Record<Place | 'sent', readonly string[]>;

function build(
  now: number,
  owner: Person,
  folders: Folders,
  conversations: readonly Conversation[],
): FakeMessage[] {
  const domain = owner.address.split('@')[1];
  return conversations.flatMap((conversation, number) => {
    const { others, place = 'inbox', labels = [] } = conversation;
    const references: string[] = [];
    return conversation.messages.map((message, position) => {
      const { from, text, html, files, cc, unread = false, flagged = false } = message;
      const id = `<demo-${number + 1}-${position + 1}@${domain}>`;
      const isOwn = from === owner;
      const isSent = isOwn && (place === 'inbox' || place === 'archive');
      const isAnswered = !isOwn && conversation.messages[position + 1]?.from === owner;
      const date = now - message.hoursAgo * hour;
      const raw = writeMessage({
        id,
        date,
        from,
        to: isOwn ? others : [owner, ...others.filter((person) => person !== from)],
        ...(cc ? { cc } : {}),
        subject: position === 0 ? conversation.subject : `Re: ${conversation.subject}`,
        text,
        ...(html ? { html } : {}),
        ...(files ? { attachments: files } : {}),
        references: [...references],
      });
      references.push(id);
      return {
        folders: [...folders[isSent ? 'sent' : place], ...labels],
        raw,
        date,
        flags: [
          ...(unread ? [] : ['\\Seen']),
          ...(flagged ? ['\\Flagged'] : []),
          ...(isAnswered ? ['\\Answered'] : []),
          ...(place === 'drafts' ? ['\\Draft'] : []),
        ],
      };
    });
  });
}

export function gmailDemoMail(now: number, pictures?: string): FakeMessage[] {
  const folders: Folders = {
    inbox: ['INBOX'],
    // The Gmail fake puts everything outside Trash and Spam in All Mail.
    archive: [],
    sent: ['[Gmail]/Sent Mail'],
    drafts: ['[Gmail]/Drafts'],
    spam: ['[Gmail]/Spam'],
    trash: ['[Gmail]/Trash'],
    templates: ['[Gmail]/Drafts'],
    snoozed: [],
  };
  const more = pictures === undefined ? [] : [picturesFrom(pictures)];
  return build(now, gmailUser, folders, [...gmailConversations, ...more]);
}

export function zohoDemoMail(now: number, hasArchive: boolean): FakeMessage[] {
  const folders: Folders = {
    inbox: ['INBOX'],
    archive: [hasArchive ? 'Archive' : 'INBOX'],
    sent: ['Sent'],
    drafts: ['Drafts'],
    spam: ['Spam'],
    trash: ['Trash'],
    templates: ['Templates'],
    snoozed: ['Snoozed'],
  };
  return build(now, zohoUser, folders, zohoConversations);
}
