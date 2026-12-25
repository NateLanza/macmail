import { useEffect, useRef, useState } from 'react';
import type { Bridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import type { ReadableMessage } from '../shared/mail.ts';
import { frameMessage } from './messageFrame.ts';

/** Stands in for the real window: it shows one message by its number and has no design. */
export function MainWindow({ macmail }: { macmail: Bridge }) {
  const [id, setId] = useState<number>();
  const [message, setMessage] = useState<ReadableMessage>();
  const [remotePictures, setRemotePictures] = useState(0);
  const [link, setLink] = useState('');
  const [notice, setNotice] = useState('');
  const place = useRef<HTMLDivElement>(null);

  useEffect(() => macmail.onLinkTarget(setLink), [macmail]);
  useEffect(
    () =>
      macmail.onMailEvent((event) => {
        if (event.type === 'everything-changed' && !event.sameIds) setId(undefined);
      }),
    [macmail],
  );
  useEffect(() => {
    let isWanted = true;
    async function show(wanted: number) {
      const answer = await macmail.readMessage(wanted);
      if (!isWanted) return;
      const frame = await frameMessage(macmail, answer);
      if (!isWanted) return;
      setMessage(answer);
      setRemotePictures(frame.remotePictures);
      place.current?.replaceChildren(frame.element);
    }
    setMessage(undefined);
    setNotice('');
    place.current?.replaceChildren();
    if (id !== undefined) show(id).catch(({ message }: CallFailure) => setNotice(message));
    return () => {
      isWanted = false;
    };
  }, [macmail, id]);

  const attempt = (work: Promise<unknown>) => {
    setNotice('');
    work.catch(({ message }: CallFailure) => setNotice(message));
  };
  return (
    <main>
      <label>
        Message{' '}
        <input
          type="number"
          onChange={({ target }) =>
            setId(target.valueAsNumber > 0 ? target.valueAsNumber : undefined)
          }
        />
      </label>
      <p role="status">{notice}</p>
      <div className="message" ref={place} />
      {message && (
        <>
          <p>Remote pictures: {remotePictures}</p>
          <ul>
            {message.attachments.map(({ index, name }) => (
              <li key={index}>
                {name}{' '}
                <button
                  type="button"
                  onClick={() => attempt(macmail.saveAttachment(message.id, index))}
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => attempt(macmail.previewAttachment(message.id, index))}
                >
                  Quick Look
                </button>
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => attempt(macmail.saveAllAttachments(message.id))}>
            Save All
          </button>
        </>
      )}
      <p className="link">{link}</p>
    </main>
  );
}
