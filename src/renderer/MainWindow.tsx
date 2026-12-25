import {
  type CSSProperties,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useShallow } from 'zustand/react/shallow';
import { type ChosenCommand, isTextEdit } from '../shared/commands.ts';
import { allAccounts } from '../shared/lists.ts';
import { Dialogs } from './Dialogs.tsx';
import { combinedFolder, mailboxName } from './folders.ts';
import { Icon } from './icons.tsx';
import { type Layout, paneWidths } from './layout.ts';
import { focusList, MessageList } from './MessageList.tsx';
import { MessagePane } from './MessagePane.tsx';
import { folderOf, type MailWindow } from './mailWindow.ts';
import { OutboxList } from './OutboxList.tsx';
import { OutboxPane } from './OutboxPane.tsx';
import { type OutboxWindow, parts } from './outboxWindow.ts';
import { DemoServersLine, SendingNotices } from './SendingNotices.tsx';
import { Sidebar } from './Sidebar.tsx';
import { Toolbar } from './Toolbar.tsx';
import { messages, number, oneLine } from './words.ts';

const searchId = 'search';

const isTextField = (element: Element | null): element is HTMLInputElement =>
  element instanceof HTMLInputElement && ['text', 'search'].includes(element.type);

/**
 * On a Mac, Command-Delete removes everything before the cursor, or what is selected. The menu item
 * with the same shortcut only does the second.
 */
function selectToStart(field: HTMLInputElement): void {
  const { selectionStart, selectionEnd } = field;
  if (selectionStart === selectionEnd) field.setSelectionRange(0, selectionEnd);
}

/** What the menu bar asks for. Where text can be edited, the Edit menu is about that text. */
function answerCommand(
  mail: MailWindow,
  outbox: OutboxWindow,
  { name, isByShortcut }: ChosenCommand,
): void {
  const { activeElement } = document;
  if (isTextEdit(name)) {
    const isInMessage = activeElement instanceof HTMLIFrameElement;
    const isInText = isTextField(activeElement);
    if (name === 'delete' && isByShortcut && isInText) selectToStart(activeElement);
    if (isInText || (isInMessage && name === 'select-all')) {
      mail.macmail.editText(name).catch(mail.tell);
      return;
    }
    if (name === 'select-all' && activeElement instanceof HTMLPreElement) {
      getSelection()?.selectAllChildren(activeElement);
      return;
    }
  }
  if (name === 'search') {
    const field = document.getElementById(searchId);
    // A dialog keeps the keyboard.
    if (field instanceof HTMLInputElement && !mail.use.getState().dialog) field.select();
    return;
  }
  if (name === 'undo-send') outbox.undoLast();
  else if (name === 'delete' && mail.use.getState().isOutboxShown) outbox.removeSelected();
  else void mail.carryOut(name);
}

function useWindowWidth(): number {
  return useSyncExternalStore(
    (onChange) => {
      addEventListener('resize', onChange);
      return () => removeEventListener('resize', onChange);
    },
    () => innerWidth,
  );
}

/** Changes at midnight, or a little later, because "Yesterday" is then another day. */
function useToday(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => {
      const isSameDay = new Date().toDateString() === new Date(now).toDateString();
      if (!isSameDay) setNow(Date.now());
    }, 30_000);
    return () => clearInterval(timer);
  }, [now]);
  return now;
}

interface Windows {
  mail: MailWindow;
  outbox: OutboxWindow;
}

