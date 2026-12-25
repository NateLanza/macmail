import { type KeyboardEvent, useId, useState } from 'react';
import type { Account } from '../shared/mail.ts';
import { needsUser } from '../shared/outbox.ts';
import {
  type FolderNode,
  folderCount,
  folderKey,
  folderName,
  folderTree,
  type SidebarRow,
  visibleRows,
} from './folders.ts';
import { Icon, type IconName } from './icons.tsx';
import type { MailWindow } from './mailWindow.ts';
import { counted, type OutboxWindow } from './outboxWindow.ts';
import { number, oneLine, statusDetails, statusText } from './words.ts';

/** No folder has this key, because theirs begin with an account. */
const outboxKey = 'outbox';

export function Sidebar({ mail, outbox }: { mail: MailWindow; outbox: OutboxWindow }) {
  const accounts = mail.use((state) => state.accounts);
  const folders = mail.use((state) => state.folders);
  const openFolders = mail.use((state) => state.layout.openFolders);
  const isOutboxShown = mail.use((state) => state.isOutboxShown);
  const hasOutbox = outbox.use(({ messages }) => counted(messages).length > 0);
  const shown = mail.use(({ list }) =>
    list && !isOutboxShown ? folderKey(list.view.account, list.view.folder) : undefined,
  );
  /** Where the arrow keys are, when that is not the folder that is shown. */
  const [active, setActive] = useState<string>();
  const tree = useId();
  /** An id must not have spaces in it. */
  const idOf = (key: string) => tree + encodeURIComponent(key);
  const open = new Set(openFolders);
  const rows = visibleRows(accounts, folders, open);
  const at = rows.find(({ key }) => key === active) ?? rows.find(({ key }) => key === shown);
  const isAtOutbox = hasOutbox && !at && (active === outboxKey || isOutboxShown);

  const setOpen = (key: string, isOpen: boolean) =>
    mail.setLayout({
      openFolders: isOpen ? [...openFolders, key] : openFolders.filter((one) => one !== key),
    });
  const goToOutbox = () => {
    setActive(outboxKey);
    document.getElementById(idOf(outboxKey))?.scrollIntoView({ block: 'nearest' });
    mail.showOutbox();
  };
  const goTo = ({ account, node: { folder }, key }: SidebarRow) => {
    setActive(key);
    document.getElementById(idOf(key))?.scrollIntoView({ block: 'nearest' });
    if (folder.selectable) mail.openFolder(account, folder.path);
  };

  function onKeyDown(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const index = at ? rows.indexOf(at) : -1;
    const hasFolders = at !== undefined && at.node.children.length > 0;
    const isOpen = at !== undefined && open.has(at.key);
    let next: SidebarRow | undefined;
    if (event.key === 'ArrowUp' && index === 0 && hasOutbox) goToOutbox();
    else if (event.key === 'ArrowDown') next = rows[index + 1];
    else if (event.key === 'ArrowUp') next = rows[index - 1];
    else if (event.key === 'ArrowRight' && hasFolders) {
      if (isOpen) next = rows[index + 1];
      else setOpen(at.key, true);
    } else if (event.key === 'ArrowLeft' && at) {
      if (hasFolders && isOpen) setOpen(at.key, false);
      else next = rows.find(({ key }) => key === at.parent);
    } else if ((event.key === 'Enter' || event.key === ' ') && hasFolders) {
      setOpen(at.key, !isOpen);
    } else return;
    event.preventDefault();
    if (next) goTo(next);
  }

  const branch = (account: string, nodes: readonly FolderNode[], level: number) =>
    nodes.map((node) => {
      const { folder, children } = node;
      const key = folderKey(account, folder.path);
      return (
        <FolderItem
          key={key}
          mail={mail}
          id={idOf(key)}
          account={account}
          node={node}
          level={level}
          isOpen={open.has(key)}
          isShown={key === shown}
          isActive={key === at?.key}
          onToggle={() => setOpen(key, !open.has(key))}
          onChoose={() => {
            setActive(undefined);
            if (folder.selectable) mail.openFolder(account, folder.path);
            else setOpen(key, !open.has(key));
          }}
        >
          {open.has(key) && branch(account, children, level + 1)}
        </FolderItem>
      );
    });

  return (
    <nav className="sidebar" aria-label="Mailboxes">
      <div className="title-bar" />
      <div
        className="folders"
        role="tree"
        aria-label="Folders"
        tabIndex={0}
        aria-activedescendant={isAtOutbox ? idOf(outboxKey) : at && idOf(at.key)}
        onKeyDown={onKeyDown}
      >
        <OutboxItem
          outbox={outbox}
          id={idOf(outboxKey)}
          isShown={isOutboxShown}
          isActive={isAtOutbox}
          onChoose={() => {
            setActive(undefined);
            mail.showOutbox();
          }}
        />
        {accounts.map((account) => (
          // biome-ignore lint/a11y/useSemanticElements: a field set is for forms, and not a part of a tree.
          <div key={account.id} role="group" aria-label={oneLine(account.name)}>
            <AccountHead account={account} onSignIn={() => mail.openSettings(account.id)} />
            {branch(account.id, folderTree(folders[account.id] ?? []), 1)}
          </div>
        ))}
      </div>
    </nav>
  );
}

