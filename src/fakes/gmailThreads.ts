import type { Plugin } from 'imapkit';

const idOf = /<[^<>\s]+>/g;

/** The IDs in a header of that name. A header can go on over several lines. */
function idsIn(head: string, name: string): string[] {
  const header = head.match(new RegExp(`^${name}:((?:.*\\r?\\n[ \\t])*.*)$`, 'im'));
  return header?.[1]?.match(idOf) ?? [];
}

/**
 * Gives a message the X-GM-THRID of a message that it answers or names, or that names it, as Gmail
 * does. By itself the server puts every message into a conversation of its own.
 */
export const gmailThreads: Plugin = (server) => {
  const threads = new Map<string, string>();
  server.messageHandlers.push((_server, message) => {
    const text = String(message.raw);
    const [head = ''] = text.split(/\r?\n\r?\n/, 1);
    const ids = ['Message-ID', 'In-Reply-To', 'References'].flatMap((name) => idsIn(head, name));
    const known = ids.flatMap((id) => threads.get(id) ?? [])[0];
    message['X-GM-THRID'] ??= known ?? message['X-GM-MSGID'];
    const thread = String(message['X-GM-THRID']);
    for (const id of ids) if (!threads.has(id)) threads.set(id, thread);
  });
};
