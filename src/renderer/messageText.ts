import type { DraftFields } from '../shared/drafts.ts';
import type { OutgoingFile } from '../shared/outbox.ts';
import type { Composing, WritingStart } from '../shared/writing.ts';
import { cleanHtml } from './cleanHtml.ts';
import { inBlocks } from './editorHtml.ts';
import { askForFiles, newContentId, Pictures, sizeOfPicture } from './pictures.ts';
import { textToHtml } from './plainText.ts';
import { isQuote, Quotes } from './quotes.ts';
import { introduction } from './quoting.ts';
import { SignatureText, withoutRepeatedSignatures } from './signatureText.ts';
import { linesOf, readStored } from './storedText.ts';
import { TextEditor } from './textEditor.ts';
import type { MessageText, WritingWindow } from './writingWindow.ts';
import { writeMessage } from './writtenHtml.ts';

/** The text of a message in the frame of a writing window, with its quote and its pictures. */
export function createMessageText(frame: HTMLIFrameElement, writing: WritingWindow): MessageText {
  const pictures = new Pictures();
  const quotes = new Quotes();
  const signatures = new SignatureText(quotes, (data) =>
    keepPicture(data, writing.addSignatureFile),
  );
  const editor = new TextEditor(frame, {
    pasting: writing.pasting,
    onChanged: writing.changed,
    onFormat: writing.showFormat,
    onCommand: (name) => writing.carryOut(name),
    onFiles: (files) => writing.take(files, true),
    keepPicture: (data) => keepPicture(data, writing.addFile),
  });

  function keepPicture(data: string, add: (file: OutgoingFile) => void): string | undefined {
    const picture = readPictureData(data);
    if (!picture) return undefined;
    const file = { ...picture, contentId: newContentId() };
    add(file);
    return pictures.add(file.contentId, file.content, file.type);
  }

  function load(start: WritingStart, signature: string): void {
    const { fields, files } = start.draft;
    setComposing(start);
    for (const { contentId, content, type } of files) {
      if (contentId !== null) pictures.add(contentId, content, type);
    }
    const content = start.answer ? answerTo(start.answer) : inBlocks(readAll(fields));
    signatures.mark(content);
    if (signature) {
      // A line for the cursor, and another one above the signature.
      if (!content.textContent?.trim()) content.append(linesOf(''));
      signatures.put(content, signature);
    }
    // Somebody may want to write below the quote. When nobody does, the line is not sent.
    if (content.lastElementChild && isQuote(content.lastElementChild)) content.append(linesOf(''));
    editor.load(content);
  }

  const readAll = (fields: Pick<DraftFields, 'html' | 'text'>) =>
    readStored(fields, quotes, pictures.addresses);

  /** An empty line for the cursor, another one, and then the quote with what stands above it. */
  function answerTo({ kind, quote }: NonNullable<WritingStart['answer']>): DocumentFragment {
    const { html, text } = quote;
    const whole = html === null ? textToHtml(text) : withoutRepeatedSignatures(html);
    const cleaned = cleanHtml(whole, pictures.addresses, quotes.takenOut);
    const content = linesOf(['', '', ...introduction({ kind, quote })].join('\n'));
    content.append(quotes.show(cleaned.html));
    return content;
  }

  function setComposing({ signatures: { list }, checksSpelling }: Composing): void {
    signatures.know(list);
    editor.root.spellcheck = checksSpelling;
  }

  return {
    load,
    setComposing,
    signature: () => signatures.of(editor.root),
    setSignature: (id) => editor.change((root) => signatures.put(root, id)),
    focus: () => editor.focus(),
    read() {
      const { html, text } = writeMessage(editor.root, quotes);
      return { ...pictures.write(html), text };
    },
    async insertPicture({ contentId, content, type, name }) {
      const size = await sizeOfPicture(new Blob([new Uint8Array(content)], { type }));
      if (!size) return false;
      const address = pictures.add(contentId, content, type);
      editor.insertPictures([{ address, name, ...size }]);
      return true;
    },
    run(name, value) {
      if (name === 'attach' || name === 'picture') {
        askForFiles(name === 'picture', (files) => writing.take(files, name === 'picture'));
        return;
      }
      if (name !== 'paste-plain' && name !== 'paste-formatted') {
        editor.run(name, value);
        return;
      }
      // A field takes plain text only, whatever is pasted.
      const isInField = document.activeElement instanceof HTMLInputElement;
      if (!isInField) editor.pasteNext(name === 'paste-plain' ? 'plain' : 'formatted');
      writing.macmail.paste().catch(() => {});
    },
  };
}

function readPictureData(address: string) {
  const [, type = '', isBase64, data = ''] =
    /^data:([^;,]*)[^,]*?(;base64)?,(.*)$/s.exec(address) ?? [];
  try {
    const content = isBase64
      ? Uint8Array.from(atob(data.replace(/%0[ad]/gi, '')), (letter) => letter.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(data));
    return { name: `Picture.${type.split('/')[1] ?? 'png'}`, type, content };
  } catch {
    return undefined;
  }
}