interface OutboxItemProps {
  outbox: OutboxWindow;
  id: string;
  isShown: boolean;
  isActive: boolean;
  onChoose(): void;
}

/** Above the accounts, while something is not sent or the user has to know something. */
function OutboxItem({ outbox, id, isShown, isActive, onChoose }: OutboxItemProps) {
  const messages = outbox.use((state) => state.messages);
  const count = counted(messages).length;
  if (count === 0) return null;
  const isUrgent = messages.some(needsUser);
  const classes = ['folder', 'outbox'];
  if (isShown) classes.push('is-shown');
  if (isActive) classes.push('is-active');
  if (isUrgent) classes.push('is-urgent');
  const name = `Outbox, ${number(count)}`;
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree has the focus and names its active item.
    <div
      role="treeitem"
      id={id}
      aria-label={isUrgent ? `${name}, needs your attention` : name}
      aria-level={1}
      aria-selected={isShown}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the item around it has the role, and the keys go to the tree. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: as above. */}
      <div className={classes.join(' ')} onClick={onChoose}>
        <Icon name="outbox" />
        <span className="folder-name">Outbox</span>
        {isUrgent && <Icon name="warning" />}
        <span className="count">{number(count)}</span>
      </div>
    </div>
  );
}

interface AccountHeadProps {
  account: Account;
  onSignIn(): void;
}

function AccountHead({ account: { name, address, status }, onSignIn }: AccountHeadProps) {
  const text = statusText(status);
  let icon: IconName | undefined;
  if (status.state === 'offline') icon = 'offline';
  if (status.state === 'downloading' && status.paused) icon = 'paused';
  return (
    <div className="account" title={address}>
      <h2>
        <bdi>{oneLine(name)}</bdi>
      </h2>
      {text && status.state !== 'sign-in-refused' && (
        <p className="account-status" title={statusDetails(status)}>
          {icon && <Icon name={icon} />}
          {text}
        </p>
      )}
      {status.state === 'sign-in-refused' && (
        <button
          type="button"
          className="account-status quiet"
          title={`${statusDetails(status)} Click to give another password.`}
          onClick={onSignIn}
          // The keys of the folders around it.
          onKeyDown={(event) => event.stopPropagation()}
        >
          <Icon name="warning" />
          {text}
        </button>
      )}
      {status.state === 'downloading' && (
        <progress aria-label="Download" max={status.total} value={status.done} />
      )}
    </div>
  );
}

interface FolderItemProps {
  mail: MailWindow;
  id: string;
  account: string;
  node: FolderNode;
  level: number;
  isOpen: boolean;
  /** Its messages are in the list. */
  isShown: boolean;
  isActive: boolean;
  onToggle(): void;
  onChoose(): void;
  children: React.ReactNode;
}

function FolderItem(props: FolderItemProps) {
  const { mail, id, account, node, level, isOpen, isShown, isActive, children } = props;
  const { folder } = node;
  const canDrop = mail.use(
    ({ dragged, list }) =>
      dragged?.account === account && folder.selectable && !(isShown && !list?.view.search),
  );
  const [isOver, setIsOver] = useState(false);
  const name = oneLine(folderName(folder));
  const count = folderCount(folder);
  const kind = folder.role === 'drafts' ? 'in all' : 'unread';
  const classes = ['folder'];
  if (isShown) classes.push('is-shown');
  if (isActive) classes.push('is-active');
  if (isOver && canDrop) classes.push('is-target');
  const over = (event: React.DragEvent) => {
    if (!canDrop) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setIsOver(true);
  };
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the tree has the focus and names its active item.
    <div
      role="treeitem"
      id={id}
      aria-label={count > 0 ? `${name}, ${number(count)} ${kind}` : name}
      aria-level={level}
      aria-selected={isShown}
      aria-expanded={node.children.length > 0 ? isOpen : undefined}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the item around it has the role, and the keys go to the tree. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: as above. */}
      <div
        className={classes.join(' ')}
        style={{ paddingInlineStart: 6 + (level - 1) * 14 }}
        onClick={props.onChoose}
        onDragEnter={over}
        onDragOver={over}
        onDragLeave={() => setIsOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setIsOver(false);
          const { dragged } = mail.use.getState();
          if (canDrop && dragged) void mail.moveInto(folder, dragged.ids);
        }}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys do the same. */}
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: as above. */}
        <span
          className={node.children.length > 0 ? 'twist' : 'twist is-hidden'}
          data-open={isOpen}
          onClick={(event) => {
            if (node.children.length === 0) return;
            event.stopPropagation();
            props.onToggle();
          }}
        >
          <Icon name="chevron" />
        </span>
        <Icon name={folder.role ?? 'folder'} />
        <bdi className="folder-name">{name}</bdi>
        {count > 0 && <span className="count">{number(count)}</span>}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: a field set is for forms, and not a part of a tree. */}
      {isOpen && node.children.length > 0 && <div role="group">{children}</div>}
    </div>
  );
}
