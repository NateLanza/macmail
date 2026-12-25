import { Notification } from 'electron';
import type { NewMail, NewMessage } from '../shared/mail.ts';
import type { Settings } from '../shared/settings.ts';
import { newMailNotices } from './newMailText.ts';

/** How many of the last ones a click still works on. The system shows older ones too. */
const mostKept = 200;

/** The system's notifications about new mail. */
export class NewMailNotices {
  /** Without this, nothing would hold them, and clicks get lost. */
  #shown: Notification[] = [];
  readonly #onClick: (message: NewMessage) => void;

  constructor(onClick: (message: NewMessage) => void) {
    this.#onClick = onClick;
  }

  show(mail: NewMail, about: Settings['notifiesAbout']): Notification[] {
    const notices = newMailNotices(mail, about).map(({ title, body, message }) => {
      const notice = new Notification({ title, body });
      notice.on('click', () => this.#onClick(message));
      notice.show();
      return notice;
    });
    this.#shown = [...this.#shown, ...notices].slice(-mostKept);
    return notices;
  }

  /** When an id can stand for another message from now on. */
  clear(): void {
    for (const notice of this.#shown.splice(0)) notice.close();
  }
}
