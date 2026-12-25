import { demoServerModes } from '../shared/outbox.ts';
import { namesOf } from '../shared/text.ts';
import type { MailWindow } from './mailWindow.ts';
import { useNow } from './OutboxList.tsx';
import { noticesOf, type OutboxWindow, type SendingNotice } from './outboxWindow.ts';
import { failedText, secondsUntil } from './outboxWords.ts';
import { laterWords } from './sendLater.ts';

/** More would cover the mail. The Outbox has all of them. */
const mostNotices = 4;

/** What becomes of the messages that the user has just sent, whatever the window shows. */
export function SendingNotices({ mail, outbox }: { mail: MailWindow; outbox: OutboxWindow }) {
  const isOutboxShown = mail.use((state) => state.isOutboxShown);
  const state = outbox.use();
  const now = useNow(noticesOf(state, Date.now()).length > 0);
  // Of those that failed, the Outbox itself says more.
  const notices = noticesOf(state, now).filter(({ kind }) => kind !== 'failed' || !isOutboxShown);
  const more = notices.length - mostNotices;
  return (
    <div role="status" className="sending-notices">
      {more > 0 && <p className="notice">{more} more in the Outbox</p>}
      {notices.slice(-mostNotices).map((notice) => (
        <NoticeLine key={notice.message.id} notice={notice} now={now} outbox={outbox} />
      ))}
      {state.isFinishing && (
        <p className="notice">
          <span className="notice-text">Finishing sending…</span>
          <button type="button" onClick={outbox.skipFinishing}>
            Skip
          </button>
        </p>
      )}
    </div>
  );
}

function NoticeLine(props: { notice: SendingNotice; now: number; outbox: OutboxWindow }) {
  const { notice, now, outbox } = props;
  const { id, recipients, nextAt } = notice.message;
  const people = namesOf(recipients);
  const start = notice.kind === 'sent' ? 'Sent' : 'Sending';
  return (
    <p className="notice">
      <span className="notice-text">
        {notice.kind === 'failed'
          ? failedText(notice.message)
          : `${start} to ${people}${notice.kind === 'later' ? ` ${laterWords(nextAt ?? now, now)}` : ''}`}
      </span>
      {notice.kind === 'undo' && (
        <>
          {/* A screen reader would say each number. */}
          <span className="countdown" aria-hidden>
            {secondsUntil(nextAt ?? now, now)} s
          </span>
          <button
            type="button"
            aria-label={`Undo sending to ${people}`}
            onClick={() => void outbox.act(id, 'edit')}
          >
            Undo
          </button>
        </>
      )}
    </p>
  );
}

/** Somebody who made the servers of the demo fail should not wonder about it later. */
export function DemoServersLine({ outbox }: { outbox: OutboxWindow }) {
  const mode = outbox.use((state) => state.demoServers);
  if (mode === null || mode === 'working') return null;
  return (
    <p>
      <span>Demo servers: {demoServerModes[mode]}. You can change this in the File menu.</span>
    </p>
  );
}
