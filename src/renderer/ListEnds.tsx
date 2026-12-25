import { useShallow } from 'zustand/react/shallow';
import type { CommandName } from '../shared/commands.ts';
import type { ListFilter } from '../shared/lists.ts';
import { mostFromServer } from '../shared/lists.ts';
import { focusList } from './MessageList.tsx';
import type { MailWindow } from './mailWindow.ts';
import { accountName, inside, messages, number } from './words.ts';

const filters: readonly { filter: ListFilter; command: CommandName; label: string }[] = [
  { filter: 'unread', command: 'only-unread', label: 'Unread' },
  { filter: 'flagged', command: 'only-flagged', label: 'Flagged' },
  { filter: 'attachments', command: 'only-attachments', label: 'Attachments' },
];

/** What a list is of when these filters are on. */
export function filterText(on: readonly ListFilter[]): string {
  const marks = filters.filter(({ filter }) => filter !== 'attachments' && on.includes(filter));
  const kind = marks.map(({ filter }) => filter).join(', ');
  const files = on.includes('attachments') ? ' with attachments' : '';
  return `Only ${kind ? `${kind} ` : ''}messages${files}`;
}

/** At the top of the list: what of it to show. */
export function FilterBar({ mail }: { mail: MailWindow }) {
  const on = mail.use(useShallow(({ list }) => list?.view.filters ?? []));
  return (
    <div className="filters">
      {/* biome-ignore lint/a11y/useSemanticElements: a field set is for forms. */}
      <div role="group" aria-label="Show only">
        {filters.map(({ filter, command, label }) => (
          <button
            key={filter}
            type="button"
            className="quiet"
            aria-pressed={on.includes(filter)}
            title={`Show only ${filterName(filter)}`}
            // As on a Mac, a click on a button leaves the keyboard where it is.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void mail.carryOut(command)}
          >
            {label}
          </button>
        ))}
      </div>
      <p role="status">
        {on.length > 0 && (
          <>
            <span>{filterText(on)}</span>
            <button
              type="button"
              className="quiet show-all"
              onClick={() => {
                mail.showEverything();
                focusList();
              }}
            >
              Show All
            </button>
          </>
        )}
      </p>
    </div>
  );
}

const filterName = (filter: ListFilter) =>
  filter === 'attachments' ? 'messages with attachments' : `${filter} messages`;

/** At the end of the results of a search: what the servers have beyond them. */
export function ServerSearchEnd({ mail }: { mail: MailWindow }) {
  const isShown = mail.use(({ list }) => list?.view.search !== undefined && list.isRead);
  const search = mail.use((state) => state.serverSearch);
  const accounts = mail.use((state) => state.accounts);
  if (!isShown) return null;
  if (!search) {
    return (
      <div className="server-search">
        <button type="button" onClick={mail.searchServers}>
          Search on the Server
        </button>
      </div>
    );
  }
  const { isRunning, count, cut, failures } = search;
  return (
    <div className="server-search" role="status">
      {isRunning ? (
        <p>
          Searching on the server…{' '}
          <button
            type="button"
            onClick={() => {
              mail.haltServerSearch();
              focusList();
            }}
          >
            Stop
          </button>
        </p>
      ) : (
        <p>
          {count === 0 ? 'Nothing more on the server.' : `${messages(count)} more on the server.`}
        </p>
      )}
      {cut.map((id) => (
        <p key={id}>
          {inside(accountName(accounts, id))} has more. Only the newest {number(mostFromServer)} are
          here. Another word makes it fewer.
        </p>
      ))}
      {failures.map(({ account, reason }) => (
        <p key={account}>
          Not all of {inside(accountName(accounts, account))} was searched. {reason}
        </p>
      ))}
    </div>
  );
}