export function MainWindow({ mail, outbox }: Windows) {
  const layout = mail.use((state) => state.layout);
  const list = mail.use((state) => state.list);
  const hasNoAccounts = mail.use((state) => state.hasNoAccounts);
  const isOutboxShown = mail.use((state) => state.isOutboxShown);
  const width = useWindowWidth();
  const now = useToday();
  const widths = paneWidths(layout, width);

  useEffect(() => {
    const answer = (command: ChosenCommand) => answerCommand(mail, outbox, command);
    const stops = [mail.start(), mail.macmail.onCommand(answer)];
    addEventListener('online', mail.networkReturned);
    return () => {
      for (const stop of stops) stop();
      removeEventListener('online', mail.networkReturned);
    };
  }, [mail, outbox]);
  // Another folder or a search is another list on the page, and the keyboard goes along with it.
  const view = isOutboxShown ? outbox : list?.view;
  const hadList = useRef(false);
  useLayoutEffect(() => {
    if (!view) return;
    if (document.activeElement === document.body) focusList(hadList.current);
    hadList.current = true;
  }, [view]);

  const style = { '--sidebar': `${widths.sidebar}px`, '--list': `${widths.list}px` };
  return (
    <div
      className={layout.isSidebarShown ? 'window' : 'window has-no-sidebar'}
      style={style as CSSProperties}
    >
      {layout.isSidebarShown && (
        <>
          <Sidebar mail={mail} outbox={outbox} />
          <Divider mail={mail} pane="sidebar" label="Width of the sidebar" width={widths.sidebar} />
        </>
      )}
      <div className="content">
        <Toolbar mail={mail} searchId={searchId} title={<Title mail={mail} outbox={outbox} />} />
        <CheckReport mail={mail} />
        <Banner mail={mail} outbox={outbox} />
        {hasNoAccounts && !isOutboxShown ? (
          <NoAccounts mail={mail} />
        ) : (
          <div className="panes">
            <section className="list-pane" aria-label="Message list">
              {!isOutboxShown && list?.view.search && <SearchScope mail={mail} />}
              {isOutboxShown && <OutboxList outbox={outbox} />}
              {!isOutboxShown && list && (
                <MessageList key={keyOf(list.view)} mail={mail} list={list} now={now} />
              )}
            </section>
            <Divider mail={mail} pane="list" label="Width of the list" width={widths.list} />
            {isOutboxShown ? <OutboxPane outbox={outbox} /> : <MessagePane {...{ mail, outbox }} />}
          </div>
        )}
      </div>
      <div className="notice-place">
        <SendingNotices mail={mail} outbox={outbox} />
        <Notice mail={mail} />
      </div>
      <Dialogs mail={mail} outbox={outbox} />
    </div>
  );
}

function NoAccounts({ mail }: { mail: MailWindow }) {
  return (
    <main className="pane" aria-label="No accounts">
      <div className="empty">
        <p>No Accounts</p>
        <button type="button" onClick={() => mail.openSettings()}>
          Open Settings…
        </button>
      </div>
    </main>
  );
}

/** Each view gets a list of its own on the page, with its own place to scroll to. */
const viewKeys = new WeakMap<object, number>();
let nextKey = 0;
function keyOf(view: object): number {
  const key = viewKeys.get(view) ?? nextKey++;
  viewKeys.set(view, key);
  return key;
}

function Title({ mail, outbox }: Windows) {
  const isOutboxShown = mail.use((state) => state.isOutboxShown);
  const unsent = outbox.use((state) => parts(state.messages).unsent.length);
  const folder = mail.use(useShallow(folderOf));
  const list = mail.use((state) => state.list);
  if (isOutboxShown) {
    return (
      <>
        <h1>Outbox</h1>
        <p>{unsent > 0 ? `${number(unsent)} not sent` : 'Everything is sent'}</p>
      </>
    );
  }
  if (!list) return null;
  if (list.view.search) {
    return (
      <>
        <h1>Search</h1>
        <p role="status">{list.total === 0 ? 'Nothing found' : `${number(list.total)} found`}</p>
      </>
    );
  }
  const saysUnread =
    list.view.filters.length === 0 && !['sent', 'trash', 'drafts'].includes(folder?.role ?? '');
  const unread = saysUnread && folder?.unread;
  return (
    <>
      <h1>
        <bdi>{folder && oneLine(mailboxName(list.view.account, folder))}</bdi>
      </h1>
      <p>
        {list.isRead && messages(list.total)}
        {list.isRead && unread ? `, ${number(unread)} unread` : ''}
      </p>
    </>
  );
}

function SearchScope({ mail }: { mail: MailWindow }) {
  const isEverywhere = mail.use((state) => state.isSearchEverywhere);
  const hasAsked = mail.use((state) => state.serverSearch !== undefined);
  const name = mail.use(({ list, folders }) => {
    if (!list) return '';
    const { account, folder } = list.view;
    const found =
      account === allAccounts
        ? combinedFolder(folder, folders, 0)
        : folders[account]?.find(({ path }) => path === folder);
    return found ? oneLine(mailboxName(account, found)) : '';
  });
  const choice = (value: boolean, label: string) => (
    <label>
      <input
        type="radio"
        name="scope"
        checked={isEverywhere === value}
        onChange={() => mail.setSearchEverywhere(value)}
      />
      <bdi>{label}</bdi>
    </label>
  );
  return (
    <div className="scope">
      <div role="radiogroup" aria-label="Search in">
        {choice(true, 'All Mailboxes')}
        {choice(false, name)}
      </div>
      {!hasAsked && <p>Only downloaded mail is searched.</p>}
    </div>
  );
}

