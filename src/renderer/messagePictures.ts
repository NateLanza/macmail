import type { Bridge } from '../shared/bridge.ts';
import type { CallFailure } from '../shared/callError.ts';
import type { LoadedPicture, PictureProblem } from '../shared/pictures.ts';
import { number } from './words.ts';

/** What the window knows about the pictures of an open message that are on other computers. */
export interface MessagePictures {
  /** Where they are. */
  addresses: readonly string[];
  /** `asking` is until it is known whether the user has to be asked. */
  state: 'asking' | 'blocked' | 'loading' | 'done';
  /** Whom "Always" is for. Null where it is not offered. */
  sender: string | null;
  /** Those that are there, as `data:` addresses. */
  loaded: ReadonlyMap<string, string>;
  /** Why others are not there, as a sentence. Empty when all are. */
  problem: string;
}

interface Options {
  macmail: Pick<Bridge, 'loadPictures' | 'allowPicturesFrom'>;
  /** Undefined when the message is not open any more. */
  read(id: number): MessagePictures | undefined;
  change(id: number, pictures: MessagePictures): void;
  tell(failure: CallFailure): void;
}

const reasons: Record<PictureProblem, string> = {
  'refused-by-version': 'This version of MacMail does not contact the computer they are on.',
  'refused-address': 'MacMail loads nothing from this Mac or from the network it is in.',
  'not-a-picture': 'What came was not a picture.',
  'too-large': 'MacMail loads no very large pictures.',
  'too-slow': 'It took too long.',
  'too-many': 'The message has too many pictures.',
  failed: 'The computer they are on did not send them.',
};

export function problemText(pictures: readonly LoadedPicture[]): string {
  const problems = pictures.flatMap(({ result }) => ('problem' in result ? result.problem : []));
  if (problems.length === 0) return '';
  const count =
    problems.length === 1 ? '1 picture was' : `${number(problems.length)} pictures were`;
  const why = [...new Set(problems)].map((problem) => reasons[problem]);
  return `${count} not loaded. ${why.join(' ')}`;
}

export function createPictures({ macmail, read, change, tell }: Options) {
  async function ask(id: number, isAsked: boolean): Promise<void> {
    const before = read(id);
    if (!before) return;
    change(id, { ...before, state: isAsked ? 'loading' : 'asking', problem: '' });
    try {
      const answer = await macmail.loadPictures(id, [...before.addresses], isAsked);
      const { pictures, sender } = answer;
      if (!pictures) {
        change(id, { ...before, state: 'blocked', sender });
        return;
      }
      const loaded = new Map(
        pictures.flatMap(({ address, result }) =>
          'data' in result ? [[address, result.data] as const] : [],
        ),
      );
      const problem = problemText(pictures);
      change(id, { ...before, state: 'done', sender, loaded, problem });
    } catch (failure) {
      change(id, { ...before, state: 'blocked' });
      if (isAsked) tell(failure as CallFailure);
    }
  }

  return {
    /** The message asks for these. They are loaded at once where the settings allow it. */
    found(id: number, addresses: readonly string[]): void {
      if (addresses.length === 0 || read(id)) return;
      change(id, { addresses, state: 'asking', sender: null, loaded: new Map(), problem: '' });
      void ask(id, false);
    },

    /** For this message, because the user said so. */
    load: (id: number) => ask(id, true),

    /** For all messages of its sender from now on. */
    async loadAlways(id: number): Promise<void> {
      const sender = read(id)?.sender;
      if (!sender) return;
      try {
        await macmail.allowPicturesFrom(sender);
      } catch (failure) {
        tell(failure as CallFailure);
        return;
      }
      await ask(id, true);
    },
  };
}
