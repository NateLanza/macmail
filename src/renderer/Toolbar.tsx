import type { ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { type CommandName, shortcutText } from '../shared/commands.ts';
import { Icon, type IconName } from './icons.tsx';
import { focusList, goToResults } from './MessageList.tsx';
import { folderOf, type MailWindow, menuState } from './mailWindow.ts';
import { isMac } from './page.ts';

interface ToolbarProps {
  mail: MailWindow;
  searchId: string;
  title: ReactNode;
}

export function Toolbar({ mail, searchId, title }: ToolbarProps) {
  const searchText = mail.use((state) => state.searchText);
  const isInTrash = mail.use((state) => folderOf(state)?.role === 'trash');
  const count = mail.use(({ list }) => list?.selected.size ?? 0);
  const marks = mail.use(
    useShallow((state) => {
      const { enabled, other } = menuState(state, [...(state.list?.selected ?? [])]);
      return [...enabled, ...other.map((name) => `other ${name}`)];
    }),
  );
  const isChecking = mail.use((state) => state.isChecking);
  const isOther = (name: CommandName) => marks.includes(`other ${name}`);
  const button = (name: CommandName, icon: IconName, label: string) => {
    const isOff = count === 0 || !marks.includes(name);
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        // Not `disabled`, which would lose the keyboard when the last message is filed away.
        aria-disabled={isOff}
        // As on a Mac, a click on a button leaves the keyboard where it is.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!isOff) void mail.carryOut(name);
        }}
      >
        <Icon name={icon} />
      </button>
    );
  };
  return (
    <header className="toolbar" role="toolbar" aria-label="Toolbar">
      <div className="title">{title}</div>
      <div className="buttons">
        <button
          type="button"
          className={isChecking ? 'is-checking' : undefined}
          aria-label="Get New Mail"
          title={`Get New Mail (${shortcutText('check', isMac)})`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void mail.carryOut('check')}
        >
          <Icon name="check" />
          {/* In place of the turning icon, for those who want less motion. */}
          <Icon name="hourglass" />
        </button>
        <button
          type="button"
          aria-label="New Message"
          aria-disabled={!marks.includes('new')}
          title={`New Message (${shortcutText('new', isMac)})`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void mail.carryOut('new')}
        >
          <Icon name="write" />
        </button>
      </div>
      <div className="buttons">
        {button('reply', 'reply', 'Reply')}
        {button('reply-all', 'replyAll', 'Reply All')}
        {button('forward', 'forward', 'Forward')}
      </div>
      <div className="buttons">
        {button('archive', 'archive', 'Archive')}
        {button('delete', 'trash', isInTrash ? 'Delete Forever' : 'Delete')}
        {button('junk', 'junk', isOther('junk') ? 'Not Junk' : 'Move to Junk')}
      </div>
      <div className="buttons">
        {isOther('read')
          ? button('read', 'unread', 'Mark as Unread')
          : button('read', 'read', 'Mark as Read')}
        {button('flag', 'flagged', isOther('flag') ? 'Remove Flag' : 'Flag')}
        {button('move', 'move', 'Move To')}
      </div>
      <div className="search">
        <Icon name="search" />
        <input
          id={searchId}
          type="search"
          aria-label="Search"
          placeholder="Search"
          autoComplete="off"
          spellCheck={false}
          value={searchText}
          onChange={({ target }) => mail.setSearchText(target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              mail.endSearch();
              focusList();
            } else if (searchText && (event.key === 'ArrowDown' || event.key === 'Enter')) {
              goToResults(mail);
            } else return;
            event.preventDefault();
          }}
        />
      </div>
    </header>
  );
}