/** Says to screen readers what the turning icon in the toolbar says to everyone else. */
function CheckReport({ mail }: { mail: MailWindow }) {
  const isChecking = mail.use((state) => state.isChecking);
  const [hasChecked, setHasChecked] = useState(false);
  if (isChecking && !hasChecked) setHasChecked(true);
  return (
    <p className="for-screen-readers" role="status">
      {isChecking && 'Checking for new mail'}
      {!isChecking && hasChecked && 'Finished checking for new mail'}
    </p>
  );
}

/** What went wrong stands here until it is dismissed. It takes little room, and scrolls. */
function Banner({ mail, outbox }: Windows) {
  const isAvailable = mail.use((state) => state.isAvailable);
  const problems = mail.use((state) => state.problems);
  return (
    <div className="banner">
      <div role="status">
        {!isAvailable && (
          <p className="is-late">
            <Icon name="warning" />
            Mail is not available at the moment. MacMail is starting it again.
          </p>
        )}
        <DemoServersLine outbox={outbox} />
      </div>
      <div role="alert" className="problems">
        {problems.map(({ key, count, text }, index) => (
          <p key={key}>
            <Icon name="warning" />
            <span>{text(count)}</span>
            {index === 0 && problems.length > 2 && (
              <button type="button" onClick={() => andFocusList(mail.dismissAllProblems)}>
                Dismiss All
              </button>
            )}
            <button type="button" onClick={() => andFocusList(() => mail.dismissProblem(key))}>
              Dismiss
            </button>
          </p>
        ))}
      </div>
    </div>
  );
}

/** For a button that is gone after it was pressed. */
function andFocusList(work: () => void): void {
  work();
  focusList();
}

/** How long a notice stays, in milliseconds. */
const noticeStays = 6_000;

function Notice({ mail }: { mail: MailWindow }) {
  const notice = mail.use((state) => state.notice);
  const [isHeld, setIsHeld] = useState(false);
  useEffect(() => {
    if (!notice || isHeld) return;
    const timer = setTimeout(mail.dismissNotice, noticeStays);
    return () => clearTimeout(timer);
  }, [mail, notice, isHeld]);
  return (
    <div role="status">
      {notice && (
        // biome-ignore lint/a11y/noStaticElementInteractions: it only stays longer under the pointer.
        <div
          className="notice"
          onPointerEnter={() => setIsHeld(true)}
          onPointerLeave={() => setIsHeld(false)}
          onFocus={() => setIsHeld(true)}
          onBlur={() => setIsHeld(false)}
        >
          <span className="notice-text">{notice.text}</span>
          {notice.canUndo && (
            <button
              type="button"
              onClick={() => {
                setIsHeld(false);
                andFocusList(() => void mail.carryOut('undo'));
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface DividerProps {
  mail: MailWindow;
  pane: 'sidebar' | 'list';
  label: string;
  width: number;
}

function Divider({ mail, pane, label, width }: DividerProps) {
  /** Where the pointer went down, and how wide the pane was. */
  const from = useRef<{ x: number; width: number }>(undefined);
  const setWidth = (value: number) => {
    const wanted: Layout = { ...mail.use.getState().layout, [pane]: value };
    mail.setLayout({ [pane]: paneWidths(wanted, innerWidth)[pane] });
  };
  const stop = () => {
    from.current = undefined;
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a rule cannot be moved.
    <div
      className="divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        from.current = { x: event.clientX, width };
      }}
      onPointerMove={({ clientX }) => {
        if (from.current) setWidth(from.current.width + clientX - from.current.x);
      }}
      onPointerUp={stop}
      onLostPointerCapture={stop}
      onKeyDown={({ key }) => {
        if (key === 'ArrowLeft') setWidth(width - 10);
        if (key === 'ArrowRight') setWidth(width + 10);
      }}
    />
  );
}
