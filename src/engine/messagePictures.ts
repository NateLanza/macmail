import { isAddress } from '../shared/address.ts';
import type { MessageDetails } from '../shared/mail.ts';
import type { PictureAnswer } from '../shared/pictures.ts';
import type { RemotePictures } from './remotePictures.ts';

interface Options {
  pictures: RemotePictures;
  /** Undefined when it is gone. */
  message(id: number): MessageDetails | undefined;
  isInJunk(id: number, paths: readonly string[]): boolean;
}

/** Decides whether the pictures of a message are loaded without asking. */
export class MessagePictures {
  /** For every sender. */
  loadsAll = false;
  /** Addresses in small letters. */
  senders: readonly string[] = [];
  readonly #options: Options;

  constructor(options: Options) {
    this.#options = options;
  }

  async load(id: number, addresses: readonly string[], isAsked: boolean): Promise<PictureAnswer> {
    const { pictures, message, isInJunk } = this.#options;
    const details = message(id);
    const isJunk = !details || isInJunk(id, details.folders);
    const sender = isJunk ? null : senderOf(details);
    const isAllowed =
      !isJunk && (this.loadsAll || (sender !== null && this.senders.includes(sender)));
    return {
      pictures: isAsked || isAllowed ? await pictures.load(id, addresses) : null,
      sender,
    };
  }
}

/** The name beside it is whatever the sender wants it to be. */
function senderOf({ from }: MessageDetails): string | null {
  const [only, another] = from;
  const address = only?.address.trim().toLowerCase() ?? '';
  return !another && isAddress(address) && address.length <= 320 ? address : null;
}
