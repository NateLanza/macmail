/** Writes the source of invented messages for the fake mail servers. */

export interface Person {
  name: string;
  address: string;
}

export interface Attachment {
  name: string;
  type: string;
  content: Buffer;
}

export interface MessageParts {
  id: string;
  date: number;
  from: Person;
  to: readonly Person[];
  cc?: readonly Person[];
  subject: string;
  text: string;
  html?: string;
  attachments?: readonly Attachment[];
  /** Message-IDs of the conversation so far, oldest first. The message answers the last one. */
  references?: readonly string[];
}

/** RFC 2047 allows 75 characters for an encoded word, which leaves room for 45 bytes. */
const encodedWordBytes = 45;

function encodeWords(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let word = '';
  for (const character of text) {
    if (Buffer.byteLength(word + character) > encodedWordBytes) {
      words.push(word);
      word = '';
    }
    word += character;
  }
  words.push(word);
  return words.map((part) => `=?UTF-8?B?${Buffer.from(part).toString('base64')}?=`).join('\r\n ');
}

function formatPeople(people: readonly Person[]): string {
  return people
    .map(({ name, address }) => {
      const plain = /^[\x20-\x7e]*$/.test(name);
      return `${plain ? `"${name}"` : encodeWords(name)} <${address}>`;
    })
    .join(',\r\n ');
}

function base64Lines(content: Buffer): string {
  return content.toString('base64').replace(/.{76}(?=.)/g, '$&\r\n');
}

function part(headers: readonly string[], content: Buffer): string {
  return [...headers, 'Content-Transfer-Encoding: base64', '', base64Lines(content)].join('\r\n');
}

function multipart(kind: string, boundary: string, parts: readonly string[]): string {
  return [
    `Content-Type: multipart/${kind}; boundary="${boundary}"`,
    '',
    ...parts.map((content) => `--${boundary}\r\n${content}`),
    `--${boundary}--`,
  ].join('\r\n');
}

export function writeMessage(message: MessageParts): string {
  const { references = [], attachments = [] } = message;
  const text = part(['Content-Type: text/plain; charset=utf-8'], Buffer.from(message.text));
  const body = message.html
    ? multipart('alternative', 'text-or-html', [
        text,
        part(['Content-Type: text/html; charset=utf-8'], Buffer.from(message.html)),
      ])
    : text;
  const files = attachments.map(({ name, type, content }) =>
    part([`Content-Type: ${type}`, `Content-Disposition: attachment; filename="${name}"`], content),
  );
  const headers = [
    `Date: ${new Date(message.date).toUTCString().replace('GMT', '+0000')}`,
    `From: ${formatPeople([message.from])}`,
    `To: ${formatPeople(message.to)}`,
    ...(message.cc ? [`Cc: ${formatPeople(message.cc)}`] : []),
    `Subject: ${encodeWords(message.subject)}`,
    `Message-ID: ${message.id}`,
    ...(references.length > 0
      ? [`In-Reply-To: ${references.at(-1)}`, `References: ${references.join('\r\n ')}`]
      : []),
    'MIME-Version: 1.0',
  ];
  const content = files.length > 0 ? multipart('mixed', 'with-files', [body, ...files]) : body;
  return `${headers.join('\r\n')}\r\n${content}\r\n`;
}
