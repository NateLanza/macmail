import { useEffect, useRef, useState } from 'react';
import {
  accountCheckStepIds,
  accountCheckSteps,
  checkResultLabels,
  seconds,
} from '../shared/accountCheck.ts';
import type { ListedAccount } from '../shared/settings.ts';
import type { SettingsStore } from './settingsWindow.ts';
import { oneLine } from './words.ts';

interface AccountCheckProps {
  settings: SettingsStore;
  account: ListedAccount;
}

/** Says what the check will do, then what it does, and at the end what it found. */
export function AccountCheck({ settings, account: { id, name } }: AccountCheckProps) {
  const check = settings.use((state) => state.check);
  const [isCopied, setIsCopied] = useState(false);
  const main = useRef<HTMLButtonElement>(null);
  const isRunning = check?.isRunning === true;
  // A button that was pressed is gone, and the one in its place gets the keyboard.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it has to run when the button changes.
  useEffect(() => main.current?.focus(), [check === undefined, isRunning]);
  const back = () => settings.open({ kind: 'list' });
  const title = <h1>Check “{oneLine(name)}”</h1>;

  if (!check) {
    return (
      <section className="scrolls">
        {title}
        <p>
          MacMail signs in and sends one test message from this account to itself. It flags, files
          and moves that message, and then deletes it forever. This shows whether everything works
          with the servers of this account.
        </p>
        <p>
          No other message is touched. It can take a few minutes, and you can stop it at any time.
        </p>
        <div className="answers">
          <button type="button" onClick={back}>
            Cancel
          </button>
          <button
            ref={main}
            type="button"
            className="main-answer"
            onClick={() => void settings.runCheck(id)}
          >
            Start the Check
          </button>
        </div>
      </section>
    );
  }

  const next = accountCheckStepIds[check.lines.length];
  return (
    <section className="check">
      <div className="scrolls">
        {title}
        <ul className="lines" aria-live="polite">
          {check.lines.map(({ step, result, detail, milliseconds }) => (
            <li key={step} data-result={result}>
              <span className="result">{checkResultLabels[result]}</span>
              <span>
                {accountCheckSteps[step]}
                {milliseconds !== null && <span className="note"> {seconds(milliseconds)}</span>}
                {detail && <span className="note detail">{detail}</span>}
              </span>
            </li>
          ))}
          {isRunning && next && (
            <li>
              <span className="result">{check.isStopping ? 'Stopping' : 'Now'}</span>
              <span>{accountCheckSteps[next]}</span>
            </li>
          )}
        </ul>
      </div>
      <div className="actions">
        <p role="status">
          {check.report?.left}
          {check.failure &&
            `${check.failure} The check did not end, so its test message can still be on the server.`}
          {isCopied && ' Copied.'}
        </p>
        {isRunning ? (
          <button
            ref={main}
            type="button"
            aria-disabled={check.isStopping}
            onClick={() => {
              if (!check.isStopping) settings.stopCheck();
            }}
          >
            Stop
          </button>
        ) : (
          <>
            {check.report && (
              <button type="button" onClick={async () => setIsCopied(await settings.copyReport())}>
                Copy Report
              </button>
            )}
            <button ref={main} type="button" onClick={back}>
              Done
            </button>
          </>
        )}
      </div>
    </section>
  );
}
