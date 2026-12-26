import { useShallow } from 'zustand/react/shallow';
import { type CommandName, shortcutText } from '../shared/commands.ts';
import type { ConversationMessage } from '../shared/lists.ts';
import { Icon, type IconName } from './icons.tsx';
import { type MailWindow, menuState, paneMenuState } from './mailWindow.ts';
import { isMac } from './page.ts';

interface MessageButtonsProps {
  mail: MailWindow;
  /** One of the conversation in the pane. Without it they are for the message that is alone there. */
  message: ConversationMessage | undefined;
}

/**
 * The buttons on the line below the head of a message, which show while the mouse is there. The
 * keyboard never gets to them, because it could not stay: every command is in the menus too.
 */
export function MessageButtons({ mail, message }: MessageButtonsProps) {
  const marks = mail.use(
    useShallow((state) => {
      const ids = state.open ? [state.open.id] : [];
      const { enabled, other } = message ? paneMenuState(state, message) : menuState(state, ids);
      return [...enabled, ...other.map((name) => `other ${name}`)];
    }),
  );
  const isOther = (name: CommandName) => marks.includes(`other ${name}`);
  // Junk can be deleted forever too, but there that is another command.
  const isInTrash = marks.includes('delete-forever') && !isOther('junk');
  const button = (name: CommandName, icon: IconName, label: string) =>
    marks.includes(name) && (
      <button
        type="button"
        aria-label={label}
        title={`${label} (${shortcutText(name, isMac)})`}
        tabIndex={-1}
        onClick={() => void (message ? mail.carryOutFor(message, name) : mail.carryOut(name))}
      >
        <Icon name={icon} />
      </button>
    );
  return (
    <div className="at-line">
      {/* biome-ignore lint/a11y/useSemanticElements: a field set is for forms. */}
      <div
        className="line-buttons"
        role="group"
        aria-label="Buttons for this message"
        // As on a Mac, a click on a button leaves the keyboard where it is.
        onMouseDown={(event) => event.preventDefault()}
      >
        {button('reply', 'reply', 'Reply')}
        {button('reply-all', 'replyAll', 'Reply All')}
        {button('forward', 'forward', 'Forward')}
        {isOther('read')
          ? button('read', 'unread', 'Mark as Unread')
          : button('read', 'read', 'Mark as Read')}
        {button('delete', 'trash', isInTrash ? 'Delete Forever' : 'Delete')}
        <button
          type="button"
          aria-label="More Actions"
          title="More Actions"
          aria-haspopup="menu"
          tabIndex={-1}
          onClick={() => void (message ? mail.openPaneMenu(message) : mail.openAloneMenu())}
        >
          <Icon name="chevron" />
        </button>
      </div>
    </div>
  );
}
