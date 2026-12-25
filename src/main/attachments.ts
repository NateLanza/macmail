import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { type BrowserWindow, dialog } from 'electron';
import { CallError } from '../shared/callError.ts';
import type { AttachmentFile } from '../shared/engineCalls.ts';
import { safeFileName } from '../shared/fileName.ts';
import { product } from '../shared/product.ts';

/** Asks where to save it. False when the user cancelled. */
export async function saveAs(window: BrowserWindow, file: AttachmentFile): Promise<boolean> {
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    defaultPath: safeFileName(file.name),
  });
  if (canceled || !filePath) return false;
  // The dialog has asked before replacing a file. The old one goes only when the new one is whole.
  const unfinished = join(dirname(filePath), `.${randomUUID()}.part`);
  await saving(async () => {
    await writeMarked(unfinished, file.content);
    try {
      await rename(unfinished, filePath);
    } catch (error) {
      await rm(unfinished, { force: true });
      throw error;
    }
  });
  return true;
}

/** Asks for a folder before it asks for the files. */
export async function saveAll(
  window: BrowserWindow,
  read: () => Promise<AttachmentFile[]>,
): Promise<boolean> {
  const { canceled, filePaths } = await dialog.showOpenDialog(window, {
    buttonLabel: 'Save All',
    properties: ['openDirectory', 'createDirectory'],
  });
  const [folder] = filePaths;
  if (canceled || !folder) return false;
  const files = await read();
  await saving(async () => {
    for (const file of files) await writeNew(folder, file);
  });
  return true;
}

/** Copies for Quick Look. `folder` belongs to this copy of the app and holds nothing else. */
export class Previews {
  readonly #folder: string;

  constructor(folder: string) {
    this.#folder = folder;
  }

  async show(window: BrowserWindow, file: AttachmentFile): Promise<void> {
    const name = safeFileName(file.name);
    const path = join(this.#folder, randomUUID(), name);
    await saving(async () => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeMarked(path, file.content);
    });
    if (process.platform === 'darwin' && !window.isDestroyed()) window.previewFile(path, name);
  }

  async removeAll(): Promise<void> {
    await rm(this.#folder, { recursive: true, force: true });
  }
}

/** Never replaces a file: a name that is taken gets a number. */
async function writeNew(folder: string, { name, content }: AttachmentFile): Promise<void> {
  for (let number = 1; ; number += 1) {
    const path = join(folder, safeFileName(name, number > 1 ? number : undefined));
    try {
      return await writeMarked(path, content);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

/**
 * Writes a new file that macOS treats like a download, so that it checks a program or a script in
 * it before it runs. The mark is there before the content is.
 */
async function writeMarked(path: string, content: Uint8Array): Promise<void> {
  const file = await open(path, 'wx');
  try {
    if (process.platform === 'darwin') {
      const seconds = Math.floor(Date.now() / 1000).toString(16);
      const mark = `0081;${seconds};${product.name};${randomUUID().toUpperCase()}`;
      await promisify(execFile)('/usr/bin/xattr', ['-w', 'com.apple.quarantine', mark, path]);
    }
    await file.writeFile(content);
    await file.close();
  } catch (error) {
    await file.close().catch(() => {});
    await rm(path, { force: true });
    throw error;
  }
}

/** The system's own words would show a path and mean little to most people. */
async function saving(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    const { code = '' } = error as NodeJS.ErrnoException;
    let reason = '';
    if (code === 'ENOSPC') reason = ' The disk is full.';
    if (['EACCES', 'EPERM', 'EROFS'].includes(code)) reason = ' MacMail may not write there.';
    throw new CallError('attachment-not-saved', `The attachment could not be saved.${reason}`);
  }
}
