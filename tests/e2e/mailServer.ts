import imapkit from 'imapkit';
import { FakeSmtp } from '../../src/fakes/smtp.ts';
import { startZohoFake } from '../../src/fakes/zoho.ts';
import type { NewAccount } from '../../src/shared/settings.ts';

const host = '127.0.0.1';

/**
 * A plain mail server whose password a test chooses. That of the demo's servers is a word that is
 * also in many other places.
 */
export class OwnServer {
  readonly address = 'jo.example@example.com';
  /** For reading. */
  port = 0;
  /** For sending. */
  smtpPort = 0;
  #reading: ReturnType<typeof imapkit> | undefined;
  #sending: FakeSmtp | undefined;

  /** It keeps its ports when it is started again, and has the invented mail of the demo. */
  async start(password: string, { idle = true } = {}): Promise<void> {
    const demo = await startZohoFake({ now: Date.now });
    const { storage } = demo.snapshot();
    await demo.stop();
    this.#reading = imapkit({
      storage,
      users: { [this.address]: { password } },
      plugins: [
        ...(idle ? ['IDLE'] : []),
        ...['UNSELECT', 'MOVE', 'ID', 'AUTH=PLAIN', 'SASL-IR', 'UIDPLUS'],
      ],
    });
    this.port = await this.#reading.start(this.port, host);
    this.#sending = await FakeSmtp.start({
      ...{ user: this.address, password, host, port: this.smtpPort, pipelining: false },
      onTaken: () => {},
    });
    this.smtpPort = this.#sending.port;
  }

  /** As the user gives it to the app. */
  get account(): NewAccount {
    const at = (port: number) => ({ host, port, encryption: 'none' as const });
    return {
      ...{ kind: 'other', address: this.address, name: 'Work', senderName: 'Jo Example' },
      ...{ incoming: at(this.port), outgoing: at(this.smtpPort) },
    };
  }

  /** The part that takes mail. It is another one after each start. */
  get smtp(): FakeSmtp {
    if (!this.#sending) throw new Error('The server is off');
    return this.#sending;
  }

  deliver(raw: string): void {
    this.#reading?.control.addMessage('INBOX', { raw, internaldate: new Date() });
  }

  async stop(): Promise<void> {
    await Promise.all([this.#reading?.stop(), this.#sending?.stop()]);
  }
}
