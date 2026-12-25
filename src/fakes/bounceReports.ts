/**
 * The reports that come back when a message could not be delivered. They are written from memory of
 * the documented format (RFC 3464) and of how the reports of Gmail and Zoho look, and were not
 * compared with real ones.
 */
import { randomUUID } from 'node:crypto';

export interface Undelivered {
  /** Who has sent it. */
  user: string;
  now: number;
  /** The message as the server has it. */
  source: Buffer;
  /** Those who did not get it. */
  failed: readonly string[];
}

/** Whole messages, in the order in which they arrive. */
export type WriteReports = (undelivered: Undelivered) => string[];

const unknownUser = '5.1.1 The email account that you tried to reach does not exist.';

/** One report for each recipient, with the whole message in it, and before it a word of delay. */
export const gmailReports: WriteReports = ({ user, now, source, failed }) =>
  failed.flatMap((address) =>
    (['delayed', 'failed'] as const).map((action) => {
      const isFailed = action === 'failed';
      const words = isFailed ? `550-${unknownUser}` : '451 4.4.1 The server did not answer.';
      return write(user, now, {
        from: 'Mail Delivery Subsystem <mailer-daemon@gmail.example>',
        subject: `Delivery Status Notification (${isFailed ? 'Failure' : 'Delay'})`,
        headers: isFailed ? [`X-Failed-Recipients: ${address}`] : [],
        text: isFailed
          ? `Your message wasn't delivered to ${address}.`
          : `There was a temporary problem delivering your message to ${address}.`,
        status: [
          ['Reporting-MTA: dns; gmail.example', `Arrival-Date: ${dateText(now)}`],
          [
            `Final-Recipient: rfc822; ${address}`,
            `Action: ${action}`,
            `Status: ${isFailed ? '5.1.1' : '4.4.1'}`,
            `Diagnostic-Code: smtp; ${words}`,
            `Last-Attempt-Date: ${dateText(now)}`,
          ],
        ],
        original: ['message/rfc822', source.toString('latin1')],
      });
    }),
  );

/** One report for all recipients, with the headers of the message in it. */
export const zohoReports: WriteReports = ({ user, now, source, failed }) => {
  const [headers = ''] = source.toString('latin1').split('\r\n\r\n');
  return [
    write(user, now, {
      from: 'mailer-daemon@mail.zoho.example',
      subject: 'Undelivered Mail Returned to Sender',
      headers: [],
      text: `This message could not be delivered to:\r\n\r\n${failed.join('\r\n')}`,
      status: [
        ['Reporting-MTA: dns; mail.zoho.example', `Arrival-Date: ${dateText(now)}`],
        ...failed.map((address) => [
          `Original-Recipient: rfc822; ${address}`,
          `Final-Recipient: rfc822; ${address}`,
          'Action: failed',
          'Status: 5.1.1',
          `Diagnostic-Code: smtp; 550 ${unknownUser}`,
        ]),
      ],
      original: ['text/rfc822-headers', headers],
    }),
  ];
};

interface Report {
  from: string;
  subject: string;
  headers: string[];
  text: string;
  /** The fields about the message, and then those about each recipient. */
  status: string[][];
  /** The type of the last part, and what is in it. */
  original: [type: string, content: string];
}

function write(user: string, now: number, report: Report): string {
  const { from, subject, headers, text, status, original } = report;
  const boundary = randomUUID();
  const parts = [
    ['text/plain; charset=utf-8', text],
    ['message/delivery-status', status.map((fields) => fields.join('\r\n')).join('\r\n\r\n')],
    original,
  ];
  return [
    `Date: ${dateText(now)}`,
    `From: ${from}`,
    `To: ${user}`,
    `Subject: ${subject}`,
    `Message-ID: <${randomUUID()}@mail.example>`,
    'Auto-Submitted: auto-replied',
    ...headers,
    'MIME-Version: 1.0',
    `Content-Type: multipart/report; boundary="${boundary}";`,
    ' report-type=delivery-status',
    '',
    ...parts.map(
      ([type, content]) => `--${boundary}\r\nContent-Type: ${type}\r\n\r\n${content}\r\n`,
    ),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

const dateText = (time: number) => new Date(time).toUTCString().replace('GMT', '+0000');
