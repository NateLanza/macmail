import { beforeEach, expect, test, vi } from 'vitest';
import type { LoadedPicture, PictureAnswer } from '../shared/pictures.ts';
import { createPictures, type MessagePictures, problemText } from './messagePictures.ts';

const address = 'http://prints.example/a.png';
const loaded: LoadedPicture = { address, result: { data: 'data:image/png;base64,AAAA' } };
let open: MessagePictures | undefined;
let answer: PictureAnswer;
const macmail = {
  loadPictures: vi.fn(async (_id: number, _addresses: string[], isAsked: boolean) =>
    isAsked ? { ...answer, pictures: [loaded] } : answer,
  ),
  allowPicturesFrom: vi.fn(async () => {}),
};
const tell = vi.fn();
const pictures = createPictures({
  macmail,
  read: () => open,
  change: (_, changed) => {
    open = changed;
  },
  tell,
});
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  open = undefined;
  answer = { pictures: null, sender: 'pat@prints.example' };
  vi.clearAllMocks();
});

test('it asks whether the pictures may be loaded, and loads them when the user says so', async () => {
  pictures.found(1, [address]);
  // The message is shown again, with or without its pictures.
  pictures.found(1, [address]);
  await settle();
  expect(macmail.loadPictures.mock.calls).toEqual([[1, [address], false]]);
  expect(open).toMatchObject({ state: 'blocked', sender: 'pat@prints.example' });
  await pictures.load(1);
  expect(macmail.loadPictures).toHaveBeenLastCalledWith(1, [address], true);
  expect(open).toMatchObject({ state: 'done', problem: '' });
  expect(open?.loaded.get(address)).toBe('data:image/png;base64,AAAA');
});

test('a message without pictures of others asks for nothing', () => {
  pictures.found(1, []);
  expect(open).toBeUndefined();
  expect(macmail.loadPictures).not.toHaveBeenCalled();
});

test('"Always" is saved first, and loads nothing when that fails', async () => {
  pictures.found(1, [address]);
  await settle();
  const failure = { code: 'settings-not-saved', message: 'Not saved.' };
  macmail.allowPicturesFrom.mockRejectedValueOnce(failure);
  await pictures.loadAlways(1);
  expect(tell).toHaveBeenCalledWith(failure);
  expect(macmail.loadPictures).toHaveBeenCalledOnce();
  await pictures.loadAlways(1);
  expect(macmail.allowPicturesFrom).toHaveBeenLastCalledWith('pat@prints.example');
  expect(open?.state).toBe('done');
});

test('what was not loaded has a plain sentence, each reason once', () => {
  expect(problemText([loaded])).toBe('');
  expect(problemText([{ address, result: { problem: 'not-a-picture' } }])).toBe(
    '1 picture was not loaded. What came was not a picture.',
  );
  expect(
    problemText([
      { address, result: { problem: 'too-slow' } },
      loaded,
      { address, result: { problem: 'too-slow' } },
    ]),
  ).toBe('2 pictures were not loaded. It took too long.');
});
